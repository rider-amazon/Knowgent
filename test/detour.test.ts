import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PiDetourPlanner } from '../src/adapters/pi-detour-planner.ts';
import { TeachingBackend, type BackendEvent } from '../src/application/backend.ts';
import type { SessionView } from '../src/application/contracts.ts';
import type { Task } from '../src/application/run-scheduler.ts';
import { applyDetourPatch, validateSuggestDetour, type DetourPatch, type DetourProposalRecord } from '../src/domain/detour.ts';
import { progressOf } from '../src/domain/planning.ts';
import { orderedNodes, type Canvas } from '../src/domain/route-editor.ts';
import type { RouteView } from '../src/domain/types.ts';

const criterion = '正确计算 sum(range(4)) 的结果';
const diagnosis = {
  severity: 'blocking_prerequisite',
  missingPrerequisites: [{ name: '整数加法', whyNeeded: '理解迭代时如何逐项累加。' }],
  suggestedAction: 'insert_prerequisite_node',
  rationale: '学生在三轮微补课后仍无法完成基本整数加法。',
  studentSummary: '建议先补一节整数加法。',
};
const offlineSignal = '[离线验收] 整块先修缺失';
const courseId = 'detour-test';
const detourSessionId = '$detour:' + courseId;
const materials = '上节材料。这里是当前节点的原文引用。下节材料。';
const concept = (id: string) => ({ id, name: id, scopeNote: id });
const node = (id: string, conceptIds: string[] = []) => ({
  id, title: id, goal: '练习 ' + id, criteria: [criterion], conceptIds,
});
const beforeOne = node('detour-one', ['foundation']);
const beforeTwo = node('detour-two', ['foundation-two']);
const patch = (overrides: Partial<DetourPatch> = {}): DetourPatch => ({
  insertBeforeCurrent: [beforeOne], addedConcepts: [concept('foundation')], addedRelations: [],
  summaryForStudent: '先补齐相关基础。', ...overrides,
});

function baseRoute(): RouteView {
  return {
    courseId, status: 'frozen', version: 1, title: '课程', goal: '掌握循环基础', depth: '基础',
    nodes: [
      { ...node('previous', ['prev']), key: 'previous-key', referenceQuotes: ['上节材料。'], dependencies: [] },
      { ...node('current', ['main', 'secondary']), referenceQuotes: ['这里是当前节点的原文引用。'], dependencies: ['previous'] },
      { ...node('future-one', ['future']), referenceQuotes: ['下节材料。'], dependencies: ['current'] },
      { ...node('future-two', ['future-two']), dependencies: ['future-one'] },
    ],
    concepts: ['prev', 'main', 'secondary', 'future', 'future-two'].map(concept),
    conceptRelations: [{ from: 'main', to: 'prev', type: 'requires' }],
  };
}

function legacyCanvas(): Canvas {
  const ids = ['previous', 'current', 'future'];
  return {
    title: '课程', goal: '掌握循环基础', depth: '基础',
    nodes: ids.map(id => ({ id, title: id, goal: '练习 ' + id, criteria: [criterion] })),
    edges: ids.slice(1).map((id, index) => ({ from: ids[index], to: id })),
  };
}

