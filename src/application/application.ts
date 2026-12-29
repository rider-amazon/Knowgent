import { randomUUID } from 'node:crypto';
import { Check } from 'typebox/value';
import { CommandSchema, QuerySchema } from './contracts.ts';
import type {
  AppEvent, ApplicationApi, Command, CommandOutput, ConversationMessage, CourseReader, ErrorCode,
  EventPayload, QueryOutput, Result, SessionRuntime, SessionView,
} from './contracts.ts';
import type { ApplicationPersistence, LearningCoordinator, RuntimeOpenOptions, RuntimeSendOptions, StoredSession } from './learning-ports.ts';
import type { PlanningCoordinator } from './planning-ports.ts';
import { passed, progressOf } from '../domain/planning.ts';
import { nodeStatusOf } from '../domain/types.ts';
import { ApplicationError } from './errors.ts';
import {prepareTeacher,selectTeacherContext} from './teacher-context.ts';
import { FINISH_PROMPT } from '../domain/reports.ts';
import { operationReceipt } from './operation-receipt.ts';

export class TeachingApplication implements ApplicationApi {
  private readonly courses: CourseReader;
  private readonly runtime: SessionRuntime;
  private readonly sessions = new Map<string, SessionView>();
  private readonly conversations = new Map<string, ConversationMessage[]>();
  private readonly listeners = new Set<{ listener: (event: AppEvent) => void; sessionId?: string }>();
  private readonly pending = new Set<Promise<unknown>>();
  private sequence = 0;
  private disposed = false;
  private disposal?: Promise<void>;
  private readonly persistence?: ApplicationPersistence;
  private readonly learning?: LearningCoordinator;
  private readonly planning?: PlanningCoordinator;
  private readonly stored = new Map<string, StoredSession>();
  private readonly activeRuntime = new Set<string>();
  private readonly cloning = new Set<string>();
  private readonly activeRuns = new Map<string, { requestId: string; runId: string }>();
  private readonly retired = new Set<string>();
  private readonly stoppedRuns=new Set<string>();
  private readonly extraBindings?: (id:string) => Partial<import('./learning-ports.ts').RuntimeBindings>;

  constructor(courses: CourseReader, runtime: SessionRuntime, options: { persistence?: ApplicationPersistence; learning?: LearningCoordinator; planning?: PlanningCoordinator; bindings?: (id:string)=>Partial<import('./learning-ports.ts').RuntimeBindings> } = {}) {
    this.courses = courses;
    this.runtime = runtime;
    this.persistence = options.persistence;
    this.learning = options.learning;
    this.planning = options.planning;
    this.extraBindings=options.bindings;
    for (const record of this.persistence?.sessions() ?? []) {
      if(this.persistence?.isSessionBlocked?.(record.view.id,record.view.courseId))continue;
      if (record.view.status === 'running') {
        record.view.status = 'open'; record.view.interrupted = true;
        this.persistence!.saveSession(record);
      }
      this.stored.set(record.view.id, record);
      this.sessions.set(record.view.id, record.view);
      this.conversations.set(record.view.id, this.persistence!.conversation(record.view.id));
    }
  }

  private saveSession(session: SessionView): void {
    if(this.retired.has(session.id))return;
    const record = this.stored.get(session.id);
    if (record) this.persistence?.saveSession(record);
  }

  private addMessage(sessionId: string, message: ConversationMessage): void {
    if(this.retired.has(sessionId)) throw new Error('Session retired');
    this.persistence?.appendMessage(sessionId, message);
    this.conversations.get(sessionId)!.push(message);
  }

  private learnerBasis(courseId:string):string {try{return this.planning?.get(courseId).input.basis??'';}catch(e){if(e instanceof ApplicationError&&e.code==='NOT_FOUND')return '';throw e;}}

