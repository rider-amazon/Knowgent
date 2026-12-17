import { describe, expect, it, vi } from 'vitest';
import { prepareTeacher, selectTeacherContext } from '../src/application/teacher-context.ts';
import { createPedagogyState, updatePedagogyState, pedagogyRunContext, parsePedagogyEval, stripPedagogyEval, PedagogyStreamStripper, TEACHING_ACTIONS, type PedagogyEval } from '../src/application/pedagogy-eval.ts';
import { ReportCoordinator } from '../src/application/report-coordinator.ts';
import { PiLearningRuntime } from '../src/adapters/pi-learning-runtime.ts';
import { auditDecision } from '../src/domain/assessment.ts';
import type { CourseView, RouteView, NodeStateView } from '../src/domain/types.ts';
import type { TeachingReport } from '../src/domain/reports.ts';
import type { LearningStore, StoredSession, OriginalMessage } from '../src/application/learning-ports.ts';
import type { RuntimeEvent, RuntimeSessionSpec } from '../src/application/contracts.ts';

const evidence = [{ entryId: 'student', quote: '独立回答' }];
const triple = { conceptId: 'a', beforeWrongRule: '错误规则', beforeEvidence: evidence, effectiveAction: 'contrast' as const, afterVerifiedEvidence: evidence };
const course: CourseView = { id: 'course', title: '课', goal: '目标', depth: '基础', fixture: false };
const route: RouteView = { courseId: course.id, version: 1, status: 'frozen', concepts: ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, name: id, scopeNote: '边界' })),
  conceptRelations: [{ from: 'b', to: 'a', type: 'requires' }],
  nodes: [{ id: 'n1', title: '一', goal: '一', criteria: ['标准'], conceptIds: ['a', 'e'] },
    { id: 'n2', title: '二', goal: '二', criteria: ['标准'], conceptIds: ['a', 'b'] },
    { id: 'n3', title: '三', goal: '三', criteria: ['标准'], conceptIds: ['a', 'c', 'd'] }] };
const states: NodeStateView[] = route.nodes.map(node => ({ nodeId: node.id, progress: '用户跳过', mastery: '未知', revision: 0 }));
const report: TeachingReport = { id: 'selected', courseId: course.id, nodeId: 'n1', teacherId: 'teacher', routeVersion: 1, stateRevision: 0, status: 'merged', createdAt: '2026-12-01',
  payload: { activityCompleted: true, criteria: [{ index: 0, outcome: 'met', reason: '完成', evidence }],
    conceptAssessments: [{ conceptId: 'a', outcome: 'solid', note: '独立验证', evidence }], causalTriples: [triple] } };
const evaluation: PedagogyEval = { student: 'partial', off_topic: false, concept: 'a', regressed_concept: null, last_action_ok: null, this_action: 'direct_rule' };
const header = (value: unknown = evaluation) => `<eval>${JSON.stringify(value)}</eval>\n教学正文`;

describe('T4 局部星型投影', () => {
  it('仅使用选定的有效前序报告，隔离未选报告及未来概念', () => {
    const unselected: TeachingReport = { ...report, id: 'unselected', createdAt: '2026-12-02', payload: { ...report.payload, conceptAssessments: [{ conceptId: 'a', outcome: 'regressed', note: '未选秘密', evidence }] } };
    const prepared = prepareTeacher(course, route, states, [report, unselected], 'n2');
    const selected = selectTeacherContext(prepared, { fingerprint: prepared.fingerprint, reports: { n1: 'selected' } });
    expect(selected.conceptProjection?.currentConcepts.map(c => c.id)).toEqual(['a', 'b']);
    expect(selected.conceptProjection?.knownAnchors).toEqual([{ conceptId: 'a', name: 'a', status: 'solid', relation: 'shared', sourceNodeId: 'n1', note: '独立验证', priorCausalTriple: triple }]);
    expect(selected.conceptProjection?.futureBoundary).toEqual(['c', 'd'].map(id => ({ conceptId: id, name: id, nodeId: 'n3', status: 'unseen' })));
    expect(JSON.stringify(selected.conceptProjection)).not.toContain('未选秘密');
    const changed = structuredClone(route); changed.nodes[1].conceptIds = ['b'];
    const related = prepareTeacher(course, changed, states, [report], 'n2');
    expect(selectTeacherContext(related, { fingerprint: related.fingerprint, reports: { n1: report.id } }).conceptProjection?.knownAnchors[0].relation).toBe('requires');
  });
  it('概念定义、关系、节点分配与报告变化均改变指纹，旧路线省略投影', () => {
    const fingerprint = prepareTeacher(course, route, states, [report], 'n2').fingerprint;
    for (const mutate of [(r: RouteView) => { r.concepts![0].name = '改名'; }, (r: RouteView) => { r.conceptRelations![0].type = 'contrasts'; }, (r: RouteView) => { r.nodes[2].conceptIds = ['d']; }]) {
      const changed = structuredClone(route); mutate(changed);
      expect(prepareTeacher(course, changed, states, [report], 'n2').fingerprint).not.toBe(fingerprint);
    }
    const changedReport = structuredClone(report); changedReport.payload.conceptAssessments![0].outcome = 'fragile';
    expect(prepareTeacher(course, route, states, [changedReport], 'n2').fingerprint).not.toBe(fingerprint);
    const legacy = prepareTeacher(course, { ...route, concepts: undefined }, states, [], 'n2');
    expect(selectTeacherContext(legacy)).not.toHaveProperty('conceptProjection');
  });
});