describe('偏航诊断与局部合并', () => {
  it('校验诊断的必填字段、枚举、数量和非空白长度', () => {
    expect(validateSuggestDetour(diagnosis)).toEqual(diagnosis);
    for (const invalid of [
      { severity: 'warning' },
      { suggestedAction: 'replace_route' },
      { missingPrerequisites: [] },
      { missingPrerequisites: Array(4).fill(diagnosis.missingPrerequisites[0]) },
      { missingPrerequisites: [{ name: '基'.repeat(101), whyNeeded: '必要' }] },
      { missingPrerequisites: [{ name: '加法', whyNeeded: ' \n ' }] },
      { rationale: ' \t ' },
      { studentSummary: '基'.repeat(301) },
    ]) {
      expect(() => validateSuggestDetour({ ...diagnosis, ...invalid })).toThrow(/偏航诊断格式错误/);
    }
  });

  it.each([1, 2])('前置插入 %i 节，保留所有前序和后续节点、引用以及路线元数据', count => {
    const base = baseRoute(), original = structuredClone(base);
    const inserted = [beforeOne, beforeTwo].slice(0, count);
    const result = applyDetourPatch(base, 'current', patch({
      insertBeforeCurrent: inserted, addedConcepts: inserted.map(item => concept(item.conceptIds[0])),
      addedRelations: [{ from: 'secondary', to: 'foundation', type: 'requires' }],
    }), materials);
    const ordered = orderedNodes(result.canvas, materials, true);
    const chain = ['previous', ...inserted.map(item => item.id), 'current', 'future-one', 'future-two'];
    expect(ordered.map(item => item.id)).toEqual(chain);
    expect(result.canvas.edges).toEqual(chain.slice(1).map((to, i) => ({ from: chain[i], to })));
    expect(result).toMatchObject({
      detourStartNodeId: 'detour-one', splitCurrentNode: false,
      addedNodes: inserted.map(({ id, title }) => ({ id, title, placement: 'before' })),
      canvas: { title: base.title, goal: base.goal, depth: base.depth },
    });
    expect(ordered[0]).toEqual(base.nodes[0]);
    expect(ordered[count + 1]).toEqual({ ...base.nodes[1], dependencies: [inserted.at(-1)!.id] });
    expect(ordered.slice(-2)).toEqual(base.nodes.slice(-2));
    expect(result.canvas.concepts?.slice(0, original.concepts!.length)).toEqual(original.concepts);
    expect(result.canvas.conceptRelations?.[0]).toEqual(original.conceptRelations![0]);
    result.canvas.nodes[0].criteria.push('只改返回值');
    expect(base).toEqual(original);
  });

  it('同时前置插节、按原 ID 拆轻当前节点并在后面插入一节', () => {
    const base = baseRoute();
    const after = node('detour-after', ['secondary']);
    const { id: _id, ...updatedCurrentNode } = node('lightened', ['main']);
    const result = applyDetourPatch(base, 'current', patch({ updatedCurrentNode, insertAfterCurrent: [after] }), materials);
    const ordered = orderedNodes(result.canvas, materials, true);
    expect(ordered.map(item => item.id)).toEqual(['previous', 'detour-one', 'current', 'detour-after', 'future-one', 'future-two']);
    expect(ordered[2]).toEqual({
      id: 'current', ...updatedCurrentNode, dependencies: ['detour-one'], referenceQuotes: base.nodes[1].referenceQuotes,
    });
    expect(ordered[3]).toEqual({ ...after, dependencies: ['current'] });
    expect(ordered[4]).toEqual({ ...base.nodes[2], dependencies: ['detour-after'] });
    expect(ordered[5]).toEqual(base.nodes[3]);
    expect(result).toMatchObject({
      splitCurrentNode: true, detourStartNodeId: 'detour-one',
      addedNodes: [{ id: 'detour-one', placement: 'before' }, { id: 'detour-after', placement: 'after' }],
    });
  });

  it.each<[string, Partial<DetourPatch>, RegExp]>([
    ['空补丁', { insertBeforeCurrent: [], addedConcepts: [] }, /实际节点变更/],
    ['补丁内节点 ID 重复', { insertAfterCurrent: [beforeOne] }, /ID 重复.*detour-one/],
    ['与现有节点 ID 冲突', { insertBeforeCurrent: [node('future-two', ['foundation'])] }, /ID 重复.*future-two/],
    ['节点 ID 不合法', { insertBeforeCurrent: [node('Bad ID', ['foundation'])] }, /格式错误/],
    ['空白完成标准', { insertBeforeCurrent: [{ ...beforeOne, criteria: [' \t '] }] }, /格式错误/],
    ['新增节点缺少概念', { insertBeforeCurrent: [node('detour-one')] }, /缺少 conceptIds.*detour-one/],
    ['更新节点缺少概念', { updatedCurrentNode: { title: '拆节', goal: '拆节', criteria: [criterion], conceptIds: [] } }, /缺少 conceptIds.*current/],
    ['丢弃原概念', { updatedCurrentNode: { title: '拆节', goal: '拆节', criteria: [criterion], conceptIds: ['main'] } }, /丢弃.*secondary/],
    ['概念与已有定义重复', { addedConcepts: [concept('prev'), concept('foundation')] }, /重复 id.*prev/],
    ['新增概念 ID 重复', { addedConcepts: [concept('foundation'), concept('foundation')] }, /重复 id.*foundation/],
    ['关系反向也冲突', { addedRelations: [{ from: 'prev', to: 'main', type: 'contrasts' }] }, /已有关系冲突.*prev.*main/],
    ['先修时间倒挂', { addedRelations: [{ from: 'foundation', to: 'future', type: 'requires' }] }, /时间倒挂.*foundation.*future/],
    ['先修未分配给节点', {
      addedConcepts: [concept('foundation'), concept('unassigned')],
      addedRelations: [{ from: 'main', to: 'unassigned', type: 'requires' }],
    }, /先修概念 unassigned 未分配/],
  ])('拒绝%s', (_label, changes, error) => {
    expect(() => applyDetourPatch(baseRoute(), 'current', patch(changes), materials)).toThrow(error);
  });

  it('拒绝不存在的目标与重复提交完全相同的当前节点', () => {
    const base = baseRoute();
    expect(() => applyDetourPatch(base, 'missing', patch(), materials)).toThrow(/目标节点不存在.*missing/);
    const { title, goal, criteria, conceptIds } = base.nodes[1];
    expect(() => applyDetourPatch(base, 'current', patch({
      insertBeforeCurrent: [], updatedCurrentNode: { title, goal, criteria, conceptIds: conceptIds! }, addedConcepts: [],
    }), materials)).toThrow(/实际节点变更/);
  });

  it('兼容无概念图的旧路线，支持只拆节并拒绝引入概念图', () => {
    const { nodes, ...rest } = legacyCanvas();
    const base: RouteView = { ...rest, nodes, courseId, version: 1, status: 'frozen' };
    const { id: _id, ...updatedCurrentNode } = node('lightened');
    const changes = { insertBeforeCurrent: [], insertAfterCurrent: [node('detour-after')], updatedCurrentNode };
    const result = applyDetourPatch(base, 'current', patch({ ...changes, addedConcepts: [] }));
    expect(result.detourStartNodeId).toBeUndefined();
    expect(result.splitCurrentNode).toBe(true);
    expect(result.canvas.concepts).toBeUndefined();
    expect(result.canvas.nodes.map(item => item.id)).toEqual(['previous', 'current', 'detour-after', 'future']);
    expect(result.canvas.nodes.every(item => item.conceptIds === undefined)).toBe(true);
    expect(() => applyDetourPatch(base, 'current', patch(changes))).toThrow(/未启用概念图/);
    expect(() => applyDetourPatch(base, 'current', patch({
      ...changes, addedConcepts: [], addedRelations: [{ from: 'a', to: 'b', type: 'requires' }],
    }))).toThrow(/未启用概念图/);
  });
});