  private runtimeOptions(id: string): RuntimeOpenOptions {
    const { consumeSteering, ...extra } = this.extraBindings?.(id) ?? {};
    const role = this.stored.get(id)?.view.role;
    if (role === 'side') return { reference: this.stored.get(id)?.reference, allowEmpty: false, readFile:extra.readFile, listFiles:extra.listFiles, documents:extra.documents, web:extra.web };
    const bindings = this.learning?.bindings(id);
    return { reference: this.stored.get(id)?.reference, allowEmpty: (this.conversations.get(id)?.length ?? 0) === 0,
      ...(bindings ? { bindings: {
        ...extra,
        ...(role === 'teacher' && consumeSteering ? { consumeSteering } : {}),
        readLearningProcess:(nodeId:string)=>{const record=this.stored.get(id)!;if(record.view.role!=='teacher')throw new ApplicationError('FORBIDDEN','仅当前 teacher 可读取选定报告。');const item=record.learningHistory?.find(h=>h.nodeId===nodeId);if(!item)throw new ApplicationError('FORBIDDEN','该节点没有本次选定的有效报告。');return {nodeId,title:item.title,reportId:item.report.id,sourceCriteria:item.criteria,learningProcess:item.report.payload.learningProcess??null,...(!item.report.payload.learningProcess?{legacy:'旧报告没有独立学习过程；以下为原始逐项理由与证据，不是新生成的过程记录。',criteria:item.report.payload.criteria}: {})};},
        readMainContext: () => {
          const view = this.sessions.get(id)!;
          if (view.role !== 'main') throw new ApplicationError('FORBIDDEN', '仅 main 可读取课程整体上下文。');
          if(extra.readMainContext)return extra.readMainContext();
          const course = this.courses.course(view.courseId)!;
          const states = this.courses.states(view.courseId);
          return { goal: course.goal, depth: course.depth, nodes: (this.courses.route(view.courseId)?.nodes ?? []).map((node) => {
            const state = states.find((item) => item.nodeId === node.id);
            return { title: node.title, ...nodeStatusOf(state) };
          }) };
        },
        submitReport: async (payload: unknown) => {
          if(this.retired.has(id))throw new Error('Session retired');
          const report = await bindings.submitReport(payload);
          const run = this.activeRuns.get(id);
          if (run) this.emit(run.requestId, id, { type: 'report.updated', runId: run.runId, report });
          return report;
        },
        reviewReport: async (reportId: string, decision: 'approve' | 'reject', reason: string, acceptedProposedConceptIds?: string[]) => {
          if(this.retired.has(id))throw new Error('Session retired');
          const previous = this.learning!.reports(this.sessions.get(id)!.courseId).find((report) => report.id === reportId)?.status;
          const report = await bindings.reviewReport(reportId, decision, reason, acceptedProposedConceptIds);
          const run = this.activeRuns.get(id);
          if (run) {
            this.emit(run.requestId, id, { type: 'report.updated', runId: run.runId, report });
            if (report.status === 'merged' && previous !== 'merged') {
              this.emit(run.requestId, id, { type: 'state.changed', runId: run.runId, states: this.courses.states(report.courseId) });
              this.emitProgress(run.requestId, report.courseId, id);
            }
          }
          return report;
        },
      } } : {}),
    };
  }

  private async ensureRuntime(session: SessionView): Promise<void> {
    if (this.activeRuntime.has(session.id)) return;
    const record = this.stored.get(session.id);
    if (!record) throw new Error('Missing stored session');
    const reference = await this.runtime.open(session.id, record.spec, this.runtimeOptions(session.id));
    if (reference) record.reference = reference;
    this.activeRuntime.add(session.id);
    this.saveSession(session);
  }

  subscribe(listener: (event: AppEvent) => void, filter: { sessionId?: string } = {}): () => void {
    if (this.disposed) return () => {};
    const subscription = { listener, ...filter };
    this.listeners.add(subscription);
    return () => { this.listeners.delete(subscription); };
  }

  private emitProgress(requestId: string, courseId: string, sessionId?: string): void {
    this.emit(requestId, sessionId, { type: 'progress.changed', courseId, progress: progressOf(courseId, this.courses.route(courseId), this.courses.states(courseId)) });
  }

  private emit(requestId: string, sessionId: string | undefined, payload: EventPayload): void {
    const event: AppEvent = { ...payload, version: 1, eventId: randomUUID(), sequence: ++this.sequence,
      timestamp: new Date().toISOString(), requestId, sessionId };
    for (const subscription of this.listeners) {
      if (subscription.sessionId && subscription.sessionId !== sessionId) continue;
      try {
        // A display subscriber must not interrupt the model/tool loop or mutate other subscribers' data.
        void Promise.resolve(subscription.listener(structuredClone(event))).catch(() => {});
      } catch { /* Subscriber failure is isolated from application execution. */ }
    }
  }