describe('T5 控制块展示与解析解耦', () => {
  it.each([header(), '<eval>{坏 JSON}</eval>\n教学正文', '<eval>{缺闭合\n教学正文', '<eval>{}</eval>教学正文', '<eval>坏\r\n教学正文', '<eval>', '普通正文', '<eva'])('任意单分割及逐字分片与完整剥离一致：%s', text => {
    const expected = stripPedagogyEval(text);
    for (let index = 0; index <= text.length; index++) {
      const stream = new PedagogyStreamStripper();
      expect(stream.push(text.slice(0, index)) + stream.push(text.slice(index)) + stream.finish()).toBe(expected);
    }
    const stream = new PedagogyStreamStripper();
    expect([...text].map(c => stream.push(c)).join('') + stream.finish()).toBe(expected);
  });
  it('损坏或缺失协议静默降级，标签无正文时不泄露', () => {
    expect(parsePedagogyEval(header())).toEqual(evaluation);
    for (const text of ['普通正文', '<eval>坏</eval>\n正文', '<eval>{}', header({ ...evaluation, off_topic: 'false' })]) expect(parsePedagogyEval(text)).toBeUndefined();
    expect(stripPedagogyEval('<eval>坏')).toBe('');
    const stream = new PedagogyStreamStripper(); expect(stream.push('普')).toBe('普');
  });
  it('运行时流式与返回文本均隐藏控制块，且只有正式 teacher 普通回合更新状态', async () => {
    for (const [role, fixture] of [['teacher', false], ['teacher', true], ['main', false], ['side', false]] as const) {
      const runtime = new PiLearningRuntime('D:/CODEX/Knowgent', () => undefined);
      const contexts: unknown[] = []; const events: RuntimeEvent[] = [];
      let listener: (event: unknown) => void = () => {};
      const text = fixture || role !== 'teacher' ? '普通回复' : header();
      const session = {
        setActiveToolsByName: vi.fn(), sendCustomMessage: async (value: unknown) => { contexts.push(value); },
        subscribe: (fn: typeof listener) => { listener = fn; return () => {}; },
        prompt: async () => {
          listener({ type: 'message_start' });
          for (const delta of text) listener({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta } });
          listener({ type: 'message_end', message: { role: 'assistant' } }); listener({ type: 'agent_settled' });
        }, messages: [{ role: 'assistant', stopReason: 'stop' }], getLastAssistantText: () => text,
      };
      const spec: RuntimeSessionSpec = { role, fixture, course: { goal: '目标', depth: '基础' } };
      const entry = { session, spec, pedagogy: createPedagogyState() };
      (runtime as unknown as { sessions: Map<string, unknown> }).sessions.set('test', entry);
      expect(await runtime.send('test', '问题', event => events.push(event))).toBe(fixture || role !== 'teacher' ? text : '教学正文');
      expect(events.flatMap(event => event.type === 'text' ? [event.delta] : []).join('')).toBe(fixture || role !== 'teacher' ? text : '教学正文');
      expect(JSON.stringify(contexts).includes('allowedActions')).toBe(!fixture && role === 'teacher');
      expect(entry.pedagogy.activeConceptId).toBe(!fixture && role === 'teacher' ? 'a' : undefined);
    }
  });
});