const instances: Array<{ app: TeachingBackend; root: string }> = [];
const gates: Array<() => void> = [];
afterEach(async () => {
  for (const release of gates.splice(0)) release();
  vi.restoreAllMocks();
  for (const { app, root } of instances.splice(0)) {
    await app.dispose();
    if (dirname(root) !== resolve(tmpdir()) || !basename(root).startsWith('knowgent-detour-')) throw new Error('Invalid test path');
    await rm(root, { recursive: true, force: true });
  }
});

async function command<T>(app: TeachingBackend, input: unknown): Promise<T> {
  const result = await app.execute(input) as { ok: boolean; data: T };
  expect(result).toMatchObject({ ok: true });
  return result.data;
}

async function query<T>(app: TeachingBackend, input: unknown): Promise<T> {
  const result = await app.query(input) as { ok: boolean; data: T };
  expect(result).toMatchObject({ ok: true });
  return result.data;
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'knowgent-detour-'));
  const app = new TeachingBackend(join(root, 'data'));
  instances.push({ app, root });
  app.store.saveCourse({ id: courseId, title: '离线修路验收', goal: '掌握循环基础', depth: '基础', fixture: true });
  const route = app.revisions.apply(courseId, 0, legacyCanvas(), {});
  app.store.setState(courseId, { nodeId: 'previous', status: '已完成', revision: 1 });
  return { app, route };
}

async function openTeacher(app: TeachingBackend) {
  return (await command<{ session: SessionView }>(app, { type: 'session.next', courseId })).session;
}

function listDetours(app: TeachingBackend, sessionId?: string) {
  return query<DetourProposalRecord[]>(app, { type: 'detour.list', courseId, ...(sessionId ? { sessionId } : {}) });
}

function plannerTasks(app: TeachingBackend) {
  return app.scheduler.list().filter(task => task.command.type === 'route.detour-patch');
}

function holdPlanner() {
  const original = PiDetourPlanner.prototype.generate;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  gates.push(release);
  vi.spyOn(PiDetourPlanner.prototype, 'generate').mockImplementationOnce(async function (this: PiDetourPlanner, ...args) {
    await gate;
    return original.apply(this, args);
  });
  return release;
}

