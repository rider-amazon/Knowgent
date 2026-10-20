import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { createLearningApplication } from '../src/bootstrap.ts';
import { SqliteLearningStore } from '../src/adapters/sqlite-learning-store.ts';
import { ReportCoordinator } from '../src/application/report-coordinator.ts';
import type { ApplicationApi, AppEvent, QueryOutput } from '../src/application/contracts.ts';
import type { StoredSession } from '../src/application/learning-ports.ts';
import type { ReportPayload, TeachingReport } from '../src/domain/reports.ts';
import type { RouteView } from '../src/domain/types.ts';

const roots: string[] = [];
async function temp(): Promise<string> { const root = await mkdtemp(join(tmpdir(), 'teacher-step4-')); roots.push(root); return root; }
afterEach(async () => {
  for (const root of roots.splice(0)) {
    const target = resolve(root);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('teacher-step4-')) throw new Error('Unsafe cleanup target');
    await rm(target, { recursive: true, force: true });
  }
});
function query(app: ApplicationApi, type: string): QueryOutput {
  const result = app.query({ type, courseId: 'demo' });
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.data;
}
async function open(app: ApplicationApi, role: 'main' | 'teacher'): Promise<string> {
  const result = await app.execute({ type: role === 'main' ? 'session.open-main' : 'session.open-teacher', courseId: 'demo', ...(role === 'teacher' ? { nodeId: 'loop' } : {}) });
  if (!result.ok || result.data.kind !== 'session') throw new Error(JSON.stringify(result));
  return result.data.session.id;
}
async function send(app: ApplicationApi, id: string, text: string): Promise<void> {
  expect(await app.execute({ type: 'message.send', sessionId: id, text })).toMatchObject({ ok: true });
}
async function finish(app: ApplicationApi, id: string): Promise<TeachingReport> {
  expect(await app.execute({ type: 'session.finish', sessionId: id })).toMatchObject({ ok: true });
  const data = query(app, 'report.list');
  if (data.kind !== 'reports') throw new Error('Expected reports');
  const report = data.reports.find((item) => item.teacherId === id);
  if (!report) throw new Error('Expected saved report');
  return report;
}
async function subprocess(root: string, mode: string): Promise<Record<string, unknown>> {
  const file = fileURLToPath(new URL('./fixtures/recovery-process.ts', import.meta.url));
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, [file, root, mode], { stdio: 'pipe' });
    let out = ''; let err = '';
    const timeout = setTimeout(() => { child.kill(); reject(new Error('Recovery child timed out')); }, 20000);
    child.stdout.on('data', (chunk) => { out += chunk.toString(); });
    child.stderr.on('data', (chunk) => { err += chunk.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timeout);
      if (code !== 0) reject(new Error(`${code}: ${err}\n${out}`));
      else { try { resolveResult(JSON.parse(out.trim())); } catch (error) { reject(error); } }
    });
    child.stdin.end();
  });
}
describe('单节点持久化闭环', () => {
  it('报告保存与合并分开，main 审查后原子写入状态和证据', async () => {
    const root = await temp(); const app = createLearningApplication(root);
    try {
      const events: AppEvent[] = []; app.subscribe((event) => events.push(event));
      const main = await open(app, 'main'); const teacher = await open(app, 'teacher');
      await send(app, teacher, '开始'); await send(app, teacher, '6');
      const report = await finish(app, teacher);
      expect(report.status).toBe('pending');
      expect(query(app, 'state.list')).toMatchObject({ states: [{ progress: '学习中', mastery: '未知' }] });
      expect(query(app, 'evidence.list')).toMatchObject({ evidence: [] });
      expect(await app.execute({ type: 'report.review', sessionId: main, reportId: report.id })).toMatchObject({ ok: true });
      expect(query(app, 'state.list')).toMatchObject({ states: [{ progress: '已完成', mastery: '已验证', revision: 2 }] });
      expect(query(app, 'report.list')).toMatchObject({ reports: [{ status: 'merged', reviewerId: main }] });
      expect(query(app, 'evidence.list')).toMatchObject({ evidence: [{ sessionId: teacher, quote: '6', reportId: report.id }] });
      expect(events.some((event) => event.type === 'report.updated' && event.report.status === 'pending')).toBe(true);
      expect(events.some((event) => event.type === 'state.changed')).toBe(true);
      expect(await app.execute({ type: 'message.send', sessionId: teacher, text: '继续' })).toMatchObject({ ok: false, error: { code: 'REPORT_FINALIZED' } });
    } finally { await app.dispose(); }
  });
  it('错误作答可以已完成但验证未通过；未作答不会变成已验证', async () => {
    const app = createLearningApplication(await temp());
    try {
      const main = await open(app, 'main'); const teacher = await open(app, 'teacher');
      await send(app, teacher, '开始'); await send(app, teacher, '7');
      const report = await finish(app, teacher);
      await app.execute({ type: 'report.review', sessionId: main, reportId: report.id });
      expect(query(app, 'state.list')).toMatchObject({ states: [{ progress: '已完成', mastery: '验证未通过' }] });
      const next = await open(app, 'teacher');
      const noAnswer = await finish(app, next);
      expect(noAnswer.payload.activityCompleted).toBe(false);
      expect(noAnswer.payload.criteria[0].outcome).toBe('not_tested');
      await app.execute({ type: 'report.review', sessionId: main, reportId: noAnswer.id });
      expect(query(app, 'state.list')).toMatchObject({ states: [{ mastery: '验证未通过' }] });
    } finally { await app.dispose(); }
  });
  it('重复 finish 和审查不会重复增加报告、证据或状态修订', async () => {
    const app = createLearningApplication(await temp());
    try {
      const main = await open(app, 'main'); const teacher = await open(app, 'teacher');
      await send(app, teacher, '开始'); await send(app, teacher, '6');
      const report = await finish(app, teacher);
      await finish(app, teacher);
      await app.execute({ type: 'report.review', sessionId: main, reportId: report.id });
      const before = [query(app, 'state.list'), query(app, 'evidence.list'), query(app, 'change.list')];
      await app.execute({ type: 'report.review', sessionId: main, reportId: report.id });
      expect([query(app, 'state.list'), query(app, 'evidence.list'), query(app, 'change.list')]).toEqual(before);
      expect(query(app, 'report.list')).toMatchObject({ reports: [expect.objectContaining({ id: report.id })] });
    } finally { await app.dispose(); }
  });
  it('teacher 不能审查、main 不能提交，仍只能通过应用工具边界操作', async () => {
    const app = createLearningApplication(await temp());
    try {
      const main = await open(app, 'main'); const teacher = await open(app, 'teacher');
      expect(await app.execute({ type: 'session.finish', sessionId: main })).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
      expect(await app.execute({ type: 'report.review', sessionId: teacher, reportId: 'fake' })).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    } finally { await app.dispose(); }
  });
  it('重启恢复原会话、对话和待审查报告，并可在新进程完成合并', async () => {
    const root = await temp(); const app = createLearningApplication(root);
    const main = await open(app, 'main'); const teacher = await open(app, 'teacher');
    await send(app, teacher, '开始'); await send(app, teacher, '6');
    const report = await finish(app, teacher);
    await app.dispose();
    const output = await subprocess(root, 'recover-and-review');
    expect(output).toMatchObject({ beforeStatus: 'pending', afterStatus: 'merged', mainId: main, teacherId: teacher, reportId: report.id, state: { mastery: '已验证' }, historyPreserved: true });
  });
  it('报告落盘后通知前强制退出，重启仍能发现和处理，不重复合并', async () => {
    const root = await temp();
    const crashed = await subprocess(root, 'crash-after-report');
    const recovered = await subprocess(root, 'recover-and-review');
    expect(crashed.checkpoint).toBe('report-persisted');
    expect(recovered).toMatchObject({ beforeStatus: 'pending', afterStatus: 'merged', interruptedTeacher: true, evidenceCount: 1 });
    const again = await subprocess(root, 'recover-and-review');
    expect(again).toMatchObject({ beforeStatus: 'merged', afterStatus: 'merged', evidenceCount: 1 });
  });
  it('未发送消息的 main 也能恢复；开始后的 teacher 原始记录和业务记录分开保存', async () => {
    const root = await temp(); const app = createLearningApplication(root);
    const main = await open(app, 'main'); const teacher = await open(app, 'teacher');
    await send(app, teacher, '开始'); await app.dispose();
    const restored = createLearningApplication(root);
    try {
      await send(restored, main, '恢复主会话'); await send(restored, teacher, '6');
      const files = await readdir(join(root, 'pi', 'sessions'));
      expect(files.length).toBe(2);
      for (const file of files) {
        const contents = await readFile(join(root, 'pi', 'sessions', file), 'utf8');
        expect(contents).not.toContain('SECRET');
      }
      const history = restored.query({ type: 'conversation.get', sessionId: teacher });
      expect(history).toMatchObject({ ok: true, data: { messages: expect.arrayContaining([expect.objectContaining({ text: '开始' }), expect.objectContaining({ text: '6' })]) } });
    } finally { await restored.dispose(); }
  });
  it('合并提交后响应前退出，重启重复审查不再次写入状态或证据', async () => {
    const root = await temp();
    expect(await subprocess(root, 'crash-after-merge')).toMatchObject({ checkpoint: 'state-committed' });
    const recovered = await subprocess(root, 'recover-and-review');
    expect(recovered).toMatchObject({ beforeStatus: 'merged', afterStatus: 'merged', evidenceCount: 1, state: { revision: 2, mastery: '已验证' } });
  });
  it('main 独立检查原始作答，拒绝与证据不一致的 teacher 结论', async () => {
    const root = await temp(); const app = createLearningApplication(root);
    try {
      const main = await open(app, 'main'); const teacher = await open(app, 'teacher');
      await send(app, teacher, '开始'); await send(app, teacher, '7');
      const report = await finish(app, teacher);
      // Inject a wrong model observation while retaining the authentic user evidence reference.
      report.payload.criteria[0].outcome = 'met';
      const injection = new Database(join(root, 'teaching.sqlite'));
      try { injection.prepare('UPDATE reports SET data=? WHERE id=?').run(JSON.stringify(report), report.id); }
      finally { injection.close(); }
      expect(await app.execute({ type: 'report.review', sessionId: main, reportId: report.id })).toMatchObject({ ok: true });
      expect(query(app, 'report.list')).toMatchObject({ reports: [{ status: 'rejected' }] });
      expect(query(app, 'state.list')).toMatchObject({ states: [{ mastery: '未知' }] });
      expect(query(app, 'evidence.list')).toMatchObject({ evidence: [] });
    } finally { await app.dispose(); }
  });
});

