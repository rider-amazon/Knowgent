import { projectKnownSet } from '../domain/concepts.ts';
import { formatExerciseUserMessage, validateExerciseSpec, validateExerciseSubmission, type ExerciseRecord } from '../domain/exercises.ts';
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, realpath, readFile, stat, readdir } from 'node:fs/promises';
import { join, extname, dirname, isAbsolute, resolve } from 'node:path';
import { Check } from 'typebox/value';
import { Type } from 'typebox';
import { BackendCommandSchema, BackendQuerySchema } from './backend-contracts.ts';
import { CommandSchema } from './contracts.ts';
import {prepareTeacher} from './teacher-context.ts';
import {progressOf} from '../domain/planning.ts';
import { nodeStatusOf } from '../domain/types.ts';
import { TeachingApplication } from './application.ts';
import { SqliteLearningStore } from '../adapters/sqlite-learning-store.ts';
import { PiLearningRuntime } from '../adapters/pi-learning-runtime.ts';
import { PiCoursePlanner } from '../adapters/pi-course-planner.ts';
import { ReportCoordinator } from './report-coordinator.ts';
import { CoursePlanning } from './course-planning.ts';
import { RouteRevisions } from './route-revisions.ts';
import { RunScheduler, type Task } from './run-scheduler.ts';
import { FileAccess, FileAuthorizationRequired } from './file-access.ts';
import { LocalSettings } from './settings.ts';
import { ApplicationError } from './errors.ts';
import type { ModelSelection } from './planning-ports.ts';
import type { OriginalMessage, RuntimeBindings } from './learning-ports.ts';
import { LearningRequestSchema } from '../domain/planning.ts';
import { inside, resolvedFile, tree } from '../adapters/local-files.ts';
import { previewDocument } from '../adapters/document-engine.ts';
import { deleteHistory } from './deletion.ts';