function send(app: TeachingBackend, sessionId: string, text = offlineSignal) {
  return command<Task>(app, { type: 'message.send', sessionId, text });
}

async function waitForTask(app: TeachingBackend, task: Task, status = 'succeeded') {
  await vi.waitFor(() => expect(app.scheduler.list().find(item => item.id === task.id)?.status).toBe(status), { timeout: 3000 });
}

async function prepareDetour(app: TeachingBackend, teacher: SessionView) {
  await send(app, teacher.id);
  await app.scheduler.idle();
  const [record] = await listDetours(app, teacher.id);
  expect(record).toMatchObject({ status: 'ready' });
  return record;
}

describe('路线修订的偏航起点', () => {
  it.each([true, false])('向已学习路线插入前置节，有偏航起点选项：%s', async useDetour => {
    const { app, route } = await setup();
    const result = applyDetourPatch(route, 'current', patch({ insertBeforeCurrent: [node('detour-one')], addedConcepts: [] }));
    const revised = app.revisions.apply(courseId, route.version, result.canvas, {}, undefined,
      useDetour ? { detourStartNodeId: result.detourStartNodeId } : undefined);
    const states = app.store.states(courseId);
    expect(states.find(state => state.nodeId === 'previous')?.status).toBe('已完成');
    expect(states.find(state => state.nodeId === 'detour-one')?.status).toBe(useDetour ? '未开始' : '已跳过');
    expect(progressOf(courseId, revised, states).currentNodeId).toBe(useDetour ? 'detour-one' : 'current');
  });
});