  private failure<T>(requestId: string, code: ErrorCode, message: string): Result<T> {
    return { ok: false, requestId, error: { code, message } };
  }

  async execute(input: unknown): Promise<Result<CommandOutput>> {
    if (!Check(CommandSchema, input)) return this.failure(randomUUID(), 'INVALID_INPUT', '命令格式或参数不正确。');
    const requestId = input.requestId ?? randomUUID();
    if (this.disposed) return this.failure(requestId, 'DISPOSED', '应用已关闭。');
    const command = structuredClone(input);
    const operation = Promise.resolve().then(() => this.handleCommand(command, requestId));
    this.pending.add(operation);
    try { return await operation; }
    catch (error) { return error instanceof ApplicationError ? this.failure(requestId, error.code, error.message) : this.failure(requestId, 'RUNTIME_ERROR', '应用操作失败，请查询状态后重试。'); }
    finally { this.pending.delete(operation); }
  }

  private async handleCommand(input: Command, requestId: string): Promise<Result<CommandOutput>> {
    if (input.type === 'session.open-side') return this.openSide(input.sourceSessionId, requestId);
    const planning = () => {
      if (!this.planning) throw new ApplicationError('NOT_SUPPORTED', '当前入口未启用课程规划。');
      return this.planning;
    };
    if (input.type === 'course.create') {
      const result = planning().create(input.input);
      this.emit(requestId, undefined, { type: 'planning.updated', courseId: result.courseId, planning: result });
      return { ok: true, requestId, data: { kind: 'planning', planning: result } };
    }
    if (input.type === 'course.clarify') {
      const result = planning().clarify(input.courseId, input.expectedRevision, input.fields);
      this.emit(requestId, undefined, { type: 'planning.updated', courseId: input.courseId, planning: result });
      return { ok: true, requestId, data: { kind: 'planning', planning: result } };
    }
    if (input.type === 'route.generate' || input.type === 'route.edit' || input.type === 'route.confirm') {
      const coordinator = planning();
      const route = input.type === 'route.generate' ? await coordinator.generate(input.courseId, input.expectedRevision)
        : input.type === 'route.edit' ? coordinator.edit(input.courseId, input.expectedRevision, input.draft) : coordinator.confirm(input.courseId, input.expectedRevision);
      this.emit(requestId, undefined, { type: 'route.updated', courseId: input.courseId, route });
      this.emitProgress(requestId, input.courseId);
      return { ok: true, requestId, data: { kind: 'route', route } };
    }
    if (input.type === 'node.skip') {
      planning().skip(input.courseId, input.nodeId, input.expectedRevision);
      this.emit(requestId, undefined, { type: 'state.changed', states: this.courses.states(input.courseId) });
      this.emitProgress(requestId, input.courseId);
      return { ok: true, requestId, data: { kind: 'progress', progress: progressOf(input.courseId, this.courses.route(input.courseId), this.courses.states(input.courseId)) } };
    }
    if (input.type === 'session.next') {
      const progress = progressOf(input.courseId, this.courses.route(input.courseId), this.courses.states(input.courseId));
      if (progress.status === 'not_ready') return this.failure(requestId, 'ROUTE_NOT_FROZEN', '请先审查并确认路线。');
      if (!progress.currentNodeId) return this.failure(requestId, 'CONFLICT', '当前路线已完成，没有待进入节点。');
      return this.handleCommand({ type: 'session.open-teacher', courseId: input.courseId, nodeId: progress.currentNodeId, ...(input.selection?{selection:input.selection}:{}) }, requestId);
    }
    if (input.type === 'session.open-main' || input.type === 'session.open-teacher') {
      const course = this.courses.course(input.courseId);
      const route = this.courses.route(input.courseId) ?? (course?.workspace && input.type==='session.open-main' ? {courseId:course.id,version:0,status:'draft' as const,nodes:[]} : undefined);
      if (!course || !route) return this.failure(requestId, 'NOT_FOUND', '课程或路线不存在。');
      if (route.status !== 'frozen' && !(input.type==='session.open-main' && course.workspace)) return this.failure(requestId, 'ROUTE_NOT_FROZEN', '请先确认并冻结路线。');
      const node = input.type === 'session.open-teacher' ? route.nodes.find((item) => item.id === input.nodeId) : undefined;
      if (input.type === 'session.open-teacher' && !node) return this.failure(requestId, 'NOT_FOUND', '当前路线中不存在该节点。');
      if (node) {
        const states = this.courses.states(course.id);
        const before = route.nodes.slice(0, route.nodes.indexOf(node));
        if (before.some((item) => !passed(states.find((state) => state.nodeId === item.id)))) return this.failure(requestId, 'PREREQUISITE_NOT_MET', '前面的节点尚未验证通过；可继续学习或明确确认跳过。');
      }
      const basis=this.learnerBasis(course.id);
      const preparation=node?prepareTeacher(course,route,this.courses.states(course.id),this.learning?.reports(course.id)??[],node.id,basis,this.courses):undefined;
      const handoff=preparation?selectTeacherContext(preparation,input.type==='session.open-teacher'?input.selection:undefined):undefined;
      const session: SessionView = {
        id: randomUUID(), courseId: course.id, routeVersion: route.version, createdAt: new Date().toISOString(),
        role: input.type === 'session.open-main' ? 'main' : 'teacher', status: 'open',
        ...(node ? { nodeId: node.id } : {}),
      };
      const state = node ? this.courses.states(course.id).find((item) => item.nodeId === node.id) : undefined;
      const record: StoredSession = { view: session, ...(handoff?{learningHistory:handoff.learningHistory}:{}), ...(state ? { stateRevision: state.revision } : {}), spec: {
        role: session.role, course: { goal: course.goal, depth: course.depth, basis },
        ...(handoff?{previousLearning:handoff.previousLearning,...(handoff.conceptProjection?{conceptProjection:handoff.conceptProjection}:{})}:{}),
        fixture: course.fixture,
        ...(node ? { node: { title: node.title, goal: node.goal, criteria: [...node.criteria], ...(node.referenceQuotes?.length ? { referenceQuotes: [...node.referenceQuotes] } : {}) } } : {}),
        ...(state && this.learning ? { learningState: nodeStatusOf({ ...state, status: state.status === '未开始' ? '学习中' : state.status }), relatedEvidence: [] } : {}),
        ...(node?.dependencies?.length ? { prerequisites: route.nodes.filter((item) => node.dependencies!.includes(item.id)).map((item) => {
          const prerequisite = this.courses.states(course.id).find((entry) => entry.nodeId === item.id)!;
          return { title: item.title, ...nodeStatusOf(prerequisite) };
        }) } : {}),
        ...(session.role === 'main' && this.planning ? { routeOutline: route.nodes.map((item) => {
          const current = this.courses.states(course.id).find((entry) => entry.nodeId === item.id);
          return { title: item.title, ...nodeStatusOf(current) };
        }) } : {}),
      } };
      try {
        this.stored.set(session.id, record);
        const reference = await this.runtime.open(session.id, record.spec, this.runtimeOptions(session.id));
        if (reference) record.reference = reference;
        if(preparation){const current=prepareTeacher(this.courses.course(course.id)!,this.courses.route(course.id),this.courses.states(course.id),this.learning?.reports(course.id)??[],node!.id,this.learnerBasis(course.id),this.courses);if(current.fingerprint!==preparation.fingerprint)throw new ApplicationError('CONFLICT','创建期间教学依据变化，请重新确认。');}
        if (this.learning) this.learning.register(record);
        else this.persistence?.saveSession(record);
        this.activeRuntime.add(session.id);
      } catch (error) {
        await this.runtime.close(session.id).catch(() => {});
        this.stored.delete(session.id);
        return error instanceof ApplicationError ? this.failure(requestId, error.code, error.message) : this.failure(requestId, 'RUNTIME_ERROR', '创建会话失败，请重试。');
      }
      this.sessions.set(session.id, session);
      this.conversations.set(session.id, []);
      this.emit(requestId, session.id, { type: 'session.opened', session: structuredClone(session) });
      if (this.learning && node && state?.status === '未开始') this.emit(requestId, session.id, { type: 'state.changed', states: this.courses.states(course.id) });
      return { ok: true, requestId, data: { kind: 'session', session: structuredClone(session) } };
    }

    const session = this.sessions.get(input.sessionId);
    if(this.retired.has(input.sessionId)) return this.failure(requestId,'NOT_FOUND','会话已删除或正在清理。');
    if (!session) return this.failure(requestId, 'NOT_FOUND', '会话不存在。');
    if (this.cloning.has(session.id)) return this.failure(requestId, 'BUSY', '会话正在创建上下文快照，请稍后重试。');
    if (input.type === 'session.resume') {
      if (session.role !== 'side') return this.failure(requestId, 'FORBIDDEN', '恢复关闭会话仅适用于侧聊；正式教学请按原有规则处理。');
      if (session.status === 'running') return this.failure(requestId, 'BUSY', '会话正在运行。');
      const previous = session.status;
      session.status = 'running'; this.saveSession(session);
      try {
        await this.ensureRuntime(session);
        session.status = 'open'; this.saveSession(session);
        this.emit(requestId, session.id, { type: 'session.resumed', session: structuredClone(session) });
        return { ok: true, requestId, data: { kind: 'session', session: structuredClone(session) } };
      } catch {
        session.status = previous; this.saveSession(session);
        return this.failure(requestId, 'RUNTIME_ERROR', '恢复失败；原有记录保留，不会创建空会话代替历史。');
      }
    }
    if (session.status === 'closed') return this.failure(requestId, 'CLOSED', '会话已关闭。');
    if (session.status === 'running') return this.failure(requestId, 'BUSY', '该会话正在运行，请等待本轮结束。');

    if (input.type === 'session.close') {
      session.status = 'running';
      try { await this.runtime.close(session.id); }
      catch {
        session.status = 'open';
        return this.failure(requestId, 'RUNTIME_ERROR', '关闭会话失败。');
      }
      session.status = 'closed';
      this.activeRuntime.delete(session.id);
      this.saveSession(session);
      this.emit(requestId, session.id, { type: 'session.closed', session: structuredClone(session) });
      return { ok: true, requestId, data: { kind: 'session', session: structuredClone(session) } };
    }

    if ((input.type === 'session.finish' || input.type === 'report.review') && !this.learning) {
      return this.failure(requestId, 'NOT_SUPPORTED', '当前入口没有启用教学闭环。');
    }
    if (input.type === 'session.finish' && session.role !== 'teacher') return this.failure(requestId, 'FORBIDDEN', '只有 teacher 可以提交教学报告。');
    if (input.type === 'report.review' && session.role !== 'main') return this.failure(requestId, 'FORBIDDEN', '只有 main 可以审查报告。');
    const finalized = this.learning && session.role === 'teacher' ? this.learning.reportForTeacher(session.id) : undefined;
    if (finalized) {
      if (input.type === 'session.finish') return { ok: true, requestId, data: { kind: 'report', report: finalized } };
      return this.failure(requestId, 'REPORT_FINALIZED', '本次教学已提交报告；再次学习请创建新的 teacher 会话。');
    }

    const runId = randomUUID();
    session.lastUsedAt = new Date().toISOString();
    session.status = 'running';
    this.saveSession(session);
    this.activeRuns.set(session.id, { requestId, runId });
    const messageText = input.type === 'session.finish' ? FINISH_PROMPT
      : input.type === 'report.review' ? '请按每项标准和原始学生证据独立复核 assessment。真实失败和未检验报告同样可以接受；是否合并由程序比较复核结果与报告决定。' : input.text;
    this.emit(requestId, session.id, { type: 'run.started', runId });
    let partial='';
    let thinking='';
    const startedAt=Date.now();
    let thinkingEndedAt:number|undefined;
    let phaseActive=true;
    const searched:Array<{title:string;url:string;host:string}>=[];
    const opened:Array<{title:string;url:string;host:string}>=[];
    const appendUnique=(target:Array<{title:string;url:string;host:string}>,items?:Array<{title:string;url:string;host:string}>)=>{
      if(!items?.length)return;
      for(const item of items){if(!target.some((e)=>e.url===item.url))target.push(item);}
    };
    const buildTrace=()=>{
      const durationMs=Math.max(0,(thinkingEndedAt??Date.now())-startedAt);
      const t:import('./contracts.ts').MessageTrace={durationMs};
      if(thinking.trim())t.thinking=thinking.trim();
      if(searched.length)t.searched=searched;
      if(opened.length)t.opened=opened;
      return t;
    };
    try {
      await this.ensureRuntime(session);
      this.addMessage(session.id, { id: randomUUID(), runId, role: 'user', text: messageText, createdAt: new Date().toISOString() });
      let sendOptions: RuntimeSendOptions | undefined;
      if (input.type === 'session.finish') sendOptions = { mode: 'finish' };
      if (input.type === 'report.review') sendOptions = { mode: 'review', context: await this.learning!.reviewContext(session.id, input.reportId) };
      const modelText = await this.runtime.send(session.id, messageText, (event) => {
        if(this.retired.has(session.id)||this.stoppedRuns.has(runId)) return;
        if(event.type==='thinking'){
          thinking+=event.delta;phaseActive=true;
          if(!sendOptions)this.emit(requestId,session.id,{type:'thinking.delta',runId,delta:event.delta});
        }
        if(event.type==='text'){
          partial+=event.delta;
          if(phaseActive&&event.delta.trim()){thinkingEndedAt=Date.now();phaseActive=false;}
          if(!sendOptions)this.emit(requestId,session.id,{type:'message.delta',runId,delta:event.delta});
        }
        if (event.type === 'tool-start'){
          phaseActive=true;
          this.emit(requestId, session.id, { type: 'tool.started', runId, toolCallId: event.toolCallId, toolName: event.toolName, ...(event.query?{query:event.query}:{}), ...(event.url?{url:event.url}:{}) });
        }
        if (event.type === 'tool-end'){
          phaseActive=true;
          appendUnique(searched,event.searched);
          appendUnique(opened,event.opened);
          this.emit(requestId, session.id, { type: 'tool.completed', runId, toolCallId: event.toolCallId, toolName: event.toolName, isError: event.isError, ...(event.searched?.length?{searched:event.searched}:{}), ...(event.opened?.length?{opened:event.opened}:{}) });
        }
      }, { ...sendOptions, runId });
      if(this.stoppedRuns.has(runId)||this.retired.has(session.id))throw new Error('Stopped or deleted run');
      let text = modelText;
      if (sendOptions) {
        const report = input.type === 'session.finish' ? this.learning!.reportForTeacher(session.id)
          : input.type === 'report.review' ? this.learning!.reports(session.courseId).find((item) => item.id === input.reportId) : undefined;
        if (!report) throw new Error('Missing persisted operation result');
        text = operationReceipt(report, this.courses.states(session.courseId).find((item) => item.nodeId === report.nodeId));
        this.emit(requestId, session.id, { type: 'message.delta', runId, delta: text });
      }
      const trace=sendOptions?undefined:buildTrace();
      this.addMessage(session.id, { id: randomUUID(), runId, role: 'assistant', text, createdAt: new Date().toISOString(), ...(trace?{trace}:{}) });
      session.status = 'open';
      session.interrupted = false;
      this.saveSession(session);
      this.emit(requestId, session.id, { type: 'message.completed', runId, text, ...(trace?{trace}:{}) });
      this.emit(requestId, session.id, { type: 'run.completed', runId });
      return { ok: true, requestId, data: { kind: 'message', sessionId: session.id, runId, text } };
    } catch (error) {
      if(partial && !this.retired.has(session.id))this.addMessage(session.id,{id:randomUUID(),runId,role:'assistant',text:partial,createdAt:new Date().toISOString(),trace:buildTrace(),incomplete:true});
      session.status = 'open';
      this.saveSession(session);
      const report = input.type === 'session.finish' && !this.retired.has(session.id) ? this.learning?.reportForTeacher(session.id) : undefined;
      const detail = error instanceof ApplicationError ? error.message : '本轮运行失败，请查询报告和学习状态。';
      const message = report ? '报告已保存。' + detail : detail;
      this.emit(requestId, session.id, { type: 'run.failed', runId, code: 'RUNTIME_ERROR', message });
      return this.failure(requestId, error instanceof ApplicationError ? error.code : 'RUNTIME_ERROR', message);
    } finally { this.activeRuns.delete(session.id);this.stoppedRuns.delete(runId); }
  }