export interface BackendEvent {sequence:number;instanceId:string;type:string;[key:string]:unknown}
export class TeachingBackend {
  get dataRoot():string{return this.root;}
  purge(courseId:string,sessionId?:string):void{for(let i=this.events.length-1;i>=0;i--){const e=this.events[i];const task=e.task as Task|undefined;if(sessionId?(e.sessionId===sessionId||task?.sessionId===sessionId):(e.courseId===courseId||task?.courseId===courseId||(typeof e.sessionId==='string'&&this.store.object('deleted',e.sessionId))))this.events.splice(i,1);}this.publish('data.deleted',{courseId,sessionId});}
  readonly instanceId=randomUUID();readonly core:TeachingApplication;readonly store:SqliteLearningStore;readonly runtime:PiLearningRuntime;
  readonly revisions:RouteRevisions;readonly scheduler:RunScheduler;readonly files:FileAccess;readonly settings:LocalSettings;
  private readonly root:string;private readonly planning:CoursePlanning;
  private readonly listeners=new Set<(event:BackendEvent)=>void>();private readonly events:BackendEvent[]=[];
  private sequence=0;private closed=false;private readonly inflight=new Map<string,{hash:string;promise:Promise<unknown>}>();
  private readonly connectionTestKeys=new Map<string,string>();
  private readonly pendingReviewRuns = new Map<string, Promise<void>>();
  private readonly reviewRecovery: Promise<void>;
  constructor(root:string, options:{model?:ModelSelection}={}) {
    this.root=root;
    this.store=new SqliteLearningStore(join(root,'teaching.sqlite'),{course:{id:'demo',title:'离线示例',goal:'学习 Python 循环基础',depth:'基础',fixture:true},route:{courseId:'demo',version:1,status:'frozen',nodes:[{id:'loop',title:'循环求和',goal:'计算循环求和',criteria:['正确计算 sum(range(4)) 的结果']}]},states:[{nodeId:'loop',status:'未开始',revision:0}]});
    this.settings=new LocalSettings(this.store,join(root,'pi'));
    if(options.model&&!this.settings.get().model)this.store.put('settings','global','',{...this.settings.get(),model:options.model});
    this.runtime=new PiLearningRuntime(join(root,'pi'),id=>this.store.sessions().find(s=>s.view.id===id)?.reference,options.model ?? this.settings.get().model);
    this.files=new FileAccess(this.store,root,()=>this.settings.get().permissionMode??'auto');this.revisions=new RouteRevisions(this.store);
    this.planning=new CoursePlanning(this.store,new PiCoursePlanner(join(root,'pi'),options.model ?? this.settings.get().model));
    this.core=new TeachingApplication(this.store,this.runtime,{persistence:this.store,planning:this.planning,learning:new ReportCoordinator(this.store,async(id,entry)=>this.store.object<Array<OriginalMessage & {entryId:string}>>('report-evidence',id)?.find(e=>e.entryId===entry)??await this.runtime.readOriginal(id,entry, true)),bindings:id=>this.bindings(id)});
    this.core.subscribe(e=>this.publish(e.type,e));
    this.scheduler=new RunScheduler(this.store,(task, signal)=>this.run(task, signal),async (id, task)=>{
      await this.core.stop(id);
      if (task?.command.type === 'session.finish') await this.queuePendingReview(task);
    },t=>{
      if(t.sessionId==='$connection-test'&&t.status!=='queued'&&t.status!=='running'&&typeof t.command.requestId==='string')this.connectionTestKeys.delete(t.command.requestId);
      this.publish('task.changed',{task:t});
    });
    this.scheduler.setLimit(this.settings.get().concurrency);
    for(const course of this.store.courses())if(this.store.object('deleting',course.id))this.core.retire(this.store.sessions().filter(s=>s.view.courseId===course.id).map(s=>s.view.id));
    this.reviewRecovery = this.recoverPendingReviews();
  }
  private publish(type:string,data:object):void {const event:BackendEvent={...data,type,sequence:++this.sequence,instanceId:this.instanceId};this.events.push(event);if(this.events.length>10000)this.events.shift();for(const l of this.listeners)try{l(structuredClone(event));}catch{/* display failure isolated */}}
  subscribe(listener:(e:BackendEvent)=>void):()=>void{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};}
  private course(id:string){const c=this.store.course(id);if(!c||this.store.object('deleting',id))throw new ApplicationError('NOT_FOUND','教学不存在或正在删除。');return c;}
  private session(id:string){const s=this.store.sessions().find(s=>s.view.id===id);if(!s||this.store.isSessionBlocked(id,s.view.courseId))throw new ApplicationError('NOT_FOUND','会话不存在或正在删除。');this.course(s.view.courseId);return s;}
  private bindings(id:string):Partial<RuntimeBindings> {
    const atOpen=this.store.sessions().find(s=>s.view.id===id);
    let planningRevision=atOpen?this.store.planning(atOpen.view.courseId)?.revision:undefined;
    const openedVersion=atOpen?this.store.route(atOpen.view.courseId)?.version??0:0;
    const editorRevisions={draft:atOpen?this.revisions.get(atOpen.view.courseId,'draft')?.revision??0:0,proposal:atOpen?this.revisions.get(atOpen.view.courseId,'proposal')?.revision??0:0};
    const wrapFileOp=<T>(fn:()=>Promise<T>)=>fn().catch(e=>{if(e instanceof FileAuthorizationRequired){const s=this.session(id);this.card('file.authorization',{sessionId:id,courseId:s.view.courseId,path:e.path});}throw e;});
    return {readFile:async path=>wrapFileOp(()=>this.files.read(id,path)),
      listFiles:async subpath=>this.files.list(id,subpath),
      documents:{
        info:async path=>wrapFileOp(()=>this.files.info(id,path)),
        search:async(path,query,maxHits)=>wrapFileOp(()=>this.files.search(id,path,query,maxHits)),
        read:async(path,opts)=>wrapFileOp(()=>this.files.readRange(id,path,opts)),
        view:async(path,opts)=>wrapFileOp(()=>this.files.view(id,path,opts)),
      },
      web:{
        search:async(query,count,signal)=>this.settings.webSearch(query,count,signal),
        fetch:async(url,signal)=>this.settings.webFetch(url,signal),
      },
      presentExercise: (input, runId) => {
        const s = this.session(id);
        if (s.view.role !== 'teacher') throw new ApplicationError('FORBIDDEN', '仅教师会话可出示交互题卡。');
        const pending = this.exercises(id).find(item => item.status === 'pending');
        if (pending) throw new ApplicationError('CONFLICT', `当前会话还有未作答且未跳过的交互题卡（ID: ${pending.id}），本轮不可重试，请先用文字回应学生并等待其作答或跳过。`);
        const exercise = validateExerciseSpec(input);
        const record: ExerciseRecord = {
          id: randomUUID(), sessionId: id, courseId: s.view.courseId, runId,
          status: 'pending', exercise, createdAt: new Date().toISOString(),
        };
        this.store.put('exercise', record.id, record.courseId, record);
        this.publish('exercise.created', { sessionId: id, courseId: record.courseId, exercise: record });
        return record;
      },
      suggestFinish:()=>{const s=this.session(id);if(s.view.role!=='teacher')throw new ApplicationError('FORBIDDEN','仅teacher可建议收尾。');return this.card('teaching.finish-suggested',{sessionId:id,courseId:s.view.courseId});},
      readMainContext:()=>{const s=this.session(id);if(s.view.role!=='main')throw new ApplicationError('FORBIDDEN','仅main可读整体规划。');const c=this.course(s.view.courseId),r=this.store.route(c.id),states=this.store.states(c.id);return {goal:c.goal,depth:c.depth,route:r,planning:this.store.planning(c.id),proposal:this.revisions.get(c.id,'proposal'),notifications:this.store.objects<{courseId:string}>('notification').filter(n=>n.courseId===c.id),nodes:(r?.nodes??[]).map(n=>({title:n.title,...nodeStatusOf(states.find(s=>s.nodeId===n.id))}))};},
      plan:async input=>{const s=this.session(id);if(s.view.role!=='main')throw new ApplicationError('FORBIDDEN','仅main可更新需求。');if(!Check(Type.Partial(LearningRequestSchema),input))throw new ApplicationError('INVALID_INPUT','需求格式无效。');const p=this.planning.get(s.view.courseId);if(planningRevision!==undefined&&p.revision!==planningRevision)throw new ApplicationError('CONFLICT','需求在模型运行期间已更新。');const result=this.planning.clarify(p.courseId,p.revision,input);planningRevision=result.revision;return result;},
      propose:async input=>{const s=this.session(id);if(s.view.role!=='main')throw new ApplicationError('FORBIDDEN','仅main可提案。');const courseId=s.view.courseId,target=this.store.route(courseId)?.status==='frozen'?'proposal':'draft';if((this.store.route(courseId)?.version??0)!==openedVersion)throw new ApplicationError('CONFLICT','正式路线在模型运行期间已更新。');const e=this.revisions.propose(courseId,target,editorRevisions[target],input);editorRevisions[target]=e.revision;const canvas=e.history[e.cursor];this.card('route',{sessionId:id,courseId,target,revision:e.revision,title:canvas.title,nodeCount:canvas.nodes.length});return e;}};
  }
  private exercises(sessionId: string): ExerciseRecord[] {
    return this.store.objects<ExerciseRecord>('exercise').filter(record => record.sessionId === sessionId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  private card(type:string,data:{sessionId:string;courseId:string;[key:string]:unknown}){const card={id:randomUUID(),type,...data};this.store.put('card',card.id,data.courseId,card);this.publish('card.created',{card,...data});return card;}
  private async recoverPendingReviews(): Promise<void> {
    const tasks = this.scheduler.list();
    const scheduledReports = new Set(tasks.filter(task => task.command.type === 'report.review').map(task => task.command.reportId));
    for (const task of tasks) {
      if (task.command.type !== 'session.finish' || !['interrupted', 'stopped', 'failed', 'succeeded'].includes(task.status)) continue;
      const report = this.store.reports(task.courseId).find(item => item.teacherId === task.sessionId);
      if (report?.status !== 'pending' || scheduledReports.has(report.id)) continue;
      scheduledReports.add(report.id);
      await this.queuePendingReview(task).catch(() => {});
    }
  }

  private async queuePendingReview(task: Task): Promise<void> {
    if (this.closed || this.store.isSessionBlocked(task.sessionId, task.courseId)) return;
    const report = this.store.reports(task.courseId).find(item => item.teacherId === task.sessionId);
    if (report?.status !== 'pending') return;
    const inFlight = this.pendingReviewRuns.get(report.id);
    if (inFlight) return inFlight;
    const pending = this.scheduleReview(task, report.id);
    this.pendingReviewRuns.set(report.id, pending);
    try { await pending; }
    finally { this.pendingReviewRuns.delete(report.id); }
  }

  private async scheduleReview(task: Task, reportId: string): Promise<void> {
    let main = this.store.sessions().filter(item => item.view.courseId === task.courseId && item.view.role === 'main'
      && item.view.status !== 'closed' && !this.store.isSessionBlocked(item.view.id, task.courseId)).at(-1)?.view;
    if (!main) {
      const opened = await this.core.execute({type:'session.open-main', courseId:task.courseId});
      if (opened.ok && opened.data.kind === 'session') main = opened.data.session;
    }
    if (!main || this.closed || this.store.isSessionBlocked(task.sessionId, task.courseId)
      || this.store.isSessionBlocked(main.id, task.courseId) || this.store.report(reportId)?.status !== 'pending') return;
    if (!this.scheduler.list().some(item => item.command.type === 'report.review' && item.command.reportId === reportId
      && ['queued', 'running', 'paused'].includes(item.status))) {
      this.scheduler.enqueue(main.id, task.courseId, {type:'report.review', sessionId:main.id, reportId}, task.model);
    }
  }

  private async run(task:Task, signal:AbortSignal):Promise<unknown> {
    if(task.command.type==='settings.test'){
      try{
        const requestId=String(task.command.requestId),apiKey=this.connectionTestKeys.get(requestId);
        this.connectionTestKeys.delete(requestId);
        if(task.command.usesDraftKey&&!apiKey)throw new ApplicationError('MODEL_NOT_CONFIGURED','请重新输入 API Key 后发起测试。');
        return {ok:true,data:await this.settings.test(task.model,apiKey)};
      }
      catch(error){return {ok:false,error:{message:error instanceof ApplicationError?error.message:'连接测试失败，请检查密钥、模型权限或网络。'}};}
    }
    if(task.command.type==='route.generate'){this.session(task.sessionId);const route=await this.planning.generate(task.courseId,Number(task.command.expectedRevision),new PiCoursePlanner(join(this.root,'pi'),task.model),signal);signal.throwIfAborted();this.card('route',{sessionId:task.sessionId,courseId:task.courseId,target:'legacy-draft',revision:route.revision,title:route.title,nodeCount:route.nodes.length});return {ok:true,data:{route}};}
    this.session(task.sessionId);
    if(task.command.type==='report.review'){const report=this.store.reports(task.courseId).find(r=>r.id===task.command.reportId);if(report&&report.status!=='pending')return {ok:true,data:{kind:'report',report}};}
    await this.core.releaseRuntime(task.sessionId);this.runtime.select(task.sessionId,task.model);
    if(this.store.object<Task>('task',task.id)?.status!=='running')return {ok:false,error:{code:'CLOSED',message:'任务已停止。'}};
    try {
      return await this.core.execute(task.command);
    } finally {
      if (task.command.type === 'session.finish') await this.queuePendingReview(task);
    }
  }
  async execute(input:unknown):Promise<unknown> {
    if(this.closed)return {ok:false,error:{code:'DISPOSED',message:'后端已关闭。'}};
    if(!Check(BackendCommandSchema,input))return {ok:false,error:{code:'INVALID_INPUT',message:'命令格式不正确。'}};
    const command=structuredClone(input), requestId=command.requestId??randomUUID();
    const canonical=(v:unknown):unknown=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,value])=>[k,canonical(value)])):v;
    const {requestId:ignored,...body}=command;
    const hash=createHash('sha256').update(JSON.stringify(canonical(body))).digest('hex');command.requestId=requestId;
    const cached=this.store.object<{hash:string;result:unknown}>('receipt',requestId);
    if(cached)return cached.hash===hash?cached.result:{ok:false,requestId,error:{code:'CONFLICT',message:'同一requestId不能用于不同操作。'}};
    const pending=this.inflight.get(requestId);if(pending)return pending.hash===hash?pending.promise:{ok:false,requestId,error:{code:'CONFLICT',message:'请求标识冲突。'}};
    const promise=(async()=>{
      try{const data=await this.handle(command);const result={ok:true,requestId,data};
        // Receipts contain no request bodies or credential values. Deleted teaching receipts are removed with the teaching.
        const courseId='courseId' in command?command.courseId:'sessionId' in command?this.store.sessions().find(s=>s.view.id===command.sessionId)?.view.courseId??'':command.type==='teaching.create'?(data as {session?:{courseId:string}}).session?.courseId??'':'';
        this.store.put('receipt',requestId,courseId,{hash,result});return result;
      }catch(e){return {ok:false,requestId,error:{code:e instanceof ApplicationError?e.code:'RUNTIME_ERROR',message:e instanceof ApplicationError?e.message:'操作失败，请查询实际状态，不自动重试。'}};}
    })();this.inflight.set(requestId,{hash,promise});try{return await promise;}finally{this.inflight.delete(requestId);}
  }
  private async handle(c:import('typebox').Static<typeof BackendCommandSchema>):Promise<unknown> {
    if('courseId'in c&&c.type!=='teaching.delete')this.course(c.courseId);
    if('sessionId'in c&&c.type!=='side.delete'&&c.type!=='session.delete')this.session(c.sessionId);
    switch(c.type){
      case 'route.generate':{let main=this.store.sessions().find(s=>s.view.courseId===c.courseId&&s.view.role==='main'&&s.view.status!=='closed'&&!this.store.isSessionBlocked(s.view.id,s.view.courseId));if(!main){const result=this.unwrap(await this.core.execute({type:'session.open-main',courseId:c.courseId}));if(result.kind==='session')main=this.session(result.session.id);}if(!main)throw new ApplicationError('NOT_FOUND','请先打开main。');return this.scheduler.enqueue(main.view.id,c.courseId,c,this.settings.get().model);}
      case 'teaching.create':{const workspace=await this.resolveWorkspaceDirectory(c.workspace,c.createDirectory===true,c.createDirectory===true);const id=`teaching-${createHash('sha256').update(c.requestId!).digest('hex').slice(0,32)}`;if(this.store.object('deleted',id))throw new ApplicationError('NOT_FOUND','原教学已删除；重新创建请使用新操作标识。');const existing=this.store.course(id);if(existing){if(existing.title!==c.title||existing.workspace!==workspace)throw new ApplicationError('CONFLICT','创建标识已用于其他教学。');const main=this.store.sessions().find(s=>s.view.courseId===id&&s.view.role==='main'&&!this.store.isSessionBlocked(s.view.id,s.view.courseId));if(main)return {kind:'session',session:main.view};}else this.store.transaction(()=>{this.store.saveCourse({id,title:c.title,workspace,goal:'',depth:'',fixture:!this.settings.get().model});this.store.savePlanning({courseId:id,revision:1,input:{goal:''},status:'needs_clarification',questions:[{field:'basis',question:'请在main中说明目标、基础和希望达到的深度。'}]});});return this.unwrap(await this.core.execute({type:'session.open-main',courseId:id}));}
      case 'workspace.create':{const created=await this.resolveWorkspaceDirectory(c.path,true,true);return {path:created};}
      case 'editor.save':return this.revisions.save(c.courseId,c.target,c.expectedRevision,c.canvas);
      case 'editor.move':return this.revisions.move(c.courseId,c.target,c.expectedRevision,c.direction);
      case 'route.save-formal':{const route=this.revisions.apply(c.courseId,c.expectedVersion,c.canvas,c.choices);this.publish('card.route-applied',{courseId:c.courseId,route});return route;}
      case 'proposal.confirm':{const route=this.revisions.apply(c.courseId,c.expectedVersion,undefined,c.choices,c.expectedRevision);this.publish('card.route-applied',{courseId:c.courseId,route});return route;}
      case 'route.confirm':{const e=this.revisions.get(c.courseId,'draft');if(e){if(e.revision!==c.expectedRevision||e.status!=='editing')throw new ApplicationError('CONFLICT','草案已变更或已经应用。');const route=this.revisions.apply(c.courseId,e.baseVersion,e.history[e.cursor],{});this.publish('card.route-applied',{courseId:c.courseId,route});return route;}const draft=this.store.route(c.courseId);if(!draft||draft.revision!==c.expectedRevision)throw new ApplicationError('CONFLICT','草案已变更。');if(draft.status==='frozen')return {kind:'route',route:draft};return this.revisions.apply(c.courseId,draft.version,this.revisions.canvas(c.courseId),{});}
      case 'proposal.reject':return this.revisions.reject(c.courseId,c.expectedRevision);
      case 'layout.save':{const before=this.store.object<{revision:number}>('layout',c.courseId);if((before?.revision??0)!==c.expectedRevision)throw new ApplicationError('CONFLICT','布局已更新。');const value={revision:c.expectedRevision+1,value:c.value};this.store.put('layout',c.courseId,c.courseId,value);return value;}
      case 'message.send':case 'session.finish':case 'report.review':return this.scheduler.enqueue(c.sessionId,this.session(c.sessionId).view.courseId,c,this.settings.get().model);
      case 'exercise.submit': {
        const { view } = this.session(c.sessionId);
        if (view.role !== 'teacher') throw new ApplicationError('FORBIDDEN', '仅教师会话可提交交互题作答。');
        const { exercise, task } = this.store.transaction(() => {
          const record = this.store.object<ExerciseRecord>('exercise', c.exerciseId);
          if (!record || record.sessionId !== c.sessionId) {
            throw new ApplicationError('NOT_FOUND', '当前会话中没有这道交互题。');
          }
          const submission = validateExerciseSubmission(record, c);
          if (view.status === 'closed') throw new ApplicationError('CLOSED', '会话已关闭。');
          if (this.store.reports(record.courseId).some(report => report.teacherId === c.sessionId)) {
            throw new ApplicationError('REPORT_FINALIZED', '本次教学已提交报告；再次学习请创建新的 teacher 会话。');
          }
          const text = formatExerciseUserMessage(record, submission);
          const command = { type: 'message.send', sessionId: c.sessionId, requestId: c.requestId, text };
          if (!Check(CommandSchema, command)) throw new ApplicationError('INVALID_INPUT', '交互题作答无法转换为有效的会话消息。');
          const updated: ExerciseRecord = { ...record, status: submission.action === 'answer' ? 'submitted' : 'skipped', submission };
          this.store.put('exercise', updated.id, updated.courseId, updated);
          const task = this.scheduler.enqueue(c.sessionId, updated.courseId, command, this.settings.get().model);
          return { exercise: updated, task };
        });
        this.publish('exercise.updated', { sessionId: c.sessionId, courseId: exercise.courseId, exercise });
        return { exercise, task };
      }
      case 'message.attach':{const grants=[];for(const path of c.files)grants.push(await this.files.authorize(c.sessionId,path,false));return this.scheduler.enqueue(c.sessionId,this.session(c.sessionId).view.courseId,{type:'message.send',sessionId:c.sessionId,requestId:c.requestId,text:`${c.text}\n用户为本会话授权读取的附件路径：${grants.map(g=>g.path).join('\n')}`},this.settings.get().model);}
      case 'queue.edit':return this.scheduler.edit(c.taskId,c.expectedRevision,c.text);
      case 'queue.cancel':return this.scheduler.edit(c.taskId,c.expectedRevision,undefined,true);
      case 'queue.resume':this.scheduler.resume(c.sessionId);return {resumed:true};
      case 'run.stop':await this.scheduler.stop(c.sessionId);return {stopped:true};
      case 'task.retry':{const t=this.scheduler.list().find(t=>t.id===c.taskId);if(!t||!['failed','interrupted','stopped'].includes(t.status))throw new ApplicationError('CONFLICT','仅失败或已停止任务可手动重试。');if(t.command.usesDraftKey)throw new ApplicationError('INVALID_INPUT','请重新输入 API Key 后发起测试。');if(t.command.type!=='settings.test')this.session(t.sessionId);const next=this.scheduler.enqueue(t.sessionId,t.courseId,{...t.command,requestId:c.requestId},this.settings.get().model);return next;}
      case 'file.authorize':return this.files.authorize(c.sessionId,c.path,c.confirmExternal??false);
      case 'file.revoke':this.files.revoke(c.sessionId,c.path);return {revoked:true};
      case 'settings.update':{const value=await this.settings.update(c.expectedRevision,c.patch,c.apiKey,c.apiKeyProvider,c.searchApiKey,c.searchApiKeyProvider);this.scheduler.setLimit(value.concurrency);this.runtime.defaultSelection(value.model);return this.settings.view();}
      case 'settings.test':{
        const id='$connection-test',tests=this.scheduler.list().filter(t=>t.sessionId===id);
        const existing=tests.find(t=>t.command.requestId===c.requestId||t.status==='running'||t.status==='queued');
        if(existing){if(c.draft&&existing.command.requestId!==c.requestId)throw new ApplicationError('BUSY','已有连接测试正在进行。');return existing;}
        for(const paused of tests.filter(t=>t.status==='paused'))this.scheduler.edit(paused.id,paused.revision,undefined,true);
        this.scheduler.resume(id);
        if(!c.draft)return this.scheduler.enqueue(id,'',c,this.settings.get().model);
        const draftKey=c.draft.apiKey?.trim();
        const task=this.scheduler.enqueue(id,'',{type:c.type,requestId:c.requestId,confirm:c.confirm,...(draftKey?{usesDraftKey:true}:{})},c.draft.selection);
        if(draftKey)this.connectionTestKeys.set(c.requestId!,draftKey);
        return task;
      }
      case 'teaching.rename':{
        const course=this.store.course(c.courseId);if(!course)throw new ApplicationError('NOT_FOUND','教学不存在。');
        const next={...course,title:c.title.trim()};
        this.store.transaction(()=>{this.store.saveCourse(next);if(course.workspace)this.store.put('teaching-title',course.id,course.id,next.title);});
        this.publish('course.updated',{courseId:next.id,course:next});return {course:next};
      }
      case 'session.rename':case 'session.pin':{const session=this.core.updatePresentation(c.sessionId,c.type==='session.rename'?{customName:c.name.trim()}:{pinned:c.pinned});this.publish('session.presentation-changed',{sessionId:c.sessionId,courseId:session.courseId,session});return {session};}
      case 'teaching.delete':case 'side.delete':case 'session.delete':return deleteHistory(this,c);
      case 'session.compact':{
        this.session(c.sessionId);
        this.runtimeDefaultModel();
        const result=await this.core.compactSession(c.sessionId,c.instructions);
        this.publish('session.compacted',{sessionId:c.sessionId,tokensBefore:result.tokensBefore,tokensAfter:result.tokensAfter,contextUsage:result.contextUsage});
        return result;
      }
      default:{if(c.type==='session.open-main'||c.type==='session.open-teacher'||c.type==='session.next'){
          // Existing sessions use submission-time model snapshots; new sessions use current settings.
          this.runtimeDefaultModel();
        }
        const result=this.unwrap(await this.core.execute(c));
        if(c.type==='course.clarify'){const course=this.store.course(c.courseId);if(course?.workspace){const originalTitle=this.store.object<string>('teaching-title',course.id);if(originalTitle)this.store.saveCourse({...course,title:originalTitle});}}
        return result;
      }
    }
  }
  private async resolveWorkspaceDirectory(rawPath:string,createIfMissing:boolean,requirePublic:boolean):Promise<string> {
    const trimmed=rawPath.trim();
    if(!trimmed||!isAbsolute(trimmed))throw new ApplicationError('INVALID_INPUT','请输入绝对文件夹路径。');
    const normalized=resolve(trimmed);
    try{
      const actual=await realpath(normalized);
      if(requirePublic)await this.files.assertPublic(actual);
      if(!(await stat(actual)).isDirectory())throw new ApplicationError('INVALID_INPUT','该路径不是文件夹，请选择文件夹。');
      return actual;
    }catch(error){
      if((error as NodeJS.ErrnoException)?.code!=='ENOENT')throw error;
      if(!createIfMissing)throw new ApplicationError('NOT_FOUND',`未查到目录：${normalized}`);
      let ancestor=dirname(normalized);
      while(ancestor&&ancestor!==dirname(ancestor)){
        try{await this.files.assertPublic(await realpath(ancestor));break;}catch(e){if((e as NodeJS.ErrnoException)?.code!=='ENOENT')throw e;ancestor=dirname(ancestor);}
      }
      await mkdir(normalized,{recursive:true});
      const actual=await realpath(normalized);
      await this.files.assertPublic(actual);
      return actual;
    }
  }
  private runtimeDefaultModel():void{this.runtime.defaultSelection(this.settings.get().model);}
  private unwrap<T>(result:{ok:true;data:T}|{ok:false;error:{code:import('./contracts.ts').ErrorCode;message:string}}):T{if(!result.ok)throw new ApplicationError(result.error.code,result.error.message);return result.data;}
  async query(input:unknown):Promise<unknown>{
    if(this.closed)return {ok:false,error:{code:'DISPOSED',message:'后端已关闭。'}};
    if(!Check(BackendQuerySchema,input))return {ok:false,error:{code:'INVALID_INPUT',message:'查询格式不正确。'}};
    try{
      const c=input;if('courseId'in c)this.course(c.courseId);if('sessionId'in c&&c.sessionId)this.session(c.sessionId);
      let data:unknown;
      switch(c.type){
        case 'workspace.browse':{const current=await this.resolveWorkspaceDirectory(c.path,false,true);const entries=await readdir(current,{withFileTypes:true});data={path:current,parent:dirname(current)===current?null:dirname(current),directories:entries.filter(entry=>entry.isDirectory()&&!entry.name.startsWith('.')).map(entry=>entry.name).sort((a,b)=>a.localeCompare(b,'zh-CN')).slice(0,500).map(name=>({name,path:join(current,name)}))};break;}
        case 'backend.state':data={instanceId:this.instanceId,sequence:this.sequence,gap:(c.after??0)<(this.events[0]?.sequence??1)-1,events:this.events.filter(e=>e.sequence>(c.after??0)),tasks:this.scheduler.list()};break;
        case 'teacher.prepare':{const course=this.course(c.courseId),route=this.store.route(c.courseId),states=this.store.states(c.courseId);const nodeId=c.nodeId??progressOf(c.courseId,route,states).currentNodeId;if(!nodeId)throw new ApplicationError('CONFLICT','没有待进入节点。');data=prepareTeacher(course,route,states,this.store.reports(c.courseId),nodeId,this.store.planning(c.courseId)?.input.basis??'',this.store);break;}
        case 'route.get': case 'conversation.get': {
          const result = this.core.query(c);
          if (!result.ok) return result;
          const record = c.type === 'conversation.get' ? this.session(c.sessionId) : undefined;
          const courseId = c.type === 'route.get' ? c.courseId : record!.view.courseId;
          const route = record ? this.store.routeAtVersion(courseId, record.view.routeVersion) ?? this.store.route(courseId) : this.store.route(courseId);
          const knownSet = route?.concepts?.length ? projectKnownSet(route, this.store.states(courseId), this.store.reports(courseId)).map(entry => {
            const definition = route.concepts!.find(concept => concept.id === entry.conceptId)!;
            return { conceptId: entry.conceptId, name: definition.name, scopeNote: definition.scopeNote, status: entry.status, evidenceRefs: entry.evidenceRefs };
          }) : undefined;
          const nodeConcepts = record?.view.role === 'teacher'
            ? (record.spec.node?.conceptIds?.length ? record.spec.node.conceptIds : route?.nodes.find(n => n.id === record.view.nodeId)?.conceptIds)
            : undefined;
          const contextUsage = c.type === 'conversation.get' ? this.runtime.contextUsage?.(c.sessionId) : undefined;
          const exercises = record ? this.exercises(record.view.id) : [];
          return { ...result, data: { ...result.data, ...(knownSet ? { knownSet } : {}),
            ...(exercises.length ? { exercises } : {}),
            ...(nodeConcepts?.length ? { conceptIds: nodeConcepts } : {}),
            ...(contextUsage ? { contextUsage } : {}),
            ...(record?.view.role === 'teacher' && record.spec.conceptProjection ? { conceptProjection: record.spec.conceptProjection } : {}) } };
        }
        case 'editor.get':data=this.revisions.get(c.courseId,c.target)??null;break;
        case 'layout.get':data=this.store.object('layout',c.courseId)??null;break;
        case 'route.diff':{const proposal=this.revisions.get(c.courseId,'proposal'),formal=this.store.route(c.courseId),canvas=proposal?.history[proposal.cursor];const before=formal?.nodes??[],after=canvas?.nodes??[];data={formal,proposal:canvas,status:proposal?.status,revision:proposal?.revision,added:after.filter(n=>!before.some(b=>b.id===n.id)),removed:before.filter(n=>!after.some(a=>a.id===n.id)),changed:after.filter(n=>{const b=before.find(b=>b.id===n.id);return b&&(b.title!==n.title||b.goal!==n.goal||JSON.stringify(b.criteria)!==JSON.stringify(n.criteria));}),orderChanged:JSON.stringify(before.map(n=>n.id))!==JSON.stringify(after.map(n=>n.id))};break;}
        case 'task.list':data=this.scheduler.list().filter(t=>!c.sessionId||t.sessionId===c.sessionId);break;
        case 'settings.get':data=await this.settings.view();break;
        case 'settings.models':data=await this.settings.models(c.provider);break;
        case 'file.grants':data=this.files.grants(c.sessionId);break;
        case 'exercise.list':data=this.exercises(c.sessionId);break;
        case 'card.list':data=this.store.objects<{sessionId:string}>('card').filter(card=>card.sessionId===c.sessionId);break;
        case 'file.read':data=await this.files.read(c.sessionId,c.path);break;
        case 'file.tree':{const root=this.course(c.courseId).workspace;if(!root)throw new ApplicationError('NOT_FOUND','课程尚未绑定工作区。');const target=await resolvedFile(c.path??'.',root);await this.files.assertPublic(target);data=(await tree(root,target)).entries;break;}
        case 'file.preview':{const course=this.course(c.courseId),attachDir=this.files.attachmentsDir(course.id);const root=course.workspace?await realpath(course.workspace):undefined;const actual=await resolvedFile(c.path,root??attachDir??process.cwd());const inWorkspace=root?inside(root,actual):false;const inAttach=attachDir?inside(resolve(attachDir),actual):false;if(!inWorkspace&&!inAttach)throw new ApplicationError('FORBIDDEN','预览仅限工作区或本课程附件。');await this.files.assertPublic(actual);data=await previewDocument(actual);break;}
        default:return this.core.query(c);
      }return {ok:true,data};
    }catch(e){return {ok:false,error:{code:e instanceof ApplicationError?e.code:'RUNTIME_ERROR',message:e instanceof ApplicationError?e.message:'查询失败。'}};}
  }
  async dispose():Promise<void>{if(this.closed)return;this.closed=true;await this.scheduler.dispose();await this.reviewRecovery;this.connectionTestKeys.clear();await this.core.dispose();this.listeners.clear();}
}