describe('后端偏航修路闭环', () => {
  it('通过 Teacher 工具发出信号，后台独立生成草案并防重，确认后 session.next 进入前置节', async () => {
    const { app, route } = await setup();
    const events: BackendEvent[] = [];
    app.subscribe(event => events.push(event));
    app.scheduler.setLimit(1);
    const main = (await command<{ session: SessionView }>(app, { type: 'session.open-main', courseId })).session;
    const teacher = await openTeacher(app);
    const release = holdPlanner();
    const signalTask = await send(app, teacher.id);
    await waitForTask(app, signalTask);
    await vi.waitFor(() => expect(plannerTasks(app)[0]?.status).toBe('running'));
    expect(plannerTasks(app)[0]).toMatchObject({ sessionId: detourSessionId, courseId });
    const [preparing] = await listDetours(app, teacher.id);
    expect(preparing).toMatchObject({ status: 'preparing', teacherSessionId: teacher.id, nodeId: 'current', baseRouteVersion: route.version });
    expect(events.findIndex(event => event.type === 'detour.updated')).toBeLessThan(
      events.findIndex(event => event.type === 'task.changed' && (event.task as Task).command.type === 'route.detour-patch'));
    expect(await query(app, { type: 'card.list', sessionId: teacher.id })).toEqual([
      expect.objectContaining({ type: 'route.detour', status: 'preparing', detourId: preparing.id }),
    ]);
    expect(app.revisions.get(courseId, 'proposal')).toBeUndefined();

    // A second Teacher turn and ordinary Main chat both finish while planning is held.
    await waitForTask(app, await send(app, teacher.id));
    await waitForTask(app, await send(app, main.id, '继续讨论学习目标'));
    const mainPath = app.store.sessions().find(record => record.view.id === main.id)!.reference!.file;
    const mainHistory = await readFile(join(app.dataRoot, mainPath), 'utf8');
    expect(await listDetours(app, teacher.id)).toEqual([preparing]);
    expect(plannerTasks(app)).toHaveLength(1);
    expect(plannerTasks(app)[0]?.status).toBe('running');

    release();
    await app.scheduler.idle();
    const [record] = await listDetours(app, teacher.id);
    expect(record).toMatchObject({ id: preparing.id, status: 'ready', splitCurrentNode: false });
    const proposal = app.revisions.get(courseId, 'proposal')!;
    expect(proposal).toMatchObject({ status: 'editing', revision: record.proposalRevision, baseVersion: route.version });
    expect(proposal.history[proposal.cursor].nodes.map(item => item.id)).toEqual(['previous', record.detourStartNodeId, 'current', 'future']);
    expect(await readFile(join(app.dataRoot, mainPath), 'utf8')).toBe(mainHistory);
    expect(await query(app, { type: 'conversation.get', sessionId: main.id })).not.toHaveProperty('detour');
    expect(await query(app, { type: 'conversation.get', sessionId: teacher.id })).toMatchObject({ detour: record });
    expect(events).toContainEqual(expect.objectContaining({ type: 'card.updated', status: 'ready', detourId: record.id }));
    await waitForTask(app, await send(app, teacher.id));
    expect(await listDetours(app)).toHaveLength(1);
    expect(plannerTasks(app)).toHaveLength(1);

    const applied = await command<{ route: RouteView; detour: DetourProposalRecord; nextNodeId: string }>(app,
      { type: 'detour.apply', courseId, detourId: record.id });
    expect(applied.route.version).toBe(route.version + 1);
    expect(applied.detour.status).toBe('applied');
    expect(applied.nextNodeId).toBe(record.detourStartNodeId);
    const states = app.store.states(courseId);
    expect(states.find(item => item.nodeId === 'previous')?.status).toBe('已完成');
    expect(states.find(item => item.nodeId === applied.nextNodeId)?.status).toBe('未开始');
    expect(progressOf(courseId, applied.route, states).currentNodeId).toBe(applied.nextNodeId);
    expect((await openTeacher(app)).nodeId).toBe(applied.nextNodeId);
    expect(events).toContainEqual(expect.objectContaining({ type: 'card.route-applied', courseId }));
  });

  it('拒绝 ready 草案时保留正式路线和节点状态，Teacher 对话隐藏已拒绝建议', async () => {
    const { app, route } = await setup();
    const teacher = await openTeacher(app);
    const record = await prepareDetour(app, teacher);
    const states = app.store.states(courseId);
    const dismissed = await command(app, { type: 'detour.dismiss', courseId, detourId: record.id });
    expect(dismissed).toMatchObject({ detour: { id: record.id, status: 'dismissed' } });
    expect(app.revisions.get(courseId, 'proposal')).toMatchObject({ status: 'rejected', revision: record.proposalRevision! + 1 });
    expect(app.store.route(courseId)).toEqual(route);
    expect(app.store.states(courseId)).toEqual(states);
    expect(await query(app, { type: 'conversation.get', sessionId: teacher.id })).not.toHaveProperty('detour');
  });

  it('正式路线已变更时阻止旧建议覆盖新路线', async () => {
    const { app, route } = await setup();
    const record = await prepareDetour(app, await openTeacher(app));
    const changed = app.revisions.apply(courseId, route.version, { ...legacyCanvas(), title: '手动更新' }, {});
    expect(await app.execute({ type: 'detour.apply', courseId, detourId: record.id }))
      .toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(app.store.route(courseId)).toEqual(changed);
    expect((await listDetours(app))[0].status).toBe('ready');
  });

  it('规划期间拒绝建议时丢弃迟到的补丁', async () => {
    const { app, route } = await setup();
    const release = holdPlanner();
    await send(app, (await openTeacher(app)).id);
    await vi.waitFor(() => expect(plannerTasks(app)[0]?.status).toBe('running'));
    const [record] = await listDetours(app);
    await command(app, { type: 'detour.dismiss', courseId, detourId: record.id });
    release();
    await app.scheduler.idle();
    expect((await listDetours(app))[0].status).toBe('dismissed');
    expect(app.revisions.get(courseId, 'proposal')).toBeUndefined();
    expect(app.store.route(courseId)).toEqual(route);
  });

  it('记录规划失败并通过虚拟任务键重试原建议', async () => {
    const { app } = await setup();
    vi.spyOn(PiDetourPlanner.prototype, 'generate').mockRejectedValueOnce(new Error('规划测试错误'));
    await send(app, (await openTeacher(app)).id);
    await app.scheduler.idle();
    const [failed] = await listDetours(app);
    expect(failed).toMatchObject({ status: 'failed', error: '规划测试错误' });
    expect(plannerTasks(app)[0].status).toBe('failed');
    const retry = await command<Task>(app, { type: 'task.retry', taskId: plannerTasks(app)[0].id, confirm: true });
    await waitForTask(app, retry);
    const [record] = await listDetours(app);
    expect(record).toMatchObject({ id: failed.id, status: 'ready' });
    expect(record.error).toBeUndefined();
  });

  it('停止后台规划时标记失败，迟到结果无法写入草案', async () => {
    const { app } = await setup();
    const release = holdPlanner();
    await send(app, (await openTeacher(app)).id);
    await vi.waitFor(() => expect(plannerTasks(app)[0]?.status).toBe('running'));
    await command(app, { type: 'run.stop', sessionId: detourSessionId });
    release();
    await app.scheduler.idle();
    expect(plannerTasks(app)[0].status).toBe('stopped');
    expect((await listDetours(app))[0]).toMatchObject({ status: 'failed', error: '偏航规划已取消。' });
    expect(app.revisions.get(courseId, 'proposal')).toBeUndefined();
  });


  it('拆轻已开始的当前节时自动保留其学习状态', async () => {
    const { app } = await setup();
    app.store.setState(courseId, { nodeId: 'current', status: '学习中', revision: 1 });
    vi.spyOn(PiDetourPlanner.prototype, 'generate').mockImplementationOnce(async route => {
      const { id: _id, ...updatedCurrentNode } = node('lightened');
      const changes = patch({
        updatedCurrentNode, insertBeforeCurrent: [], insertAfterCurrent: [node('detour-after')], addedConcepts: [],
      });
      return { ...applyDetourPatch(route, 'current', changes), summaryForStudent: changes.summaryForStudent };
    });
    const record = await prepareDetour(app, await openTeacher(app));
    expect(record).toMatchObject({ splitCurrentNode: true, addedNodes: [{ id: 'detour-after', placement: 'after' }] });
    const applied = await command<{ route: RouteView; nextNodeId: string }>(app,
      { type: 'detour.apply', courseId, detourId: record.id });
    expect(applied.route.nodes.map(item => item.id)).toEqual(['previous', 'current', 'detour-after', 'future']);
    expect(applied.nextNodeId).toBe('current');
    expect(app.store.states(courseId).find(state => state.nodeId === 'current')?.status).toBe('学习中');
  });

  it('共享提案被更新后，既不能误应用也不能误拒绝新草案', async () => {
    const { app, route } = await setup();
    const record = await prepareDetour(app, await openTeacher(app));
    const replacement = app.revisions.save(courseId, 'proposal', record.proposalRevision!, {
      ...legacyCanvas(), title: '其他草案',
    });
    expect(await app.execute({ type: 'detour.apply', courseId, detourId: record.id }))
      .toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    await command(app, { type: 'detour.dismiss', courseId, detourId: record.id });
    expect(app.revisions.get(courseId, 'proposal')).toEqual(replacement);
    expect(app.store.route(courseId)).toEqual(route);
  });

  it('重启后补排已保存但来不及入队的 Teacher 信号', async () => {
    const { app } = await setup();
    const teacher = await openTeacher(app);
    const now = new Date().toISOString();
    const record: DetourProposalRecord = {
      id: 'pending-detour', courseId, teacherSessionId: teacher.id, nodeId: teacher.nodeId!, baseRouteVersion: teacher.routeVersion,
      diagnosis: validateSuggestDetour(diagnosis), status: 'preparing', createdAt: now, updatedAt: now,
    };
    app.store.put('detour', record.id, courseId, record);
    await app.dispose();
    const restarted = new TeachingBackend(app.dataRoot);
    const entry = instances.find(item => item.app === app)!;
    entry.app = restarted;
    await waitForTask(restarted, plannerTasks(restarted)[0]);
    expect(await listDetours(restarted, teacher.id)).toEqual([expect.objectContaining({ id: record.id, status: 'ready' })]);
    expect(await query(restarted, { type: 'card.list', sessionId: teacher.id })).toEqual([
      expect.objectContaining({ type: 'route.detour', detourId: record.id, status: 'ready' }),
    ]);
    expect(await query(restarted, { type: 'task.list', sessionId: detourSessionId })).toEqual([
      expect.objectContaining({ status: 'succeeded', command: expect.objectContaining({ detourId: record.id }) }),
    ]);
  });

  it('删除 Teacher 历史后课程建议仍可处理，删除课程时清理所有偏航记录和任务', async () => {
    const { app } = await setup();
    const teacher = await openTeacher(app);
    const record = await prepareDetour(app, teacher);
    await command(app, { type: 'session.delete', sessionId: teacher.id, confirm: true });
    expect(await listDetours(app, teacher.id)).toEqual([record]);
    await command(app, { type: 'detour.dismiss', courseId, detourId: record.id });
    await command(app, { type: 'teaching.delete', courseId, confirm: true });
    expect(app.store.objects('detour')).toEqual([]);
    expect(plannerTasks(app)).toEqual([]);
  });
});
