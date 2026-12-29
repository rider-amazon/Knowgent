import { mkdirSync } from 'node:fs';
import { dirname,resolve } from 'node:path';
import {migrateSessionReferences,resolveSessionReference} from './session-paths.ts';
import Database from 'better-sqlite3';
import type { ConversationMessage } from '../application/contracts.ts';
import type { StoredSession } from '../application/learning-ports.ts';
import type { PlanningStore } from '../application/planning-ports.ts';
import type { PlanningView } from '../domain/planning.ts';
import { nodeStatusOf, normalizeNodeState, type CourseView, type NodeStateView, type RouteView } from '../domain/types.ts';
import type { EvidenceRecord, StateChange, TeachingReport } from '../domain/reports.ts';

export class SqliteLearningStore implements PlanningStore {
  private readonly db: Database.Database;
  private readonly dataRoot:string;
  readonly sessionPathMigration:{changed:number;backup:string|null};
  constructor(file: string, seed: { course: CourseView; route: RouteView; states: NodeStateView[] }) {
    this.dataRoot=resolve(dirname(file));
    mkdirSync(dirname(file), { recursive: true });
    this.db = new Database(file);
    const version = this.db.pragma('user_version', { simple: true }) as number;
    if (version > 3) { this.db.close(); throw new Error('Unsupported teaching database version'); }
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('busy_timeout = 3000');
    try { this.transaction(() => this.db.exec(`
      CREATE TABLE IF NOT EXISTS courses (id TEXT PRIMARY KEY, data TEXT NOT NULL CHECK(json_valid(data)));
      CREATE TABLE IF NOT EXISTS routes (course_id TEXT PRIMARY KEY REFERENCES courses(id), data TEXT NOT NULL CHECK(json_valid(data)));
      CREATE TABLE IF NOT EXISTS states (course_id TEXT NOT NULL REFERENCES courses(id), node_id TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)), PRIMARY KEY(course_id,node_id));
      CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id), data TEXT NOT NULL CHECK(json_valid(data)));
      CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), data TEXT NOT NULL CHECK(json_valid(data)));
      CREATE TABLE IF NOT EXISTS reports (id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id), teacher_id TEXT UNIQUE NOT NULL REFERENCES sessions(id), data TEXT NOT NULL CHECK(json_valid(data)));
      CREATE TABLE IF NOT EXISTS evidence (id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id), report_id TEXT NOT NULL REFERENCES reports(id), data TEXT NOT NULL CHECK(json_valid(data)));
      CREATE TABLE IF NOT EXISTS changes (id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id), data TEXT NOT NULL CHECK(json_valid(data)));
      CREATE TABLE IF NOT EXISTS planning (course_id TEXT PRIMARY KEY REFERENCES courses(id), data TEXT NOT NULL CHECK(json_valid(data)));
      CREATE TABLE IF NOT EXISTS route_history (course_id TEXT NOT NULL REFERENCES courses(id), revision INTEGER NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)), PRIMARY KEY(course_id,revision));
      CREATE TABLE IF NOT EXISTS backend_objects (kind TEXT NOT NULL, id TEXT NOT NULL, course_id TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)), PRIMARY KEY(kind,id));
      PRAGMA user_version = 3;
    `)); } catch(error) {this.db.close();throw error;}
    try{this.sessionPathMigration=migrateSessionReferences(this.db,this.dataRoot);}catch(error){this.db.close();throw error;}
    this.transaction(() => {
      if (this.course(seed.course.id)||this.object('deleted',seed.course.id)) return;
      this.db.prepare('INSERT INTO courses VALUES (?,?)').run(seed.course.id, JSON.stringify(seed.course));
      this.db.prepare('INSERT INTO routes VALUES (?,?)').run(seed.course.id, JSON.stringify(seed.route));
      for (const state of seed.states) this.setState(seed.course.id, state);
    });
    this.transaction(() => {
      for (const record of this.sessions()) {
        if (!this.isSessionBlocked(record.view.id, record.view.courseId)) this.saveSession(record);
      }
    });
  }
  private one<T>(sql: string, id: string): T | undefined {
    const row = this.db.prepare(sql).get(id) as { data: string } | undefined;
    return row ? JSON.parse(row.data) as T : undefined;
  }
  private many<T>(sql: string, id?: string): T[] {
    const rows = (id === undefined ? this.db.prepare(sql).all() : this.db.prepare(sql).all(id)) as Array<{ data: string }>;
    return rows.map((row) => JSON.parse(row.data) as T);
  }
  transaction<T>(fn: () => T): T { return this.db.transaction(fn).immediate(); }
  courses(): CourseView[] { return this.many('SELECT data FROM courses ORDER BY rowid'); }
  saveCourse(course: CourseView): void {
    this.db.prepare('INSERT INTO courses VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(course.id, JSON.stringify(course));
  }
  saveRoute(route: RouteView): void {
    this.db.prepare('INSERT INTO routes VALUES (?,?) ON CONFLICT(course_id) DO UPDATE SET data=excluded.data').run(route.courseId, JSON.stringify(route));
  }
  planning(id: string): PlanningView | undefined { return this.one('SELECT data FROM planning WHERE course_id=?', id); }
  savePlanning(plan: PlanningView): void {
    this.db.prepare('INSERT INTO planning VALUES (?,?) ON CONFLICT(course_id) DO UPDATE SET data=excluded.data').run(plan.courseId, JSON.stringify(plan));
  }
  archiveRoute(route: RouteView): void {
    this.db.prepare('INSERT INTO route_history VALUES (?,?,?)').run(route.courseId, route.revision ?? 1, JSON.stringify(route));
  }
  routeHistory(id: string): RouteView[] {
    const result=this.many<RouteView>('SELECT data FROM route_history WHERE course_id=? ORDER BY revision', id);
    for(const r of this.objects<RouteView>('route-version').filter(r=>r.courseId===id))if(!result.some(x=>x.version===r.version&&x.status===r.status))result.push(r);
    return result.sort((a,b)=>a.version-b.version||(a.revision??0)-(b.revision??0));
  }
  course(id: string): CourseView | undefined { return this.one('SELECT data FROM courses WHERE id=?', id); }
  route(id: string): RouteView | undefined { return this.one('SELECT data FROM routes WHERE course_id=?', id); }
  routeAtVersion(id:string,version:number):RouteView|undefined {const current=this.route(id);if(current?.version===version)return current;return this.object('route-version',`${id}:${version}`)??this.routeHistory(id).filter(r=>r.version===version).at(-1);}
  states(id: string): NodeStateView[] {
    return this.many<unknown>('SELECT data FROM states WHERE course_id=? ORDER BY rowid', id).map(normalizeNodeState);
  }
  setState(courseId: string, state: NodeStateView): void {
    if(this.object('deleting',courseId))throw new Error('Teaching is being deleted');
    this.db.prepare('INSERT INTO states VALUES (?,?,?) ON CONFLICT(course_id,node_id) DO UPDATE SET data=excluded.data').run(courseId, state.nodeId, JSON.stringify(state));
  }
  sessions(): StoredSession[] {
    return this.many<StoredSession>('SELECT data FROM sessions ORDER BY rowid').map(record => {
      const { spec } = record;
      if (spec.learningState) spec.learningState = nodeStatusOf(spec.learningState);
      if (spec.prerequisites) spec.prerequisites = spec.prerequisites.map(node => ({ title: node.title, ...nodeStatusOf(node) }));
      if (spec.routeOutline) spec.routeOutline = spec.routeOutline.map(node => ({ title: node.title, ...nodeStatusOf(node) }));
      for (const item of spec.previousLearning ?? []) {
        if (item.currentState) item.currentState = normalizeNodeState(item.currentState);
      }
      return record;
    });
  }
  saveSession(record: StoredSession): void {
    if(this.isSessionBlocked(record.view.id,record.view.courseId))throw new Error('Session is being deleted');
    if(record.reference)record.reference=resolveSessionReference(this.dataRoot,record.reference).reference;
    this.transaction(() => {
      const existing = this.one<StoredSession>('SELECT data FROM sessions WHERE id=?', record.view.id);
      const source = record.view.sourceSessionId ? this.one<StoredSession>('SELECT data FROM sessions WHERE id=?', record.view.sourceSessionId) : undefined;
      const nodeTitle = existing?.view.nodeTitle ?? record.spec.node?.title ?? source?.view.nodeTitle;
      const base = existing?.view.displayName ?? record.view.displayName ?? (record.view.role === 'side'
        ? `侧聊 · ${nodeTitle ?? '主教学'}` : record.view.role === 'main' ? '主教学' : nodeTitle ?? '节点教学');
      const counterId = JSON.stringify([record.view.courseId, record.view.role, base]);
      const count = this.object<number>('session-number', counterId) ?? 0;
      const number = existing?.view.displayNumber ?? record.view.displayNumber ?? count + 1;
      if (number > count) this.put('session-number', counterId, record.view.courseId, number);
      Object.assign(record.view, { displayName: base, displayNumber: number, ...(nodeTitle ? { nodeTitle } : {}) });
      this.db.prepare('INSERT INTO sessions VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(record.view.id, record.view.courseId, JSON.stringify(record));
    });
  }
  saveSessionSnapshot(record: StoredSession, messages: ConversationMessage[]): void {
    this.transaction(() => {
      this.saveSession(record);
      for (const message of messages) this.appendMessage(record.view.id, message);
    });
  }
  conversation(id: string): ConversationMessage[] { return this.many('SELECT data FROM messages WHERE session_id=? ORDER BY rowid', id); }
  appendMessage(id: string, message: ConversationMessage): void {
    if(this.isSessionBlocked(id))throw new Error('Session is being deleted');
    this.db.prepare('INSERT INTO messages VALUES (?,?,?)').run(message.id, id, JSON.stringify(message));
  }
  reports(id: string): TeachingReport[] { return this.many('SELECT data FROM reports WHERE course_id=? ORDER BY rowid', id); }
  report(id: string): TeachingReport | undefined { return this.one('SELECT data FROM reports WHERE id=?', id); }
  saveReport(report: TeachingReport): void {
    if(this.isSessionBlocked(report.teacherId,report.courseId))throw new Error('Session is being deleted');
    this.db.prepare('INSERT INTO reports VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(report.id, report.courseId, report.teacherId, JSON.stringify(report));
  }
  evidence(id: string): EvidenceRecord[] { return this.many('SELECT data FROM evidence WHERE course_id=? ORDER BY rowid', id); }
  addEvidence(item: EvidenceRecord): void { this.db.prepare('INSERT INTO evidence VALUES (?,?,?,?)').run(item.id, item.courseId, item.reportId, JSON.stringify(item)); }
  changes(id: string): StateChange[] {
    return this.many<StateChange>('SELECT data FROM changes WHERE course_id=? ORDER BY rowid', id).map(change => ({
      ...change,
      ...(change.before ? { before: normalizeNodeState(change.before) } : {}),
      ...(change.after ? { after: normalizeNodeState(change.after) } : {}),
    }));
  }
  addChange(item: StateChange): void { this.db.prepare('INSERT INTO changes VALUES (?,?,?)').run(item.id, item.courseId, JSON.stringify(item)); }
  close(): void { this.db.close(); }
  object<T>(kind: string, id: string): T | undefined {
    const row = this.db.prepare('SELECT data FROM backend_objects WHERE kind=? AND id=?').get(kind, id) as { data: string } | undefined;
    return row ? JSON.parse(row.data) as T : undefined;
  }
  isSessionBlocked(id:string,courseId?:string):boolean {
    const course=courseId??this.sessions().find(s=>s.view.id===id)?.view.courseId;
    return Boolean(this.object('deleting',id)||this.object('deleted',id)||(course&&(this.object('deleting',course)||this.object('deleted',course))));
  }
  objects<T>(kind: string): T[] {
    return (this.db.prepare('SELECT data FROM backend_objects WHERE kind=? ORDER BY rowid').all(kind) as { data: string }[]).map(r => JSON.parse(r.data) as T);
  }
  put(kind: string, id: string, courseId: string, value: unknown): void {
    this.db.prepare('INSERT INTO backend_objects VALUES (?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data,course_id=excluded.course_id').run(kind, id, courseId, JSON.stringify(value));
  }
  remove(kind: string, id: string): void { this.db.prepare('DELETE FROM backend_objects WHERE kind=? AND id=?').run(kind,id); }
  deleteConversation(id:string):void {
    const record=this.sessions().find(s=>s.view.id===id);if(!record)throw new Error('Missing session');
    this.transaction(()=>{
      const minimal:StoredSession={view:{id,courseId:record.view.courseId,role:record.view.role,status:'closed',routeVersion:record.view.routeVersion,
        displayName:record.view.displayName,displayNumber:record.view.displayNumber,customName:record.view.customName,nodeId:record.view.nodeId,nodeTitle:record.view.nodeTitle},spec:{role:record.view.role,course:{goal:'',depth:''}}};
      this.db.prepare('UPDATE sessions SET data=? WHERE id=?').run(JSON.stringify(minimal),id);
      this.cleanConversationObjects(id);
    });
  }
  private cleanConversationObjects(id:string):void {
    this.db.prepare('DELETE FROM messages WHERE session_id=?').run(id);
    this.db.prepare("DELETE FROM backend_objects WHERE (kind IN ('grant','task','card','exercise') AND json_extract(data,'$.sessionId')=?) OR (kind='receipt' AND (json_extract(data,'$.result.data.sessionId')=? OR json_extract(data,'$.result.data.session.id')=? OR json_extract(data,'$.result.data.exercise.sessionId')=?))").run(id,id,id,id);
    this.db.prepare("DELETE FROM backend_objects WHERE kind='operation' AND json_extract(data,'$.sessionId')=?").run(id);
    this.remove('observer', id);
  }
  deleteSide(id: string): void {
    const session = this.sessions().find(s => s.view.id === id);
    if (!session || session.view.role !== 'side') throw new Error('Only side sessions may be deleted individually');
    this.transaction(() => {
      this.db.prepare('DELETE FROM messages WHERE session_id=?').run(id);
      this.db.prepare('DELETE FROM sessions WHERE id=?').run(id);
      this.db.prepare("DELETE FROM backend_objects WHERE id=? OR (kind IN ('grant','task') AND json_extract(data,'$.sessionId')=?)").run(id,id);
      this.db.prepare("DELETE FROM backend_objects WHERE (kind='card' AND json_extract(data,'$.sessionId')=?) OR (kind='receipt' AND (json_extract(data,'$.result.data.sessionId')=? OR json_extract(data,'$.result.data.session.id')=?))").run(id,id,id);
    });
  }
  deleteCourse(id: string): void {
    this.transaction(() => {
      this.db.prepare('DELETE FROM messages WHERE session_id IN (SELECT id FROM sessions WHERE course_id=?)').run(id);
      for (const table of ['evidence','reports','changes','states','sessions','route_history','routes','planning','backend_objects']) this.db.prepare(`DELETE FROM ${table} WHERE course_id=?`).run(id);
      this.db.prepare('DELETE FROM courses WHERE id=?').run(id);
    });
  }
}
