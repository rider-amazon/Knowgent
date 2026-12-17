import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { PassThrough, Writable } from 'node:stream';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { createLearningApplication } from '../src/bootstrap.ts';
import { runCli } from '../src/cli/cli.ts';
import { CoursePlanning } from '../src/application/course-planning.ts';
import { SqliteLearningStore } from '../src/adapters/sqlite-learning-store.ts';
import { fixtureDraft } from '../src/adapters/fixture-curriculum.ts';
import type { ApplicationApi, CommandOutput, QueryOutput } from '../src/application/contracts.ts';
import type { LearningRequest } from '../src/domain/planning.ts';

const roots: string[] = [];
async function temp(): Promise<string> { const root = await mkdtemp(join(tmpdir(), 'teacher-step5-')); roots.push(root); return root; }
afterEach(async () => {
  for (const path of roots.splice(0)) {
    const target = resolve(path);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('teacher-step5-')) throw new Error('Unsafe cleanup');
    await rm(target, { recursive: true, force: true });
  }
});
const input: LearningRequest = { goal: '学习 Python 循环基础', basis: '零基础', depth: '能解释并完成基础练习', materials: '参考文本：range 的终点不包含在序列中。' };
async function execute(app: ApplicationApi, value: unknown): Promise<CommandOutput> {
  const result = await app.execute(value);
  if (!result.ok) throw new Error(JSON.stringify(result)); return result.data;
}
function query(app: ApplicationApi, type: string, courseId?: string): QueryOutput {
  const result = app.query({ type, ...(courseId ? { courseId } : {}) });
  if (!result.ok) throw new Error(JSON.stringify(result)); return result.data;
}
async function create(app: ApplicationApi, fields: LearningRequest = input): Promise<string> {
  const data = await execute(app, { type: 'course.create', input: fields });
  if (data.kind !== 'planning') throw new Error('Expected planning'); return data.planning.courseId;
}
async function freeze(app: ApplicationApi, courseId: string) {
  const data = await execute(app, { type: 'route.generate', courseId, expectedRevision: 1 });
  if (data.kind !== 'route') throw new Error('Expected route');
  await execute(app, { type: 'route.confirm', courseId, expectedRevision: data.route.revision, confirm: true });
  return data.route.nodes;
}
async function next(app: ApplicationApi, courseId: string): Promise<string> {
  const preparation=app.query({type:'teacher.prepare',courseId});if(!preparation.ok||preparation.data.kind!=='teacher-preparation')throw new Error('Missing preparation');const p=preparation.data.preparation;
  const data = await execute(app, { type: 'session.next', courseId,selection:{fingerprint:p.fingerprint,reports:Object.fromEntries(p.predecessors.map(n=>[n.node.id,n.reports[0]?.report.id??null]))} });
  if (data.kind !== 'session') throw new Error('Expected session'); return data.session.id;
}
async function main(app: ApplicationApi, courseId: string): Promise<string> {
  const data = await execute(app, { type: 'session.open-main', courseId });
  if (data.kind !== 'session') throw new Error('Expected main'); return data.session.id;
}
async function learn(app: ApplicationApi, courseId: string, answer: string, reviewer?: string): Promise<string> {
  const teacher = await next(app, courseId);
  await execute(app, { type: 'message.send', sessionId: teacher, text: '开始' });
  await execute(app, { type: 'message.send', sessionId: teacher, text: answer });
  await execute(app, { type: 'session.finish', sessionId: teacher });
  const reports = query(app, 'report.list', courseId);
  if (reports.kind !== 'reports') throw new Error('Expected reports');
  const report = reports.reports.find((item) => item.teacherId === teacher)!;
  await execute(app, { type: 'report.review', sessionId: reviewer ?? await main(app, courseId), reportId: report.id });
  return teacher;
}
describe('课程规划与路线确认', () => {
  it('缺少基础和深度时先澄清，补齐后生成草案，用户确认前不可教学', async () => {
    const app = createLearningApplication(await temp());
    try {
      const id = await create(app, { goal: input.goal });
      expect(query(app, 'planning.get', id)).toMatchObject({ planning: { status: 'needs_clarification', questions: [{ field: 'basis' }, { field: 'depth' }] } });
      expect(await app.execute({ type: 'route.generate', courseId: id, expectedRevision: 1 })).toMatchObject({ ok: false, error: { code: 'NEEDS_CLARIFICATION' } });
      await execute(app, { type: 'course.clarify', courseId: id, expectedRevision: 1, fields: { basis: input.basis, depth: input.depth } });
      expect(query(app, 'planning.get', id)).toMatchObject({ planning: { revision: 2, status: 'ready' } });
      await execute(app, { type: 'route.generate', courseId: id, expectedRevision: 2 });
      expect(query(app, 'route.get', id)).toMatchObject({ route: { status: 'draft', revision: 1, nodes: expect.any(Array) } });
      expect(query(app, 'state.list', id)).toMatchObject({ states: [] });
      expect(await app.execute({ type: 'session.next', courseId: id })).toMatchObject({ ok: false, error: { code: 'ROUTE_NOT_FROZEN' } });
      expect(await app.execute({ type: 'route.confirm', courseId: id, expectedRevision: 1 })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
      await execute(app, { type: 'route.confirm', courseId: id, expectedRevision: 1, confirm: true });
      expect(query(app, 'state.list', id)).toMatchObject({ states: [{ progress: '未开始' }, { progress: '未开始' }, { progress: '未开始' }] });
    } finally { await app.dispose(); }
  });
  it('草案可编辑并保留修订，旧修订不可确认，冻结后禁止重新生成和编辑', async () => {
    const app = createLearningApplication(await temp());
    try {
      const id = await create(app);
      const generated = await execute(app, { type: 'route.generate', courseId: id, expectedRevision: 1 });
      if (generated.kind !== 'route') throw new Error('Expected route');
      const draft = fixtureDraft(input); draft.nodes[0].title = '编辑后的表达式节点';
      await execute(app, { type: 'route.edit', courseId: id, expectedRevision: 1, draft });
      const edited = query(app, 'route.get', id);
      expect(edited).toMatchObject({ route: { revision: 2, nodes: [expect.objectContaining({ title: '编辑后的表达式节点', id: generated.route.nodes[0].id }), expect.anything(), expect.anything()] } });
      expect(await app.execute({ type: 'route.confirm', courseId: id, expectedRevision: 1, confirm: true })).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
      expect(query(app, 'route.history', id)).toMatchObject({ routes: [{ revision: 1 }, { revision: 2 }] });
      await execute(app, { type: 'route.confirm', courseId: id, expectedRevision: 2, confirm: true });
      for (const command of [
        { type: 'route.generate', courseId: id, expectedRevision: 3 },
        { type: 'route.edit', courseId: id, expectedRevision: 2, draft },
        { type: 'course.clarify', courseId: id, expectedRevision: 4, fields: { depth: '其他深度' } },
      ]) expect(await app.execute(command)).toMatchObject({ ok: false, error: { code: 'ROUTE_FROZEN' } });
      const before = query(app, 'state.list', id);
      await execute(app, { type: 'route.confirm', courseId: id, expectedRevision: 2, confirm: true });
      expect(query(app, 'state.list', id)).toEqual(expect.objectContaining({ ...before }));
    } finally { await app.dispose(); }
  });
  it('拒绝错误图结构和未结构化模型输出，失败不改变现有草案', async () => {
    const app = createLearningApplication(await temp(), { planner: { fixture: true, generate: async () => '不是结构化路线' } });
    try {
      const id = await create(app);
      expect(await app.execute({ type: 'route.generate', courseId: id, expectedRevision: 1 })).toMatchObject({ ok: false, error: { code: 'INVALID_ROUTE' } });
      expect(app.query({ type: 'route.get', courseId: id })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
      expect(query(app, 'planning.get', id)).toMatchObject({ planning: { revision: 1, status: 'ready' } });
    } finally { await app.dispose(); }
    const valid = createLearningApplication(await temp());
    try {
      const id = await create(valid); await execute(valid, { type: 'route.generate', courseId: id, expectedRevision: 1 });
      for (const invalid of [
        (() => { const draft = fixtureDraft(input); draft.nodes[1].key = draft.nodes[0].key; return draft; })(),
        (() => { const draft = fixtureDraft(input); draft.nodes[0].dependencies = ['loop']; return draft; })(),
      ]) expect(await valid.execute({ type: 'route.edit', courseId: id, expectedRevision: 1, draft: invalid })).toMatchObject({ ok: false, error: { code: 'INVALID_ROUTE' } });
      expect(query(valid, 'route.get', id)).toMatchObject({ route: { revision: 1 } });
    } finally { await valid.dispose(); }
  });
  it('模型生成期间发生需求修订，旧结果不得覆盖新需求', async () => {
    let release!: (value: unknown) => void;
    const app = createLearningApplication(await temp(), { planner: { fixture: true, generate: () => new Promise((resolveResult) => { release = resolveResult; }) } });
    try {
      const id = await create(app);
      const generating = app.execute({ type: 'route.generate', courseId: id, expectedRevision: 1 });
      await Promise.resolve(); await Promise.resolve();
      await execute(app, { type: 'course.clarify', courseId: id, expectedRevision: 1, fields: { depth: '更新后的深度' } });
      release(fixtureDraft(input));
      expect(await generating).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
      expect(query(app, 'planning.get', id)).toMatchObject({ planning: { input: { depth: '更新后的深度' }, revision: 2 } });
      expect(app.query({ type: 'route.get', courseId: id })).toMatchObject({ ok: false });
    } finally { await app.dispose(); }
  });
  it('离线入口不冒充任意课程规划，真实课程无模型时不能回退为模拟教学', async () => {
    const offline = createLearningApplication(await temp());
    try {
      const id = await create(offline, { ...input, goal: '学习高等数学' });
      expect(await offline.execute({ type: 'route.generate', courseId: id, expectedRevision: 1 })).toMatchObject({ ok: false, error: { code: 'NOT_SUPPORTED' } });
    } finally { await offline.dispose(); }
    const real = createLearningApplication(await temp(), { planner: { fixture: false, generate: async () => fixtureDraft(input) } });
    try {
      const id = await create(real); await freeze(real, id);
      expect(query(real, 'course.get', id)).toMatchObject({ course: { fixture: false } });
      expect(await real.execute({ type: 'session.next', courseId: id })).toMatchObject({ ok: false, error: { code: 'MODEL_NOT_CONFIGURED' } });
    } finally { await real.dispose(); }
  });
  it('只向节点披露已核对的资料片段，伪造资料引用不保存', async () => {
    const withQuote = { ...input, materials: '变量保存表达式结果。range 的终点不包含在序列中。' };
    const app = createLearningApplication(await temp(), { planner: { fixture: true, generate: async (request) => {
      const draft = fixtureDraft(request); return { ...draft, nodes: draft.nodes.map((node, index) => index === 0 ? { ...node, referenceQuotes: ['变量保存表达式结果。'] } : node) };
    } } });
    try {
      const id = await create(app, withQuote); const nodes = await freeze(app, id);
      const route = query(app, 'route.get', id);
      expect(route).toMatchObject({ route: { nodes: [expect.objectContaining({ referenceQuotes: ['变量保存表达式结果。'] }), expect.not.objectContaining({ referenceQuotes: expect.anything() }), expect.anything()] } });
      const teacher = await next(app, id);
      await execute(app, { type: 'message.send', sessionId: teacher, text: '开始' });
      expect(query(app, 'progress.get', id)).toMatchObject({ progress: { currentNodeId: nodes[0].id } });
    } finally { await app.dispose(); }
    const invalid = createLearningApplication(await temp(), { planner: { fixture: true, generate: async (request) => {
      const draft = fixtureDraft(request); return { ...draft, nodes: draft.nodes.map((node) => ({ ...node, referenceQuotes: ['不存在的教材内容'] })) };
    } } });
    try {
      const id = await create(invalid, withQuote);
      expect(await invalid.execute({ type: 'route.generate', courseId: id, expectedRevision: 1 })).toMatchObject({ ok: false, error: { code: 'INVALID_ROUTE' } });
    } finally { await invalid.dispose(); }
  });
});

describe('多节点教学与恢复', () => {
  it('连续教学三个节点，只有 main 合并后才推进，全部通过后课程完成', async () => {
    const app = createLearningApplication(await temp());
    try {
      const id = await create(app); const nodes = await freeze(app, id);
      expect(await app.execute({ type: 'session.open-teacher', courseId: id, nodeId: nodes[1].id })).toMatchObject({ ok: false, error: { code: 'PREREQUISITE_NOT_MET' } });
      const reviewer = await main(app, id);
      for (const [index, answer] of ['3', '0,1,2', '6'].entries()) {
        expect(query(app, 'progress.get', id)).toMatchObject({ progress: { status: 'learning', currentNodeId: nodes[index].id, completedCount: index } });
        await learn(app, id, answer, reviewer);
      }
      expect(query(app, 'progress.get', id)).toMatchObject({ progress: { status: 'completed', completedCount: 3, total: 3 } });
      expect(await app.execute({ type: 'session.next', courseId: id })).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
      const reports = query(app, 'report.list', id);
      expect(reports).toMatchObject({ reports: [{ status: 'merged', nodeId: nodes[0].id }, { status: 'merged', nodeId: nodes[1].id }, { status: 'merged', nodeId: nodes[2].id }] });
    } finally { await app.dispose(); }
  });
  it('失败后停留，跳过必须显式确认并使用当前修订，保留失败掌握记录', async () => {
    const app = createLearningApplication(await temp());
    try {
      const id = await create(app); const nodes = await freeze(app, id);
      await learn(app, id, '9');
      expect(query(app, 'progress.get', id)).toMatchObject({ progress: { currentNodeId: nodes[0].id } });
      expect(await app.execute({ type: 'session.open-teacher', courseId: id, nodeId: nodes[1].id })).toMatchObject({ ok: false, error: { code: 'PREREQUISITE_NOT_MET' } });
      expect(await app.execute({ type: 'node.skip', courseId: id, nodeId: nodes[0].id, expectedRevision: 2 })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
      expect(await app.execute({ type: 'node.skip', courseId: id, nodeId: nodes[0].id, expectedRevision: 0, confirm: true })).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
      await execute(app, { type: 'node.skip', courseId: id, nodeId: nodes[0].id, expectedRevision: 2, confirm: true });
      expect(query(app, 'state.list', id)).toMatchObject({ states: [expect.objectContaining({ progress: '用户跳过', mastery: '验证未通过', revision: 3 }), expect.anything(), expect.anything()] });
      expect(query(app, 'progress.get', id)).toMatchObject({ progress: { currentNodeId: nodes[1].id } });
    } finally { await app.dispose(); }
  });
  it('已保存的旧报告不能在用户跳过后覆盖该决定', async () => {
    const app = createLearningApplication(await temp());
    try {
      const id = await create(app); const nodes = await freeze(app, id); const teacher = await next(app, id);
      await execute(app, { type: 'message.send', sessionId: teacher, text: '开始' });
      await execute(app, { type: 'message.send', sessionId: teacher, text: '3' });
      await execute(app, { type: 'session.finish', sessionId: teacher });
      const reports = query(app, 'report.list', id);
      if (reports.kind !== 'reports') throw new Error('Expected reports');
      expect(query(app, 'progress.get', id)).toMatchObject({ progress: { currentNodeId: nodes[0].id } });
      await execute(app, { type: 'node.skip', courseId: id, nodeId: nodes[0].id, expectedRevision: 1, confirm: true });
      await execute(app, { type: 'report.review', sessionId: await main(app, id), reportId: reports.reports[0].id });
      expect(query(app, 'report.list', id)).toMatchObject({ reports: [{ status: 'conflict' }] });
      expect(query(app, 'state.list', id)).toMatchObject({ states: [expect.objectContaining({ progress: '用户跳过', mastery: '未知' }), expect.anything(), expect.anything()] });
    } finally { await app.dispose(); }
  });
  it('多个课程的路线、报告和节点互相隔离，teacher 不继承其他节点历史', async () => {
    const root = await temp(); const app = createLearningApplication(root);
    try {
      const first = await create(app); const nodes = await freeze(app, first);
      const other = await create(app); const otherNodes = await freeze(app, other);
      const firstTeacher = await learn(app, first, '3');
      const secondTeacher = await next(app, first);
      await execute(app, { type: 'message.send', sessionId: secondTeacher, text: '开始第二节点' });
      expect(await app.execute({ type: 'session.open-teacher', courseId: first, nodeId: otherNodes[0].id })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
      expect(query(app, 'report.list', other)).toMatchObject({ reports: [] });
      const reports = query(app, 'report.list', first);
      if (reports.kind !== 'reports') throw new Error('Expected reports');
      expect(await app.execute({ type: 'report.review', sessionId: await main(app, other), reportId: reports.reports[0].id })).toMatchObject({ ok: false });
      const db = new Database(join(root, 'teaching.sqlite'), { readonly: true });
      try {
        const stored = db.prepare('SELECT data FROM sessions WHERE id=?').get(secondTeacher) as { data: string };
        const record = JSON.parse(stored.data);
        expect(record.spec.node.title).toBe(nodes[1].title);
        expect(record.spec.prerequisites).toMatchObject([{ title: nodes[0].title, mastery: '已验证' }]);
        const transcript = await readFile(join(root,record.reference.file), 'utf8');
        expect(transcript).not.toContain('1 + 2 的结果是什么');
        expect(transcript).not.toContain(firstTeacher);
      } finally { db.close(); }
    } finally { await app.dispose(); }
  });
  it('新进程恢复多课程、确认路线与已合并进度，当前节点不回退', async () => {
    const root = await temp(); const app = createLearningApplication(root);
    const id = await create(app); const nodes = await freeze(app, id); await learn(app, id, '3');
    await app.dispose();
    const file = fileURLToPath(new URL('./fixtures/planning-recovery.ts', import.meta.url));
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(process.execPath, [file, root, id], { stdio: 'pipe' });
      let out = ''; let err = '';
      const timeout = setTimeout(() => { child.kill(); reject(new Error('Timeout')); }, 20000);
      child.stdout.on('data', (chunk) => { out += chunk.toString(); }); child.stderr.on('data', (chunk) => { err += chunk.toString(); });
      child.on('error', reject); child.on('close', (code) => { clearTimeout(timeout); if (code) reject(new Error(err || out)); else resolveOutput(out); }); child.stdin.end();
    });
    expect(JSON.parse(output)).toMatchObject({ planningStatus: 'frozen', currentNodeId: nodes[1].id, preservedEvidence: 1, teacherNodeId: nodes[1].id });
  });
  it('同一个 main 在节点通过后获得最新课程快照，不依赖创建时的旧状态', async () => {
    const root = await temp(); const app = createLearningApplication(root);
    try {
      const id = await create(app); await freeze(app, id); const reviewer = await main(app, id);
      await learn(app, id, '3', reviewer);
      await execute(app, { type: 'message.send', sessionId: reviewer, text: '当前进度' });
      const db = new Database(join(root, 'teaching.sqlite'), { readonly: true });
      try {
        const stored = db.prepare('SELECT data FROM sessions WHERE id=?').get(reviewer) as { data: string };
        const record = JSON.parse(stored.data);
        const entries = (await readFile(join(root,record.reference.file), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
        const latest = entries.filter((entry) => entry.type === 'custom_message' && entry.customType === 'current-course').at(-1);
        expect(JSON.parse(latest.content)).toMatchObject({ nodes: [expect.objectContaining({ mastery: '已验证' }), expect.objectContaining({ mastery: '未知' }), expect.anything()] });
      } finally { db.close(); }
    } finally { await app.dispose(); }
  });
});

describe('迁移、原子冻结与 CLI', () => {
  it('版本1数据库升级保留旧课程及状态，新增规划表可使用', async () => {
    const root = await temp(); const app = createLearningApplication(root);
    await execute(app, { type: 'session.open-teacher', courseId: 'demo', nodeId: 'loop' }); await app.dispose();
    const db = new Database(join(root, 'teaching.sqlite'));
    db.exec('DROP TABLE route_history; DROP TABLE planning; PRAGMA user_version=1;'); db.close();
    const restored = createLearningApplication(root);
    try {
      expect(query(restored, 'state.list', 'demo')).toMatchObject({ states: [{ progress: '学习中', revision: 1 }] });
      expect(query(restored, 'session.list', 'demo')).toMatchObject({ sessions: [expect.objectContaining({ role: 'teacher' })] });
      const id = await create(restored); await freeze(restored, id);
    } finally { await restored.dispose(); }
  });
  it('冻结中途失败时，路线、规划和节点状态一并回滚', async () => {
    class FaultyStore extends SqliteLearningStore {
      fail = false;
      override setState(...args: Parameters<SqliteLearningStore['setState']>) { super.setState(...args); if (this.fail) throw new Error('Injected freeze failure'); }
    }
    const store = new FaultyStore(join(await temp(), 'db.sqlite'), {
      course: { id: 'seed', title: 'seed', goal: 'seed', depth: 'seed', fixture: true }, route: { courseId: 'seed', version: 1, status: 'frozen', nodes: [] }, states: [],
    });
    const planning = new CoursePlanning(store, { fixture: true, generate: async (request) => fixtureDraft(request) });
    try {
      const plan = planning.create(input); await planning.generate(plan.courseId, 1); store.fail = true;
      expect(() => planning.confirm(plan.courseId, 1)).toThrow('Injected freeze');
      expect(store.route(plan.courseId)?.status).toBe('draft'); expect(store.states(plan.courseId)).toEqual([]);
      expect(planning.get(plan.courseId).status).toBe('draft');
      store.fail = false; planning.confirm(plan.courseId, 1); expect(store.states(plan.courseId)).toHaveLength(3);
    } finally { store.close(); }
  });
  it('CLI 从输入目标到澄清、生成、显式确认并进入第一个节点', async () => {
    const app = createLearningApplication(await temp()); const stream = new PassThrough(); let output = '';
    const sink = new Writable({ write(chunk, _encoding, callback) { output += chunk.toString(); callback(); } });
    stream.end('/create 学习 Python 循环基础\n/clarify {"expectedRevision":1,"fields":{"basis":"零基础","depth":"能完成基础练习"}}\n/generate 2\n/route\n/confirm 1\n/confirm 1 yes\n/next\n开始\n/quit\n');
    await runCli(app, stream, sink);
    expect(output).toContain('needs_clarification'); expect(output).toContain('draft');
    expect(output).toContain('请先查看 /route'); expect(output).toContain('frozen');
    expect(output).toContain('练习：1 + 2');
  });
});