const seed = {
  course: { id: 'demo', title: '单元测试', goal: '目标', depth: '基础', fixture: true },
  route: { courseId: 'demo', version: 1, status: 'frozen' as const, nodes: [{ id: 'loop', title: '循环', goal: '目标', criteria: ['标准'] }] },
  states: [{ nodeId: 'loop', progress: '未开始' as const, mastery: '未知' as const, revision: 0 }],
};
const payload: ReportPayload = { activityCompleted: true, criteria: [{ index: 0, outcome: 'met', reason: '作答依据', evidence: [{ entryId: 'answer', quote: '6' }] }] };
async function coreFixture(Store = SqliteLearningStore) {
  const root = await temp(); const store = new Store(join(root, 'db.sqlite'), seed);
  const core = new ReportCoordinator(store, async (_session, entry) => entry === 'answer' ? { role: 'user', text: '6' } : entry === 'assistant' ? { role: 'assistant', text: '6' } : undefined);
  const main: StoredSession = { view: { id: 'main', courseId: 'demo', role: 'main', routeVersion: 1, status: 'open' }, spec: { role: 'main', course: { goal: '目标', depth: '基础' } } };
  const teacher: StoredSession = { view: { id: 'teacher', courseId: 'demo', nodeId: 'loop', role: 'teacher', routeVersion: 1, status: 'open' }, spec: { role: 'teacher', course: { goal: '目标', depth: '基础' }, node: { title: '循环', goal: '目标', criteria: ['标准'] } } };
  core.register(main); core.register(teacher);
  return { store, core };
}
describe('报告核心与事务', () => {
  it('拒绝不存在的引用、伪造引文和助手消息，不保存无效报告', async () => {
    const { store, core } = await coreFixture();
    try {
      for (const ref of [{ entryId: 'missing', quote: '6' }, { entryId: 'answer', quote: '7' }, { entryId: 'assistant', quote: '6' }]) {
        const invalid = structuredClone(payload); invalid.criteria[0].evidence = [ref];
        await expect(core.bindings('teacher').submitReport(invalid)).rejects.toThrow('Invalid evidence');
      }
      expect(store.reports('demo')).toHaveLength(0);
    } finally { core.close(); }
  });
  it('完整标准覆盖与证据要求由程序校验；跨角色调用被拒绝', async () => {
    const { store, core } = await coreFixture();
    try {
      await expect(core.bindings('main').submitReport(payload)).rejects.toThrow('Only teacher');
      await expect(core.bindings('teacher').submitReport({ ...payload, criteria: [] })).rejects.toThrow();
      const invalid = structuredClone(payload); invalid.criteria[0].evidence = [];
      await expect(core.bindings('teacher').submitReport(invalid)).rejects.toThrow('requires user evidence');
      const report = await core.bindings('teacher').submitReport(payload);
      await expect(core.bindings('teacher').reviewReport(report.id, 'approve', '越权')).rejects.toThrow('Review scope');
      expect(store.evidence('demo')).toHaveLength(0);
    } finally { core.close(); }
  });
  it('较新的状态修订不能被旧报告覆盖', async () => {
    const { store, core } = await coreFixture();
    try {
      const report = await core.bindings('teacher').submitReport(payload);
      store.setState('demo', { nodeId: 'loop', progress: '用户跳过', mastery: '未知', revision: 2 });
      const reviewed = await core.bindings('main').reviewReport(report.id, 'approve', '通过');
      expect(reviewed.status).toBe('conflict');
      expect(store.states('demo')[0]).toMatchObject({ progress: '用户跳过', revision: 2 });
      expect(store.evidence('demo')).toHaveLength(0);
    } finally { core.close(); }
  });
  it('路线版本改变时报告冲突，不写入学习证据', async () => {
    class ChangedRouteStore extends SqliteLearningStore {
      changed = false;
      override route(id: string): RouteView | undefined {
        const route = super.route(id); return route && this.changed ? { ...route, version: route.version + 1 } : route;
      }
    }
    const root = await temp(); const store = new ChangedRouteStore(join(root, 'db.sqlite'), seed);
    const core = new ReportCoordinator(store, async () => ({ role: 'user', text: '6' }));
    const main: StoredSession = { view: { id: 'main', courseId: 'demo', role: 'main', routeVersion: 1, status: 'open' }, spec: { role: 'main', course: { goal: '目标', depth: '基础' } } };
    const teacher: StoredSession = { ...main, view: { ...main.view, id: 'teacher', role: 'teacher', nodeId: 'loop' } };
    core.register(main); core.register(teacher);
    try {
      const report = await core.bindings('teacher').submitReport(payload); store.changed = true;
      expect((await core.bindings('main').reviewReport(report.id, 'approve', '通过')).status).toBe('conflict');
      expect(store.evidence('demo')).toHaveLength(0);
    } finally { core.close(); }
  });
  it('合并中途失败回滚状态、证据和报告，重试可完成且不重复写入', async () => {
    class FaultyStore extends SqliteLearningStore {
      fail = true;
      override addEvidence(item: Parameters<SqliteLearningStore['addEvidence']>[0]): void {
        super.addEvidence(item); if (this.fail) throw new Error('Injected disk failure');
      }
    }
    const root = await temp(); const store = new FaultyStore(join(root, 'db.sqlite'), seed);
    const core = new ReportCoordinator(store, async () => ({ role: 'user', text: '6' }));
    const base = { courseId: 'demo', routeVersion: 1, status: 'open' as const };
    core.register({ view: { ...base, id: 'main', role: 'main' }, spec: { role: 'main', course: { goal: '目标', depth: '基础' } } });
    core.register({ view: { ...base, id: 'teacher', role: 'teacher', nodeId: 'loop' }, spec: { role: 'teacher', course: { goal: '目标', depth: '基础' } } });
    try {
      const report = await core.bindings('teacher').submitReport(payload);
      const before = store.states('demo'); const changes = store.changes('demo');
      await expect(core.bindings('main').reviewReport(report.id, 'approve', '通过')).rejects.toThrow('Injected');
      expect(store.states('demo')).toEqual(before); expect(store.evidence('demo')).toEqual([]);
      expect(store.changes('demo')).toEqual(changes); expect(store.report(report.id)?.status).toBe('pending');
      store.fail = false;
      await core.bindings('main').reviewReport(report.id, 'approve', '重试');
      await core.bindings('main').reviewReport(report.id, 'approve', '重复');
      expect(store.evidence('demo')).toHaveLength(1);
      expect(store.changes('demo').filter((item) => item.reportId === report.id)).toHaveLength(1);
    } finally { core.close(); }
  });
  it('main 拒绝报告时不改变掌握状态', async () => {
    const { store, core } = await coreFixture();
    try {
      const report = await core.bindings('teacher').submitReport(payload);
      expect((await core.bindings('main').reviewReport(report.id, 'reject', '依据不足')).status).toBe('rejected');
      expect(store.states('demo')[0].mastery).toBe('未知'); expect(store.evidence('demo')).toHaveLength(0);
    } finally { core.close(); }
  });
});