describe('T6 按概念隔离的确定性状态机', () => {
  it('失败只禁该概念上轮动作，跑题不污染，掌握清理修复状态', () => {
    const state = createPedagogyState();
    updatePedagogyState(state, evaluation);
    updatePedagogyState(state, { ...evaluation, concept: 'b', this_action: 'contrast', last_action_ok: false });
    expect(state.bannedActionsByConcept.b).toEqual([]);
    updatePedagogyState(state, { ...evaluation, last_action_ok: false, this_action: 'trace_state' });
    expect(state.bannedActionsByConcept.a).toEqual(['direct_rule']);
    const before = structuredClone(state);
    updatePedagogyState(state, { ...evaluation, off_topic: true, last_action_ok: false });
    expect(state).toEqual(before);
    updatePedagogyState(state, { ...evaluation, student: 'regressed_solid', regressed_concept: 'a' });
    expect(state.activeRegression?.conceptId).toBe('a');
    updatePedagogyState(state, { ...evaluation, concept: 'b', student: 'mastered' });
    expect(state.activeRegression?.conceptId).toBe('a');
    updatePedagogyState(state, { ...evaluation, student: 'mastered' });
    expect(state.bannedActionsByConcept.a).toEqual([]); expect(state.activeRegression).toBeUndefined();
  });
  it('四种动作耗尽立即清空，下一轮降维且可选动作非空', () => {
    const state = createPedagogyState();
    for (const action of TEACHING_ACTIONS) {
      updatePedagogyState(state, { ...evaluation, this_action: action });
      updatePedagogyState(state, { ...evaluation, this_action: action, last_action_ok: false });
    }
    expect(state.bannedActionsByConcept.a).toEqual([]);
    expect(pedagogyRunContext(state)).toMatchObject({ allowedActions: [...TEACHING_ACTIONS], instruction: expect.stringContaining('卡点降维') });
    expect(pedagogyRunContext(state)).not.toHaveProperty('instruction');
  });
});

describe('T7 原始学生消息证据核对', () => {
  function setup(original: OriginalMessage = { role: 'user', text: '独立回答' }) {
    const saveReport = vi.fn();
    const record: StoredSession = { view: { id: 'teacher', courseId: course.id, role: 'teacher', nodeId: 'n1', routeVersion: 1, status: 'open' }, stateRevision: 0, spec: { role: 'teacher', course } };
    const store = { sessions: () => [record], route: () => route, reports: () => [], transaction: <T>(fn: () => T) => fn(), saveReport } as unknown as LearningStore;
    const read = vi.fn(async (_session: string, entry: string) => entry === 'student' ? original : undefined);
    return { coordinator: new ReportCoordinator(store, read), saveReport, read };
  }
  it('合法概念与三元组证据可保存，引用限定本教学会话', async () => {
    const { coordinator, saveReport, read } = setup();
    await coordinator.bindings('teacher').submitReport(report.payload);
    expect(saveReport).toHaveBeenCalledOnce();
    expect(read.mock.calls.every(([session]) => session === 'teacher')).toBe(true);
  });
  it.each(['concept', 'before', 'after'])('伪造 %s 引文拒绝保存', async field => {
    const { coordinator, saveReport } = setup(); const payload = structuredClone(report.payload);
    const forged = [{ entryId: 'student', quote: '伪造原话' }];
    if (field === 'concept') payload.conceptAssessments![0].evidence = forged;
    else if (field === 'before') payload.causalTriples![0].beforeEvidence = forged;
    else payload.causalTriples![0].afterVerifiedEvidence = forged;
    await expect(coordinator.bindings('teacher').submitReport(payload)).rejects.toThrow('Invalid evidence reference');
    expect(saveReport).not.toHaveBeenCalled();
  });
  it('教师消息和其他会话 entryId 不能作为学生证据，审查失真不能合并', async () => {
    const { coordinator, saveReport } = setup({ role: 'assistant', text: '独立回答' });
    await expect(coordinator.bindings('teacher').submitReport(report.payload)).rejects.toThrow('Invalid evidence reference');
    expect(saveReport).not.toHaveBeenCalled();
    const other = setup(); const payload = structuredClone(report.payload); payload.causalTriples![0].afterVerifiedEvidence = [{ entryId: 'foreign', quote: '独立回答' }];
    await expect(other.coordinator.bindings('teacher').submitReport(payload)).rejects.toThrow('Invalid evidence reference');
    const audit = { criteria: [{ index: 0, assessment: 'student_answer_meets_standard', reason: '复核' }], reason: '复核', processFaithful: false };
    expect(auditDecision(report.payload, 1, audit)).toBe('reject');
    expect(auditDecision(report.payload, 1, { ...audit, processFaithful: true })).toBe('approve');
  });
});
