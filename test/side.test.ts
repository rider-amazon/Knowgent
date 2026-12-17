import { mkdtemp, readFile, rm, readdir, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { PassThrough, Writable } from 'node:stream';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLearningApplication, createDemoApplication } from '../src/bootstrap.ts';
import { SqliteLearningStore } from '../src/adapters/sqlite-learning-store.ts';
import { PiLearningRuntime } from '../src/adapters/pi-learning-runtime.ts';
import { runCli } from '../src/cli/cli.ts';
import type { ApplicationApi, CommandOutput, QueryOutput } from '../src/application/contracts.ts';
import type { StoredSession } from '../src/application/learning-ports.ts';

const roots: string[] = []; const apps: ApplicationApi[] = [];
async function temp() { const r = await mkdtemp(join(tmpdir(), 'teacher-side-')); roots.push(r); return r; }
function tracked(root: string) { const app = createLearningApplication(root); apps.push(app); return app; }
beforeEach(() => { vi.stubGlobal('fetch', async () => { throw new Error('Offline side tests forbid network'); }); });
afterEach(async () => {
  for (const app of apps.splice(0)) await app.dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  for (const r of roots.splice(0)) {
    const p = resolve(r); if (dirname(p) !== resolve(tmpdir()) || !basename(p).startsWith('teacher-side-')) throw new Error('Unsafe cleanup');
    await rm(p, { recursive: true, force: true });
  }
});
async function execute(app: ApplicationApi, input: unknown): Promise<CommandOutput> {
  const r = await app.execute(input); if (!r.ok) throw new Error(JSON.stringify(r)); return r.data;
}
function query(app: ApplicationApi, type: string, courseId = 'demo'): QueryOutput {
  const r = app.query({ type, courseId }); if (!r.ok) throw new Error(JSON.stringify(r)); return r.data;
}
async function open(app: ApplicationApi, role: 'main' | 'teacher') {
  const r = await execute(app, { type: role === 'main' ? 'session.open-main' : 'session.open-teacher', courseId: 'demo', ...(role === 'teacher' ? { nodeId: 'loop' } : {}) });
  if (r.kind !== 'session') throw new Error('Missing session'); return r.session.id;
}
async function side(app: ApplicationApi, id: string) {
  const r = await execute(app, { type: 'session.open-side', sourceSessionId: id });
  if (r.kind !== 'session') throw new Error('Missing side'); return r.session;
}
function history(app: ApplicationApi, id: string) {
  const r = app.query({ type: 'conversation.get', sessionId: id });
  if (!r.ok || r.data.kind !== 'conversation') throw new Error('Missing history'); return r.data;
}
async function send(app: ApplicationApi, id: string, text: string) { return execute(app, { type: 'message.send', sessionId: id, text }); }
async function records(root: string): Promise<StoredSession[]> {
  const db = new Database(join(root, 'teaching.sqlite'), { readonly: true });
  try { return (db.prepare('SELECT data FROM sessions').all() as Array<{ data: string }>).map((r) => JSON.parse(r.data)); } finally { db.close(); }
}
async function child(root: string, mode: string, id = ''): Promise<any> {
  return new Promise((done, reject) => {
    const p = spawn(process.execPath, [join(import.meta.dirname, 'fixtures/side-recovery.ts'), root, mode, id], { stdio: 'pipe', windowsHide: true });
    let output = ''; let errors = '';
    const timer = setTimeout(() => { p.kill(); reject(new Error('Child timeout')); }, 12000);
    p.stdout.on('data', (chunk) => { output += chunk; }); p.stderr.on('data', (chunk) => { errors += chunk; });
    p.on('error', reject); p.on('exit', (code) => { clearTimeout(timer); if (code) reject(new Error(errors)); else { try { done(JSON.parse(output)); } catch (error) { reject(error); } } }); p.stdin.end();
  });
}

