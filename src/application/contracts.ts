import { Type, type Static } from 'typebox';
import type { CourseView, NodeDefinition, NodeStateView, NodeStatusView, RouteView } from '../domain/types.ts';
import type { EvidenceRecord, StateChange, TeachingReport } from '../domain/reports.ts';
import type { OriginalMessage, RuntimeOpenOptions, RuntimeReference, RuntimeSendOptions } from './learning-ports.ts';
import { DraftSchema, LearningRequestSchema } from '../domain/planning.ts';
import type { PlanningView, ProgressView } from '../domain/planning.ts';

const text = Type.String({ minLength: 1, maxLength: 20000, pattern: '\\S' });
const id = Type.String({ minLength: 1, maxLength: 200, pattern: '\\S' });
const teacherSelection=Type.Object({fingerprint:Type.String({minLength:1,maxLength:200}),reports:Type.Record(Type.String(),Type.Union([Type.String({minLength:1,maxLength:200}),Type.Null()]))},{additionalProperties:false});
const request = { requestId: Type.Optional(id) };
const options = { additionalProperties: false };

export const CommandSchema = Type.Union([
  Type.Object({ ...request, type: Type.Literal('session.open-main'), courseId: id }, options),
  Type.Object({ ...request, type: Type.Literal('session.open-teacher'), courseId: id, nodeId: id, selection:Type.Optional(teacherSelection) }, options),
  Type.Object({ ...request, type: Type.Literal('session.open-side'), sourceSessionId: id }, options),
  Type.Object({ ...request, type: Type.Literal('session.resume'), sessionId: id }, options),
  Type.Object({ ...request, type: Type.Literal('message.send'), sessionId: id, text }, options),
  Type.Object({ ...request, type: Type.Literal('session.close'), sessionId: id }, options),
  Type.Object({ ...request, type: Type.Literal('session.finish'), sessionId: id }, options),
  Type.Object({ ...request, type: Type.Literal('report.review'), sessionId: id, reportId: id }, options),
  Type.Object({ ...request, type: Type.Literal('course.create'), input: LearningRequestSchema }, options),
  Type.Object({ ...request, type: Type.Literal('course.clarify'), courseId: id, expectedRevision: Type.Integer({ minimum: 1 }), fields: Type.Partial(LearningRequestSchema) }, options),
  Type.Object({ ...request, type: Type.Literal('route.generate'), courseId: id, expectedRevision: Type.Integer({ minimum: 1 }) }, options),
  Type.Object({ ...request, type: Type.Literal('route.edit'), courseId: id, expectedRevision: Type.Integer({ minimum: 1 }), draft: DraftSchema }, options),
  Type.Object({ ...request, type: Type.Literal('route.confirm'), courseId: id, expectedRevision: Type.Integer({ minimum: 1 }), confirm: Type.Literal(true) }, options),
  Type.Object({ ...request, type: Type.Literal('session.next'), courseId: id, selection:Type.Optional(teacherSelection) }, options),
  Type.Object({ ...request, type: Type.Literal('node.skip'), courseId: id, nodeId: id, expectedRevision: Type.Integer({ minimum: 0 }), confirm: Type.Literal(true) }, options),
]);
export type Command = Static<typeof CommandSchema>;

export const QuerySchema = Type.Union([
  Type.Object({...request,type:Type.Literal('teacher.prepare'),courseId:id,nodeId:Type.Optional(id)},options),
  Type.Object({ ...request, type: Type.Literal('course.list') }, options),
  Type.Object({ ...request, type: Type.Literal('course.get'), courseId: id }, options),
  Type.Object({ ...request, type: Type.Literal('route.get'), courseId: id }, options),
  Type.Object({ ...request, type: Type.Literal('state.list'), courseId: id }, options),
  Type.Object({ ...request, type: Type.Literal('session.list'), courseId: id }, options),
  Type.Object({ ...request, type: Type.Literal('conversation.get'), sessionId: id }, options),
  Type.Object({ ...request, type: Type.Literal('report.list'), courseId: id }, options),
  Type.Object({ ...request, type: Type.Literal('evidence.list'), courseId: id }, options),
  Type.Object({ ...request, type: Type.Literal('change.list'), courseId: id }, options),
  Type.Object({ ...request, type: Type.Literal('planning.get'), courseId: id }, options),
  Type.Object({ ...request, type: Type.Literal('progress.get'), courseId: id }, options),
  Type.Object({ ...request, type: Type.Literal('route.history'), courseId: id }, options),
]);
export type Query = Static<typeof QuerySchema>;

export interface SessionView {
  id: string;
  courseId: string;
  role: 'main' | 'teacher' | 'side';
  sourceSessionId?: string;
  sourceRole?: 'main' | 'teacher';
  clonedAt?: string;
  createdAt?: string;
  lastUsedAt?: string;
  displayName?: string;
  customName?: string;
  pinned?: boolean;
  sourceDeleted?: boolean;
  sourceDisplayName?: string;
  displayNumber?: number;
  nodeTitle?: string;
  nodeId?: string;
  routeVersion: number;
  status: 'open' | 'running' | 'closed';
  interrupted?: boolean;
}
export interface SessionContextUsage {
  contextWindow: number;
  totalUsed: number;
  instructionsAndTools: number;
  conversation: number;
  free: number;
  percent: number;
}
export interface SessionCompactResult {
  tokensBefore: number;
  tokensAfter: number;
  summary: string;
  contextUsage?: SessionContextUsage;
}
export interface WebSourceItem {
  title: string;
  url: string;
  host: string;
}
export interface MessageTrace {
  durationMs?: number;
  thinking?: string;
  searched?: WebSourceItem[];
  opened?: WebSourceItem[];
}
export interface ConversationMessage {
  id: string;
  runId: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt?: string;
  trace?: MessageTrace;
  inheritedFrom?: { sessionId: string; messageId: string };
  incomplete?: boolean;
}
export type ErrorCode = 'INVALID_INPUT' | 'NOT_FOUND' | 'ROUTE_NOT_FROZEN' | 'BUSY' | 'CLOSED' | 'RUNTIME_ERROR' | 'DISPOSED' | 'FORBIDDEN' | 'NOT_SUPPORTED' | 'REPORT_FINALIZED'
  | 'CONFLICT' | 'NEEDS_CLARIFICATION' | 'ROUTE_FROZEN' | 'INVALID_ROUTE' | 'PREREQUISITE_NOT_MET' | 'MODEL_NOT_CONFIGURED';
