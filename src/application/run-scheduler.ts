import { randomUUID } from 'node:crypto';
import type { ModelSelection } from './planning-ports.ts';
import type { SqliteLearningStore } from '../adapters/sqlite-learning-store.ts';
import { ApplicationError } from './errors.ts';

export interface Task { id:string; sessionId:string; courseId:string; revision:number; submittedAt?:string; command:Record<string,unknown>; model?:ModelSelection; status:'queued'|'running'|'paused'|'succeeded'|'failed'|'stopped'|'interrupted'|'cancelled'; result?:unknown }
const backgroundTask = (task: Task) =>
  task.command.type === 'route.detour-patch' || task.command.type === 'session.observe' ? task.command.type : undefined;

export class RunScheduler {
  private limit=2;
  private readonly running=new Map<string,Task>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly paused=new Set<string>();
  private readonly blocked=new Set<string>();
  private readonly executions=new Map<string,Promise<void>>();
  private disposed=false;
  private readonly store:SqliteLearningStore;
  private readonly executeTask:(task:Task, signal:AbortSignal)=>Promise<unknown>;
  private readonly abort:(id:string, task?:Task)=>Promise<void>;
  private readonly emit:(task:Task)=>void;
  constructor(store:SqliteLearningStore, executeTask:(task:Task, signal:AbortSignal)=>Promise<unknown>, abort:(id:string, task?:Task)=>Promise<void>, emit:(task:Task)=>void) {
    this.store=store;this.executeTask=executeTask;this.abort=abort;this.emit=emit;
    for (const task of this.list()) {
      if (!['running', 'queued', 'paused'].includes(task.status)) continue;
      if (task.command.type === 'session.observe') {
        task.status = task.status === 'running' ? 'interrupted' : 'cancelled';
      } else {
        task.status = task.status === 'running' ? 'interrupted' : 'paused';
        this.paused.add(task.sessionId);
      }
      this.save(task);
    }
  }
  private save(task:Task):void {this.store.put('task',task.id,task.courseId,task);this.emit(structuredClone(task));}
  list():Task[]{return this.store.objects('task');}
  setLimit(n:number):void {if(!Number.isInteger(n)||n<1||n>16)throw new ApplicationError('INVALID_INPUT','并发数应为1至16的整数。');this.limit=n;this.pump();}
  enqueue(sessionId:string,courseId:string,command:Record<string,unknown>,model?:ModelSelection):Task {
    if(this.blocked.has(sessionId)||this.disposed)throw new ApplicationError('NOT_FOUND','目标不接收新任务。');
    if(command.requestId){const existing=this.list().find(t=>t.command.requestId===command.requestId);if(existing){const stable=(v:Record<string,unknown>)=>JSON.stringify(Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))));if(stable(existing.command)!==stable(command))throw new ApplicationError('CONFLICT','请求标识已用于其他任务。');return existing;}}
    if(['session.finish','report.review'].includes(String(command.type))){const existing=this.list().find(t=>t.sessionId===sessionId&&t.command.type===command.type&&t.command.reportId===command.reportId&&['queued','running','paused'].includes(t.status));if(existing)return existing;}
    const task:Task={id:randomUUID(),sessionId,courseId,revision:1,submittedAt:new Date().toISOString(),command:structuredClone(command),model:structuredClone(model),status:this.paused.has(sessionId)?'paused':'queued'};
    this.save(task);queueMicrotask(()=>this.pump());return structuredClone(task);
  }
  edit(id:string,revision:number,text?:string,cancel=false):Task {
    const t=this.store.object<Task>('task',id);
    if(!t||t.revision!==revision||!['queued','paused'].includes(t.status))throw new ApplicationError('CONFLICT','仅能修改当前修订的待发送任务。');
    if(cancel)t.status='cancelled';else {if(t.command.type!=='message.send'||!text?.trim())throw new ApplicationError('INVALID_INPUT','仅支持修改待发消息文本。');t.command.text=text;}
    t.revision++;this.save(t);return t;
  }
  resume(id:string):void {if(this.blocked.has(id))throw new ApplicationError('NOT_FOUND','目标正在删除。');this.paused.delete(id);for(const t of this.list().filter(t=>t.sessionId===id&&t.status==='paused')){t.status='queued';t.revision++;this.save(t);}this.pump();}
  async stop(id:string):Promise<void> {
    this.paused.add(id);
    for(const t of this.list().filter(t=>t.sessionId===id&&['queued','running'].includes(t.status))){t.status=t.status==='running'?'stopped':'paused';t.revision++;this.save(t);}
    this.controllers.get(id)?.abort(new ApplicationError('CLOSED', '任务已停止。'));
    await this.abort(id, this.running.get(id));
  }
  async block(ids:string[]):Promise<void>{for(const id of ids)this.blocked.add(id);await Promise.all(ids.map(id=>this.stop(id)));for(const t of this.list().filter(t=>ids.includes(t.sessionId)&&['paused','queued'].includes(t.status))){t.status='cancelled';this.save(t);}}
  private pump():void {
    if(this.disposed)return;
    // Give each background task type a slot independent of the chat limit.
    const activeBackground = new Set([...this.running.values()].map(backgroundTask).filter(type => type !== undefined));
    let foregroundRunning = this.running.size - activeBackground.size;
    for(const t of this.list()) {
      if(t.status!=='queued'||this.paused.has(t.sessionId)||this.running.has(t.sessionId)||this.blocked.has(t.sessionId))continue;
      const background = backgroundTask(t);
      if (background) {
        if (activeBackground.has(background)) continue;
        activeBackground.add(background);
      } else {
        if (foregroundRunning >= this.limit) continue;
        foregroundRunning++;
      }
      const controller = new AbortController();
      this.controllers.set(t.sessionId, controller);
      t.status='running';t.revision++;this.running.set(t.sessionId,t);this.save(t);
      const p=Promise.resolve().then(()=>this.run(t, controller.signal));this.executions.set(t.sessionId,p);
    }
  }
  private async run(task:Task, signal:AbortSignal):Promise<void> {
    try {
      signal.throwIfAborted();
      const result=await this.executeTask(structuredClone(task), signal);
      if(this.blocked.has(task.sessionId))return;
      const current=this.store.object<Task>('task',task.id);
      if(!current||current.status==='stopped')return;
      task.result=result;
      task.status=(result && typeof result==='object' && 'ok' in result && !result.ok)?'failed':'succeeded';
      if(task.status==='failed' && !backgroundTask(task))this.pause(task.sessionId);
      task.revision++;this.save(task);
    } catch (error) {
      const current = this.store.object<Task>('task', task.id);
      if(!this.blocked.has(task.sessionId)&&current&&current.status!=='stopped'){task.status='failed';task.result=error instanceof ApplicationError ? {ok:false,error:{code:error.code,message:error.message}} : {error:'运行失败，请核对已生效业务结果后手动重试。'};task.revision++;if(!backgroundTask(task))this.pause(task.sessionId);this.save(task);}
    } finally {this.controllers.delete(task.sessionId);this.running.delete(task.sessionId);this.executions.delete(task.sessionId);queueMicrotask(()=>this.pump());}
  }
  private pause(id:string):void {this.paused.add(id);for(const t of this.list().filter(t=>t.sessionId===id&&t.status==='queued')){t.status='paused';t.revision++;this.save(t);}}
  async idle():Promise<void>{while(this.executions.size)await Promise.all([...this.executions.values()]);}
  async dispose():Promise<void>{this.disposed=true;await Promise.all([...this.running.keys()].map(id=>this.stop(id)));await this.idle();}
}