  query(input: unknown): Result<QueryOutput> {
    try { return this.handleQuery(input); }
    catch (error) {
      const requestId = Check(QuerySchema, input) ? input.requestId ?? randomUUID() : randomUUID();
      return error instanceof ApplicationError ? this.failure(requestId, error.code, error.message) : this.failure(requestId, 'RUNTIME_ERROR', '查询失败。');
    }
  }

  private async openSide(sourceId: string, requestId: string): Promise<Result<CommandOutput>> {
    if (!this.persistence?.saveSessionSnapshot) return this.failure(requestId, 'NOT_SUPPORTED', '当前入口不支持持久化侧聊，请使用默认教学入口。');
    const source = this.sessions.get(sourceId);
    const original = this.stored.get(sourceId);
    if (this.retired.has(sourceId)||!source || !original) return this.failure(requestId, 'NOT_FOUND', '来源会话不存在。');
    if (source.role === 'side') return this.failure(requestId, 'FORBIDDEN', '本阶段只从 main 或 teacher 创建侧聊，不继续嵌套派生。');
    if (source.status === 'running' || this.cloning.has(source.id)) return this.failure(requestId, 'BUSY', '来源会话运行或复制中，请稍后创建侧聊。');
    const previous = source.status;
    // Cloning is a read-only operation on the source: keep its persisted status
    // unchanged, especially a closed source if the process dies mid-clone.
    this.cloning.add(source.id);
    const session: SessionView = { id: randomUUID(), courseId: source.courseId, role: 'side', sourceSessionId: source.id,
      sourceRole: source.role, clonedAt: new Date().toISOString(), routeVersion: source.routeVersion,
      ...(source.nodeId ? { nodeId: source.nodeId } : {}), status: 'open' };
    const record: StoredSession = { view: session, spec: { ...structuredClone(original.spec), role: 'side', sourceRole: source.role } };
    const messages = structuredClone(this.conversations.get(sourceId) ?? []).map((message) => ({
      ...message, id: randomUUID(), inheritedFrom: { sessionId: sourceId, messageId: message.id },
    }));
    try {
      await this.ensureRuntime(source);
      const reference = await this.runtime.open(session.id, record.spec, { cloneFrom: sourceId, allowEmpty: false, readFile:this.extraBindings?.(session.id).readFile, listFiles:this.extraBindings?.(session.id).listFiles, documents:this.extraBindings?.(session.id).documents, web:this.extraBindings?.(session.id).web });
      if(this.retired.has(sourceId)){await this.runtime.close(session.id);throw new Error('Source was deleted while cloning');}
      if (!reference) throw new Error('Side runtime requires a persistent snapshot');
      record.reference = reference;
      this.persistence.saveSessionSnapshot(record, messages);
      this.stored.set(session.id, record); this.sessions.set(session.id, session);
      this.conversations.set(session.id, messages); this.activeRuntime.add(session.id);
      this.emit(requestId, session.id, { type: 'session.opened', session: structuredClone(session) });
      return { ok: true, requestId, data: { kind: 'session', session: structuredClone(session) } };
    } catch {
      await this.runtime.close(session.id).catch(() => {});
      return this.failure(requestId, 'RUNTIME_ERROR', '侧聊创建失败，未登记不完整会话；来源记录保留。');
    } finally {
      if (previous === 'closed') { await this.runtime.close(sourceId).catch(() => {}); this.activeRuntime.delete(sourceId); }
      this.cloning.delete(source.id);
    }
  }