export type Result<T> = { ok: true; requestId: string; data: T }
  | { ok: false; requestId: string; error: { code: ErrorCode; message: string } };
export type CommandOutput = { kind: 'session'; session: SessionView }
  | { kind: 'message'; sessionId: string; runId: string; text: string }
  | { kind: 'report'; report: TeachingReport }
  | { kind: 'planning'; planning: PlanningView }
  | { kind: 'route'; route: RouteView }
  | { kind: 'progress'; progress: ProgressView };
export type QueryOutput = {kind:'teacher-preparation';preparation:import('./teacher-context.ts').TeacherPreparation} | { kind: 'course'; course: CourseView }
  | { kind: 'route'; route: RouteView }
  | { kind: 'states'; states: NodeStateView[] }
  | { kind: 'sessions'; sessions: SessionView[] }
  | { kind: 'conversation'; session: SessionView; messages: ConversationMessage[] }
  | { kind: 'reports'; reports: TeachingReport[] }
  | { kind: 'evidence'; evidence: EvidenceRecord[] }
  | { kind: 'changes'; changes: StateChange[] }
  | { kind: 'courses'; courses: CourseView[] }
  | { kind: 'planning'; planning: PlanningView }
  | { kind: 'progress'; progress: ProgressView }
  | { kind: 'route-history'; routes: RouteView[] };

export type EventPayload =
  | { type: 'session.opened' | 'session.closed' | 'session.resumed'; session: SessionView }
  | { type: 'run.started'; runId: string }
  | { type: 'thinking.delta'; runId: string; delta: string }
  | { type: 'message.delta'; runId: string; delta: string }
  | { type: 'message.completed'; runId: string; text: string; trace?: MessageTrace }
  | { type: 'tool.started'; runId: string; toolCallId: string; toolName: string; query?: string; url?: string }
  | { type: 'tool.completed'; runId: string; toolCallId: string; toolName: string; isError: boolean; searched?: WebSourceItem[]; opened?: WebSourceItem[] }
  | { type: 'run.completed'; runId: string }
  | { type: 'report.updated'; runId: string; report: TeachingReport }
  | { type: 'state.changed'; runId?: string; states: NodeStateView[] }
  | { type: 'planning.updated'; courseId: string; planning: PlanningView }
  | { type: 'route.updated'; courseId: string; route: RouteView }
  | { type: 'progress.changed'; courseId: string; progress: ProgressView }
  | { type: 'run.failed'; runId: string; code: 'RUNTIME_ERROR'; message: string };
export type AppEvent = EventPayload & {
  version: 1; eventId: string; sequence: number; timestamp: string;
  requestId: string; sessionId?: string;
};
export interface ApplicationApi {
  execute(input: unknown): Promise<Result<CommandOutput>>;
  query(input: unknown): Result<QueryOutput>;
  subscribe(listener: (event: AppEvent) => void, filter?: { sessionId?: string }): () => void;
  dispose(): Promise<void>;
}

export interface CourseReader {
  routeAtVersion?(courseId:string,version:number):RouteView|undefined;
  course(courseId: string): CourseView | undefined;
  route(courseId: string): RouteView | undefined;
  states(courseId: string): NodeStateView[];
}
export interface RuntimeSessionSpec {
  conceptProjection?: import('./teacher-context.ts').ConceptProjection;
  role: 'main' | 'teacher' | 'side';
  sourceRole?: 'main' | 'teacher';
  course: Pick<CourseView, 'goal' | 'depth'> & {basis?:string};
  previousLearning?:ReturnType<typeof import('./teacher-context.ts').selectTeacherContext>['previousLearning'];
  node?: Omit<NodeDefinition, 'id'>;
  learningState?: NodeStatusView;
  relatedEvidence?: Array<{ criterion: number; quote: string }>;
  fixture?: boolean;
  prerequisites?: Array<{ title: string } & NodeStatusView>;
  routeOutline?: Array<{ title: string } & NodeStatusView>;
}
export type RuntimeEvent =
  | { type: 'text'; delta: string }
  | { type: 'thinking'; delta: string }
  | { type: 'tool-start'; toolCallId: string; toolName: string; query?: string; url?: string }
  | { type: 'tool-end'; toolCallId: string; toolName: string; isError: boolean; searched?: WebSourceItem[]; opened?: WebSourceItem[] };
export interface SessionRuntime {
  retire?(sessionId: string):void;
  stop?(sessionId: string): Promise<void>;
  open(sessionId: string, spec: RuntimeSessionSpec, options?: RuntimeOpenOptions): Promise<RuntimeReference | void>;
  send(sessionId: string, text: string, emit: (event: RuntimeEvent) => void, options?: RuntimeSendOptions): Promise<string>;
  close(sessionId: string): Promise<void>;
  readOriginal?(sessionId: string, entryId: string): Promise<OriginalMessage | undefined>;
  contextUsage?(sessionId: string, modelWindowHint?: number): SessionContextUsage | undefined;
  compact?(sessionId: string, customInstructions?: string): Promise<SessionCompactResult>;
}
