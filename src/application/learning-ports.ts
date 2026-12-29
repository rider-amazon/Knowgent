import type { ConversationMessage, CourseReader, RuntimeSessionSpec, SessionView } from './contracts.ts';
import type { EvidenceRecord, ReportPayload, ReportReviewContext, StateChange, TeachingReport } from '../domain/reports.ts';
import type { NodeStateView, NodeStatusView, RouteView } from '../domain/types.ts';

// Persisted file is relative to the application data root; SDK-local references may be absolute.
export interface RuntimeReference { sessionId: string; file: string }
export interface StoredSession {
  view: SessionView;
  spec: RuntimeSessionSpec;
  learningHistory?:ReturnType<typeof import('./teacher-context.ts').selectTeacherContext>['learningHistory'];
  reference?: RuntimeReference;
  stateRevision?: number;
}
export interface ApplicationPersistence {
  isSessionBlocked?(id:string,courseId?:string):boolean;
  sessions(): StoredSession[];
  saveSession(session: StoredSession): void;
  conversation(sessionId: string): ConversationMessage[];
  appendMessage(sessionId: string, message: ConversationMessage): void;
  saveSessionSnapshot?(record: StoredSession, messages: ConversationMessage[]): void;
}
export interface LearningStore extends ApplicationPersistence, CourseReader {
  routeAtVersion?(courseId:string,version:number):RouteView|undefined;
  saveRoute?(route: RouteView): void;
  isSessionBlocked?(id:string,courseId?:string):boolean;
  transaction<T>(fn: () => T): T;
  setState(courseId: string, state: NodeStateView): void;
  reports(courseId: string): TeachingReport[];
  report(id: string): TeachingReport | undefined;
  saveReport(report: TeachingReport): void;
  evidence(courseId: string): EvidenceRecord[];
  addEvidence(evidence: EvidenceRecord): void;
  changes(courseId: string): StateChange[];
  addChange(change: StateChange): void;
  close(): void;
}
export interface DocumentTools {
  info(path: string): Promise<Record<string, unknown>>;
  search(path: string, query: string, maxHits?: number): Promise<Record<string, unknown>>;
  read(path: string, opts?: Record<string, unknown>): Promise<Record<string, unknown>>;
  view(path: string, opts?: { page?: number; slide?: number }): Promise<{ text: string; image?: { data: string; mimeType: string } }>;
}
export interface WebTools {
  search(query: string, count?: number, signal?: AbortSignal): Promise<unknown>;
  fetch(url: string, signal?: AbortSignal): Promise<unknown>;
}
export interface RuntimeBindings {
  consumeSteering?: () => string | undefined;
  readLearningProcess?(nodeId:string):unknown;
  suggestFinish?():unknown;
  suggestDetour?(input: unknown): unknown;
  presentExercise?(input: unknown, runId?: string): unknown;
  plan?(input: unknown): Promise<unknown>;
  propose?(input: unknown): Promise<unknown>;
  readFile?(path: string): Promise<{text:string;path:string;truncated?:true}>;
  listFiles?(subpath?: string): Promise<unknown>;
  documents?: DocumentTools;
  web?: WebTools;
  submitReport(payload: unknown): Promise<TeachingReport>;
  reviewReport(reportId: string, decision: 'approve' | 'reject', reason: string, acceptedProposedConceptIds?: string[]): Promise<TeachingReport>;
  readMainContext?(): { goal: string; depth: string; nodes: Array<{ title: string } & NodeStatusView> };
}
export interface RuntimeOpenOptions { reference?: RuntimeReference; bindings?: RuntimeBindings; allowEmpty?: boolean; cloneFrom?: string; readFile?: RuntimeBindings['readFile']; listFiles?: RuntimeBindings['listFiles']; documents?: DocumentTools; web?: WebTools }
export type RuntimeSendOptions = { runId?: string } & (
  { mode?: undefined } | { mode: 'finish' } | { mode: 'review'; context: ReportReviewContext }
);
export interface OriginalMessage { role: 'user' | 'assistant' | 'other'; text: string; turn?: number; teacherPrompt?: string }
export interface LearningCoordinator {
  register(session: StoredSession): void;
  bindings(sessionId: string): RuntimeBindings;
  reportForTeacher(sessionId: string): TeachingReport | undefined;
  reviewContext(mainSessionId: string, reportId: string): Promise<ReportReviewContext>;
  reports(courseId: string): TeachingReport[];
  evidence(courseId: string): EvidenceRecord[];
  changes(courseId: string): StateChange[];
  close(): void;
}