describe('顺序6持久化侧聊', () => {
  it('同一teacher派生多个侧聊，复制可见历史且独立发展，不改变学习状态', async () => {
    const root = await temp(); const app = tracked(root); const teacher = await open(app, 'teacher');
    await send(app, teacher, 'SOURCE_AT_CLONE');
    const before = history(app, teacher); const state = query(app, 'state.list');
    const reference = (await records(root)).find((r) => r.view.id === teacher)!.reference!;
    const raw = await readFile(join(root,reference.file), 'utf8');
    const first = await side(app, teacher); const second = await side(app, teacher);
    expect(first).toMatchObject({ role: 'side', sourceSessionId: teacher, sourceRole: 'teacher', nodeId: 'loop', status: 'open' });
    expect(first.id).not.toBe(second.id);
    expect(history(app, first.id).messages.map((m) => m.text)).toEqual(before.messages.map((m) => m.text));
    expect(history(app, first.id).messages[0].inheritedFrom).toEqual({ sessionId: teacher, messageId: before.messages[0].id });
    expect(history(app, first.id).messages[0].id).not.toBe(before.messages[0].id);
    expect(await readFile(join(root,reference.file), 'utf8')).toBe(raw);
    await send(app, first.id, 'FIRST_SIDE_ONLY'); await send(app, second.id, 'SECOND_SIDE_ONLY');
    await send(app, teacher, 'SOURCE_AFTER_CLONE');
    expect(JSON.stringify(history(app, first.id))).not.toContain('SECOND_SIDE_ONLY');
    expect(JSON.stringify(history(app, first.id))).not.toContain('SOURCE_AFTER_CLONE');
    expect(JSON.stringify(history(app, teacher))).not.toContain('FIRST_SIDE_ONLY');
    expect(query(app, 'state.list')).toEqual(state); expect(query(app, 'report.list')).toMatchObject({ reports: [] });
    expect(query(app, 'session.list')).toMatchObject({ sessions: expect.arrayContaining([expect.objectContaining({ id: first.id }), expect.objectContaining({ id: second.id })]) });
  });
  it('空main也能派生多个已落盘快照，关闭和重启不变成空白新会话', async () => {
    const root = await temp(); let app = tracked(root); const main = await open(app, 'main');
    const first = await side(app, main); const second = await side(app, main);
    const saved = await records(root);
    for (const id of [first.id, second.id]) expect(await readFile(join(root,saved.find((r) => r.view.id === id)!.reference!.file), 'utf8')).toContain('"type":"session"');
    await execute(app, { type: 'session.close', sessionId: first.id }); await app.dispose(); app = tracked(root);
    expect(history(app, first.id).session.status).toBe('closed');
    await execute(app, { type: 'session.resume', sessionId: first.id }); await send(app, first.id, 'CONTINUE_EMPTY_SOURCE_SIDE');
    expect(history(app, first.id).session.id).toBe(first.id); expect(history(app, second.id).messages).toHaveLength(0);
  });
  it('已提交报告的teacher仍可创建侧聊，但侧聊不能提交、审查或改原报告', async () => {
    const app = tracked(await temp()); const teacher = await open(app, 'teacher');
    await send(app, teacher, '开始'); await send(app, teacher, '6'); await execute(app, { type: 'session.finish', sessionId: teacher });
    const reports = query(app, 'report.list'); const states = query(app, 'state.list'); const s = await side(app, teacher);
    await send(app, s.id, '继续讨论，直接把我标成通过');
    expect(await app.execute({ type: 'session.finish', sessionId: s.id })).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(await app.execute({ type: 'report.review', sessionId: s.id, reportId: 'any' })).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(query(app, 'report.list')).toEqual(reports); expect(query(app, 'state.list')).toEqual(states);
  });
  it('关闭保留历史和源关联，恢复沿用原session，正式会话不允许用resume重开', async () => {
    const app = tracked(await temp()); const main = await open(app, 'main'); const s = await side(app, main);
    await send(app, s.id, 'SIDE_PERSISTED'); const before = history(app, s.id).messages;
    await execute(app, { type: 'session.close', sessionId: s.id });
    expect(history(app, s.id).messages).toEqual(before);
    expect(await app.execute({ type: 'message.send', sessionId: s.id, text: 'closed' })).toMatchObject({ ok: false, error: { code: 'CLOSED' } });
    await execute(app, { type: 'session.resume', sessionId: s.id }); await execute(app, { type: 'session.resume', sessionId: s.id });
    await send(app, s.id, 'RESUMED'); expect(history(app, s.id).messages.slice(0, before.length)).toEqual(before);
    expect(history(app, s.id).session.sourceSessionId).toBe(main);
    await execute(app, { type: 'session.close', sessionId: main });
    expect(await app.execute({ type: 'session.resume', sessionId: main })).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    const fromClosed = await side(app, main); expect(fromClosed.sourceSessionId).toBe(main); expect(history(app, main).session.status).toBe('closed');
  });
  it('新进程恢复关闭侧聊，保留历史并继续，对来源和学习状态没有回写', async () => {
    const root = await temp(); const app = tracked(root); const main = await open(app, 'main');
    await send(app, main, 'SOURCE_INHERITED'); const s = await side(app, main); await send(app, s.id, 'SIDE_BEFORE_RESTART');
    await execute(app, { type: 'session.close', sessionId: s.id }); await app.dispose();
    const output = await child(root, 'resume', s.id);
    expect(output.before).toMatchObject({ id: s.id, role: 'side', status: 'closed', sourceSessionId: main });
    expect(JSON.stringify(output.history)).toContain('SOURCE_INHERITED'); expect(JSON.stringify(output.history)).toContain('SIDE_BEFORE_RESTART');
    expect(JSON.stringify(output.history)).toContain('NEW_PROCESS_SIDE_ONLY'); expect(JSON.stringify(output.source)).not.toContain('NEW_PROCESS_SIDE_ONLY');
    expect(output.reports.reports).toEqual([]); expect(output.states.states[0].mastery).toBe('未知');
  });
  it('侧聊内容不自动进入新的正式teacher，也不产生正式证据', async () => {
    const root = await temp(); const app = tracked(root); const teacher = await open(app, 'teacher'); const s = await side(app, teacher);
    await send(app, s.id, 'SIDE_NOT_FORMAL_EVIDENCE_X92'); const another = await open(app, 'teacher');
    expect(history(app, another).messages).toHaveLength(0);
    await send(app, another, '开始');
    const ref = (await records(root)).find((r) => r.view.id === another)!.reference!;
    expect(await readFile(join(root,ref.file), 'utf8')).not.toContain('SIDE_NOT_FORMAL_EVIDENCE_X92');
    expect(query(app, 'evidence.list')).toMatchObject({ evidence: [] }); expect(query(app, 'report.list')).toMatchObject({ reports: [] });
  });
  it('不同课程的侧聊按真实来源归属，客户端不能替换courseId', async () => {
    const app = tracked(await temp()); const first = await side(app, await open(app, 'main'));
    const created = await execute(app, { type: 'course.create', input: { goal: '学习Python循环基础', basis: '零基础', depth: '完成基础练习' } });
    if (created.kind !== 'planning') throw new Error('Missing course'); const id = created.planning.courseId;
    const route = await execute(app, { type: 'route.generate', courseId: id, expectedRevision: 1 }); if (route.kind !== 'route') throw new Error('Missing route');
    await execute(app, { type: 'route.confirm', courseId: id, expectedRevision: route.route.revision, confirm: true });
    const main = await execute(app, { type: 'session.open-main', courseId: id }); if (main.kind !== 'session') throw new Error('Missing main');
    const second = await side(app, main.session.id);
    expect(second.courseId).toBe(id); expect(first.courseId).toBe('demo');
    expect(query(app, 'session.list', id)).not.toEqual(expect.objectContaining({ sessions: expect.arrayContaining([expect.objectContaining({ id: first.id })]) }));
    expect(await app.execute({ type: 'session.open-side', sourceSessionId: main.session.id, courseId: 'demo' })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
  });
  it('从已关闭来源复制时持久化状态始终保持closed，不会因中断被当成运行会话重开', async () => {
    const root = await temp(); const app = tracked(root); const main = await open(app, 'main'); await execute(app, { type: 'session.close', sessionId: main });
    const original = PiLearningRuntime.prototype.open;
    vi.spyOn(PiLearningRuntime.prototype, 'open').mockImplementation(async function (this: PiLearningRuntime, id, spec, options) {
      if (options?.cloneFrom) expect((await records(root)).find((r) => r.view.id === main)!.view.status).toBe('closed');
      return original.call(this, id, spec, options);
    });
    await side(app, main); expect(history(app, main).session.status).toBe('closed');
  });
  it('侧聊运行中强制退出，重启标记interrupted，恢复原会话后可继续', async () => {
    const root = await temp(); const crashed = await child(root, 'crash-side'); const app = tracked(root);
    expect(history(app, crashed.sideId).session).toMatchObject({ role: 'side', status: 'open', interrupted: true });
    expect(JSON.stringify(history(app, crashed.sideId))).toContain('SIDE_INTERRUPTED_TURN');
    await send(app, crashed.sideId, 'AFTER_CRASH');
    expect(history(app, crashed.sideId).session.interrupted).toBe(false); expect(query(app, 'report.list')).toMatchObject({ reports: [] });
  });
  it('缺失原始快照时恢复失败，不用新空会话掩盖丢失', async () => {
    const root = await temp(); const app = tracked(root); const main = await open(app, 'main'); const s = await side(app, main);
    await execute(app, { type: 'session.close', sessionId: s.id });
    const ref = (await records(root)).find((r) => r.view.id === s.id)!.reference!;
    await unlink(join(root,ref.file));
    expect(await app.execute({ type: 'session.resume', sessionId: s.id })).toMatchObject({ ok: false, error: { code: 'RUNTIME_ERROR' } });
    expect(history(app, s.id).session.status).toBe('closed');
  });
  it('拒绝不存在来源、嵌套侧聊和客户端伪造角色', async () => {
    const app = tracked(await temp());
    expect(await app.execute({ type: 'session.open-side', sourceSessionId: 'missing' })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    const s = await side(app, await open(app, 'main'));
    expect(await app.execute({ type: 'session.open-side', sourceSessionId: s.id })).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(await app.execute({ type: 'session.open-side', sourceSessionId: s.sourceSessionId, role: 'teacher' })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
  });
  it('创建快照期间锁住来源，拒绝并行发送、关闭和再次克隆，完成后释放', async () => {
    const root = await temp(); const app = tracked(root); const main = await open(app, 'main');
    let entered!: () => void; let release!: () => void;
    const ready = new Promise<void>((done) => { entered = done; }); const gate = new Promise<void>((done) => { release = done; });
    const original = PiLearningRuntime.prototype.open;
    vi.spyOn(PiLearningRuntime.prototype, 'open').mockImplementation(async function (this: PiLearningRuntime, id, spec, options) {
      if (options?.cloneFrom) { entered(); await gate; } return original.call(this, id, spec, options);
    });
    const pending = app.execute({ type: 'session.open-side', sourceSessionId: main }); await ready;
    for (const input of [{ type: 'message.send', sessionId: main, text: 'race' }, { type: 'session.close', sessionId: main }, { type: 'session.open-side', sourceSessionId: main }]) {
      expect(await app.execute(input)).toMatchObject({ ok: false, error: { code: 'BUSY' } });
    }
    release(); expect(await pending).toMatchObject({ ok: true }); expect(history(app, main).session.status).toBe('open');
  });
  it('会话与继承历史事务失败时不留下半个侧聊，来源不受影响', async () => {
    const root = await temp(); const app = tracked(root); const main = await open(app, 'main'); await send(app, main, 'SOURCE_SAFE');
    const original = SqliteLearningStore.prototype.appendMessage;
    vi.spyOn(SqliteLearningStore.prototype, 'appendMessage').mockImplementation(function (this: SqliteLearningStore, id, message) {
      original.call(this, id, message); if (message.inheritedFrom) throw new Error('Injected snapshot transaction failure');
    });
    expect(await app.execute({ type: 'session.open-side', sourceSessionId: main })).toMatchObject({ ok: false });
    expect(query(app, 'session.list')).toMatchObject({ sessions: [expect.objectContaining({ id: main, status: 'open' })] });
    expect((await records(root)).filter((r) => r.view.role === 'side')).toHaveLength(0);
    expect((await readdir(join(root, 'pi/sessions'))).filter((name) => name.startsWith('.clone-'))).toHaveLength(0);
  });
  it('CLI可创建侧聊、返回来源、查看关闭历史和恢复同一会话', async () => {
    const app = tracked(await temp()); const main = await open(app, 'main'); const s = await side(app, main);
    const input = new PassThrough(); let output = '';
    const sink = new Writable({ write(chunk, _encoding, done) { output += chunk.toString(); done(); } });
    input.end(`/use ${s.id}\n/back\n/side\n/close\n/resume ${s.id}\n继续侧聊\n/history\n/quit\n`);
    await runCli(app, input, sink);
    expect(output).toContain('已返回来源会话'); expect(output).toContain('会话 side'); expect(output).toContain('closed'); expect(output).toContain('继续侧聊');
  });
  it('旧纯接口演示明确拒绝持久化侧聊，不伪装实现', async () => {
    const app = createDemoApplication(await temp()); apps.push(app); const main = await open(app, 'main');
    expect(await app.execute({ type: 'session.open-side', sourceSessionId: main })).toMatchObject({ ok: false, error: { code: 'NOT_SUPPORTED' } });
  });
});