  private handleQuery(input: unknown): Result<QueryOutput> {
    if (!Check(QuerySchema, input)) return this.failure(randomUUID(), 'INVALID_INPUT', '查询格式或参数不正确。');
    const requestId = input.requestId ?? randomUUID();
    if (this.disposed) return this.failure(requestId, 'DISPOSED', '应用已关闭。');
    if (input.type === 'course.list') return { ok: true, requestId, data: { kind: 'courses', courses: this.planning?.courses() ?? [] } };
    if (input.type === 'conversation.get') {
      const session = this.sessions.get(input.sessionId);
      if (!session||this.retired.has(session.id)) return this.failure(requestId, 'NOT_FOUND', '会话不存在或已删除。');
      return { ok: true, requestId, data: structuredClone({ kind: 'conversation', session, messages: this.conversations.get(session.id)! }) };
    }
    const course = this.courses.course(input.courseId);
    if (!course) return this.failure(requestId, 'NOT_FOUND', '课程不存在。');
    let data: QueryOutput;
    if(input.type==='teacher.prepare'){const course=this.courses.course(input.courseId);if(!course)throw new ApplicationError('NOT_FOUND','课程不存在。');const route=this.courses.route(course.id),states=this.courses.states(course.id),nodeId=input.nodeId??progressOf(course.id,route,states).currentNodeId;if(!nodeId)throw new ApplicationError('CONFLICT','没有待进入节点。');return {ok:true,requestId,data:{kind:'teacher-preparation',preparation:prepareTeacher(course,route,states,this.learning?.reports(course.id)??[],nodeId,this.learnerBasis(course.id),this.courses)}};}
    switch (input.type) {
      case 'course.get': data = { kind: 'course', course }; break;
      case 'route.get': {
        const route = this.courses.route(input.courseId);
        if (!route) return this.failure(requestId, 'NOT_FOUND', '路线不存在。');
        data = { kind: 'route', route }; break;
      }
      case 'state.list': data = { kind: 'states', states: this.courses.states(input.courseId) }; break;
      case 'session.list': data = { kind: 'sessions', sessions: [...this.sessions.values()].filter((item) => item.courseId === input.courseId&&!this.retired.has(item.id)) }; break;
      case 'report.list': data = { kind: 'reports', reports: this.learning?.reports(input.courseId) ?? [] }; break;
      case 'evidence.list': data = { kind: 'evidence', evidence: this.learning?.evidence(input.courseId) ?? [] }; break;
      case 'change.list': data = { kind: 'changes', changes: this.learning?.changes(input.courseId) ?? [] }; break;
      case 'planning.get': {
        if (!this.planning) return this.failure(requestId, 'NOT_SUPPORTED', '当前入口未启用课程规划。');
        data = { kind: 'planning', planning: this.planning.get(input.courseId) }; break;
      }
      case 'progress.get': data = { kind: 'progress', progress: progressOf(input.courseId, this.courses.route(input.courseId), this.courses.states(input.courseId)) }; break;
      case 'route.history': data = { kind: 'route-history', routes: this.planning?.history(input.courseId) ?? [] }; break;
    }
    return { ok: true, requestId, data: structuredClone(data) };
  }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.disposed = true;
    this.disposal = (async () => {
      await Promise.allSettled([...this.pending]);
      await Promise.allSettled([...this.sessions.values()].filter((session) => session.status !== 'closed')
        .map(async (session) => { await this.runtime.close(session.id); }));
      this.listeners.clear();
      this.learning?.close();
    })();
    return this.disposal;
  }
  async stop(id:string):Promise<void> {const active=this.activeRuns.get(id);if(active)this.stoppedRuns.add(active.runId);await this.runtime.stop?.(id); }
  updatePresentation(id:string,patch:Pick<SessionView,'customName'|'pinned'>):SessionView {
    const view=this.sessions.get(id);if(!view||this.retired.has(id))throw new ApplicationError('NOT_FOUND','会话不存在或已删除。');
    Object.assign(view,patch);this.saveSession(view);return structuredClone(view);
  }
  sourceRemoved(id:string,label:string):void {
    for(const view of this.sessions.values())if(view.sourceSessionId===id&&!this.retired.has(view.id)){
      Object.assign(view,{sourceDeleted:true,sourceDisplayName:label});this.saveSession(view);
    }
  }
  retire(ids:string[]):void { for(const id of ids){this.retired.add(id);this.runtime.retire?.(id);} }
  async forget(ids:string[]):Promise<void> {
    for(const id of ids){await this.runtime.close(id);this.sessions.delete(id);this.stored.delete(id);this.conversations.delete(id);this.activeRuntime.delete(id);}
  }
  async releaseRuntime(id:string):Promise<void> { await this.runtime.close(id);this.activeRuntime.delete(id); }
  async compactSession(id:string,instructions?:string):Promise<import('./contracts.ts').SessionCompactResult> {
    if (!this.runtime.compact) throw new ApplicationError('NOT_SUPPORTED', '当前运行时不支持上下文压缩。');
    const session = this.sessions.get(id);
    if (!session || this.retired.has(id)) throw new ApplicationError('NOT_FOUND', '会话不存在或已删除。');
    if (session.status === 'closed') throw new ApplicationError('CLOSED', '会话已关闭，无法压缩上下文。');
    if (session.status === 'running') throw new ApplicationError('BUSY', '当前会话正在生成回复，请等待完成后再压缩。');
    await this.ensureRuntime(session);
    return this.runtime.compact(id, instructions);
  }
}
