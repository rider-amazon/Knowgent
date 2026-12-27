import { describe, expect, it } from 'vitest';
import { Check } from 'typebox/value';
import { projectKnownSet, validateConceptOrder, validateConcepts, granularityWarnings, deriveConceptOutcome, type ConceptFacts, type ConceptOutcome } from '../src/domain/concepts.ts';
import { DraftSchema, progressOf } from '../src/domain/planning.ts';
import { CanvasSchema, orderedNodes, type Canvas } from '../src/domain/route-editor.ts';
import { ReportPayloadSchema, stateFromReport, type ReportPayload, type TeachingReport } from '../src/domain/reports.ts';
import { SubmissionSchema, submittedReport } from '../src/domain/assessment.ts';
import { normalizeNodeState, type NodeStatus, type RouteView } from '../src/domain/types.ts';
import { localConceptProjection } from '../src/application/teacher-context.ts';

const concepts = ['shared', 'skipped', 'unseen'].map(id => ({ id, name: id, scopeNote: '概念边界' }));
const evidence = [{ entryId: 'entry-1', quote: '原始学生回答' }];
const node = (id: string, conceptId = 'shared') => ({ id, title: id, goal: '目标', criteria: ['标准'], conceptIds: [conceptId] });
const route: RouteView = { courseId: 'course', version: 2, status: 'frozen', concepts, nodes: [node('n1'), node('n2', 'skipped'), node('n3')] };
const canvas: Canvas = { title: '课程', goal: '目标', depth: '深度', concepts, nodes: [node('n1')], edges: [] };
const payload: ReportPayload = { activityCompleted: true, criteria: [{ index: 0, outcome: 'met', reason: '完成', evidence }] };
function report(id: string, outcome: ConceptOutcome, day: number, extra: Partial<TeachingReport> = {}): TeachingReport {
  return { id, courseId: 'course', nodeId: day === 1 ? 'n1' : 'n3', teacherId: 'teacher', routeVersion: day === 1 ? 1 : 2,
    stateRevision: 0, status: 'merged', createdAt: `2026-12-${String(day).padStart(2, '0')}T00:00:00Z`,
    payload: { ...payload, conceptAssessments: [{ conceptId: 'shared', outcome, note: '观察结论', evidence }] }, ...extra };
}

describe('节点状态归一化', () => {
  const identity = { nodeId: 'n1', revision: 7 };

  it.each<{ legacy: Record<string, unknown>; status: NodeStatus }>([
    { legacy: { progress: '用户跳过', mastery: '已验证', advanced: true }, status: '已跳过' },
    { legacy: { progress: '未开始', mastery: '已验证', advanced: false }, status: '已完成' },
    { legacy: { progress: '诊断通过', mastery: '验证未通过' }, status: '已完成' },
    { legacy: { progress: '已完成', mastery: '验证中', advanced: true }, status: '已完成' },
    { legacy: { progress: '学习中', mastery: '未知' }, status: '学习中' },
    { legacy: { progress: '已完成', mastery: '未知' }, status: '学习中' },
    { legacy: { progress: '未开始', mastery: '验证未通过' }, status: '学习中' },
    { legacy: { progress: '未开始', mastery: '验证中' }, status: '学习中' },
    { legacy: { progress: '未开始', mastery: '自述理解' }, status: '学习中' },
    { legacy: { progress: '未开始', mastery: '未知', advanced: false }, status: '未开始' },
    { legacy: {}, status: '未开始' },
    { legacy: { status: '旧状态', progress: '诊断通过' }, status: '已完成' },
  ])('旧记录 $legacy 映射为 $status 并保留重新验证标记', ({ legacy, status }) => {
    expect(normalizeNodeState({ ...identity, ...legacy, needsRevalidation: true })).toEqual({ ...identity, status, needsRevalidation: true });
  });

  it.each(['未开始', '学习中', '已完成', '已跳过'] satisfies NodeStatus[])('优先使用合法新状态 %s，省略非 true 标记', status => {
    expect(normalizeNodeState({ ...identity, status, progress: '诊断通过', needsRevalidation: false })).toEqual({ ...identity, status });
    expect(normalizeNodeState({ ...identity, status, needsRevalidation: 'true' })).toEqual({ ...identity, status });
  });

  it('未通过复验的已完成节点继续留在主线上，通过后清除重新验证标记', () => {
    const before = { ...identity, status: '已完成' as const, needsRevalidation: true };
    const notMet: ReportPayload = { ...payload, criteria: [{ ...payload.criteria[0], outcome: 'not_met' }] };
    expect(stateFromReport(before, notMet)).toEqual({ ...before, revision: 8 });
    expect(stateFromReport(before, payload)).toEqual({ ...identity, status: '已完成', revision: 8 });
  });
});

const solidFacts: ConceptFacts = {
  tested: true, answeredCorrectly: true, neededScaffolding: false, independentTransferPassed: true,
  hasResidualConfusion: false, priorConceptRegressed: false,
};
const submission = { activityCompleted: true, criteria: [{ index: 0, assessment: 'student_answer_meets_standard', reason: '完成', evidence }] };
const conceptSubmission = (facts: Partial<ConceptFacts> = {}, quotes = evidence) => ({
  conceptId: 'shared', facts: { ...solidFacts, ...facts }, note: '观察结论', evidence: quotes,
});

describe('概念掌握事实量规', () => {
  it.each<{ scenario: string; facts: Partial<ConceptFacts>; outcome: ConceptOutcome }>([
    { scenario: '未检验优先', facts: { tested: false, answeredCorrectly: false, independentTransferPassed: false, priorConceptRegressed: true }, outcome: 'not_tested' },
    { scenario: '前置概念回退且答错', facts: { priorConceptRegressed: true, answeredCorrectly: false, independentTransferPassed: false }, outcome: 'regressed' },
    { scenario: '前置概念回退且未通过独立迁移', facts: { priorConceptRegressed: true, independentTransferPassed: false }, outcome: 'regressed' },
    { scenario: '答错', facts: { answeredCorrectly: false, independentTransferPassed: false }, outcome: 'fragile' },
    { scenario: '收尾仍有核心混淆', facts: { hasResidualConfusion: true }, outcome: 'fragile' },
    { scenario: '只靠脚手架答对', facts: { neededScaffolding: true, independentTransferPassed: false }, outcome: 'fragile' },
    { scenario: '答对原题但未通过独立迁移', facts: { independentTransferPassed: false }, outcome: 'fragile' },
    { scenario: '纠错后独立迁移通过', facts: { neededScaffolding: true }, outcome: 'solid' },
    { scenario: '直接独立迁移通过', facts: {}, outcome: 'solid' },
  ])('$scenario → $outcome', ({ facts, outcome }) => {
    expect(deriveConceptOutcome({ ...solidFacts, ...facts })).toBe(outcome);
  });

  it('模型提交的概念条目不能指定 outcome', () => {
    const input = { ...submission, conceptAssessments: [{ ...conceptSubmission(), outcome: 'solid' }] };
    expect(Check(SubmissionSchema, input)).toBe(false);
    expect(() => submittedReport(input)).toThrow('由系统计算 outcome');
  });

  it.each([
    { tested: false, answeredCorrectly: true, independentTransferPassed: false },
    { tested: false, answeredCorrectly: false, independentTransferPassed: true },
  ])('拒绝未检验却填答对或迁移通过的事实 %#', facts => {
    expect(() => submittedReport({ ...submission, conceptAssessments: [conceptSubmission(facts, [])] }))
      .toThrow('未检验概念（tested=false）不能标为已答对或独立迁移通过');
  });

  it('拒绝已检验但无学生引文的条目', () => {
    expect(() => submittedReport({ ...submission, conceptAssessments: [conceptSubmission({}, [])] }))
      .toThrow('已检验概念（tested=true）必须提供至少 1 条原始学生作答引文');
  });

  it('报告持久化四种推导结果并保留原始事实与证据', () => {
    const entries = [
      conceptSubmission(),
      conceptSubmission({ neededScaffolding: true, independentTransferPassed: false }),
      conceptSubmission({ priorConceptRegressed: true, independentTransferPassed: false }),
      conceptSubmission({ tested: false, answeredCorrectly: false, independentTransferPassed: false }, []),
    ].map((item, index) => ({ ...item, conceptId: 'concept-' + index }));
    const input = { ...submission, conceptAssessments: entries };
    expect(Check(SubmissionSchema, input)).toBe(true);
    const result = submittedReport(input);
    expect(Check(ReportPayloadSchema, result)).toBe(true);
    const outcomes = ['solid', 'fragile', 'regressed', 'not_tested'];
    expect(result.conceptAssessments).toEqual(entries.map((item, index) => ({ ...item, outcome: outcomes[index] })));
  });

  it('标准全部通过时完成节点，薄弱概念仍传给下一节作为复盘锚点', () => {
    const lessonRoute = { ...route, nodes: [node('n1'), node('n3')] };
    const assessment = conceptSubmission({ neededScaffolding: true, independentTransferPassed: false });
    const result = submittedReport({ ...submission, conceptAssessments: [assessment] });
    const state = stateFromReport({ nodeId: 'n1', revision: 1, status: '学习中' }, result);
    const merged = report('r1', 'fragile', 1, { payload: result, routeVersion: lessonRoute.version });
    expect(state).toEqual({ nodeId: 'n1', status: '已完成', revision: 2 });
    expect(progressOf(route.courseId, lessonRoute, [state])).toMatchObject({ currentNodeId: 'n3', completedCount: 1, verifiedCount: 1, skippedCount: 0 });
    expect(localConceptProjection(lessonRoute, [state], [merged], 1).knownAnchors).toEqual([
      { conceptId: 'shared', name: 'shared', status: 'fragile', relation: 'shared', sourceNodeId: 'n1', note: assessment.note },
    ]);
  });
});

describe('概念 Known Set', () => {
  it('交通路口原则：三个概念、四条标准、三个外部直接先修均不告警', () => {
    const nodes = [{ title: '合适粒度', conceptIds: ['a', 'b', 'c'], criteria: ['1', '2', '3', '4'] }];
    const relations = ['p1', 'p2', 'p3'].map(to => ({ from: 'a', to, type: 'requires' as const }));
    expect(granularityWarnings(nodes, relations)).toEqual([]);
    expect(granularityWarnings([{ title: '旧节点', criteria: ['标准'] }], [])).toEqual([]);
    expect(granularityWarnings([], [])).toEqual([]);
  });

  it('交通路口原则：分别诊断概念、标准与外部先修拥堵，不修改输入或抛错', () => {
    const nodes = [
      { title: '概念拥堵', conceptIds: ['a', 'b', 'c', 'd'], criteria: ['标准'] },
      { title: '标准拥堵', conceptIds: ['a'], criteria: ['1', '2', '3', '4', '5'] },
      { title: '先修拥堵', conceptIds: ['a'], criteria: ['标准'] },
    ];
    const relations = ['p1', 'p2', 'p3', 'p4'].map(to => ({ from: 'a', to, type: 'requires' as const }));
    const before = structuredClone({ nodes, relations });
    const warnings = granularityWarnings(nodes, relations);
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toContain('核心概念超过 3 个');
    expect(warnings[1]).toContain('完成标准超过 4 条');
    expect(warnings[2]).toContain('外部直接先修概念超过 3 个');
    expect(warnings.every(w => w.includes('认知拥堵') && w.includes('拆成更细的连续节点'))).toBe(true);
    expect({ nodes, relations }).toEqual(before);
  });

  it('交通路口原则：跨本节概念去重，只统计向外的直接 requires', () => {
    const nodes = [{ title: '去重与方向', conceptIds: ['a', 'b'], criteria: ['标准'] }];
    const relations = [
      ...['a', 'b'].flatMap(from => ['p1', 'p2', 'p3'].map(to => ({ from, to, type: 'requires' as const }))),
      { from: 'a', to: 'b', type: 'requires' as const },
      { from: 'p1', to: 'p4', type: 'requires' as const },
      { from: 'p5', to: 'a', type: 'requires' as const },
      { from: 'a', to: 'p6', type: 'extends' as const },
      { from: 'a', to: 'p7', type: 'contrasts' as const },
    ];
    expect(granularityWarnings(nodes, relations)).toEqual([]);
    expect(granularityWarnings(nodes, [...relations, { from: 'b', to: 'p4', type: 'requires' }])).toHaveLength(1);
  });
  it('T1: 旧路线、草案、报告与提交保持兼容', () => {
    const oldNode = { id: 'n1', title: '节点', goal: '目标', criteria: ['标准'] };
    const oldCanvas = { title: '课程', goal: '目标', depth: '深度', nodes: [oldNode], edges: [] };
    expect(Check(CanvasSchema, oldCanvas)).toBe(true);
    expect(orderedNodes(oldCanvas)).toEqual([{ ...oldNode, dependencies: [] }]);
    expect(Check(DraftSchema, { title: '课程', goal: '目标', depth: '深度', nodes: [{ key: 'n1', title: '节点', goal: '目标', criteria: ['标准'] }] })).toBe(true);
    expect(Check(ReportPayloadSchema, payload)).toBe(true);
    const submission = { activityCompleted: true, criteria: [{ index: 0, assessment: 'student_answer_meets_standard', reason: '完成', evidence }] };
    expect(Check(SubmissionSchema, submission)).toBe(true);
    expect(submittedReport(submission)).toEqual(payload);
    expect(projectKnownSet({ ...route, concepts: undefined }, [], [report('old', 'solid', 1, { payload })])).toEqual([]);
    expect(projectKnownSet(route, [], [report('old', 'solid', 1, { payload })]).map(item => item.status)).toEqual(['unseen', 'unseen', 'unseen']);
    expect(() => validateConcepts()).not.toThrow();
  });

  it.each([
    { ...canvas, nodes: [node('n1', 'missing')] },
    { ...canvas, concepts: undefined },
    { ...canvas, conceptRelations: [{ from: 'shared', to: 'shared', type: 'requires' }] },
    { ...canvas, conceptRelations: [{ from: 'shared', to: 'missing', type: 'extends' }] },
    { ...canvas, concepts: [...concepts, concepts[0]] },
  ])('T2: 拒绝非法概念关联 %#', value => {
    expect(() => orderedNodes(value)).toThrow(expect.objectContaining({ code: 'INVALID_ROUTE' }));
  });

  it('允许共享概念和同一概念的多个 requires', () => {
    const relations = [{ from: 'shared', to: 'skipped', type: 'requires' as const }, { from: 'shared', to: 'unseen', type: 'requires' as const }];
    expect(() => validateConcepts(concepts, relations, ['shared', 'shared'])).not.toThrow();
    expect(orderedNodes({ ...canvas, conceptRelations: relations })[0].conceptIds).toEqual(['shared']);
    expect(Check(DraftSchema, { title: '课程', goal: '目标', depth: '深度', concepts, conceptRelations: relations,
      nodes: [{ key: 'n1', title: '节点', goal: '目标', criteria: ['标准'], conceptIds: ['shared'] }] })).toBe(true);
  });

  it('T3: 跨节点按时间演化、保留两份来源，并投影跳过状态', () => {
    const early = report('r1', 'fragile', 1);
    const late = report('r3', 'solid', 3);
    const reports = [late, early];
    const before = structuredClone({ route, reports });
    expect(projectKnownSet(route, [], [early])[0].status).toBe('fragile');
    const result = projectKnownSet(route, [{ nodeId: 'n2', status: '已跳过', revision: 0 }], reports);
    expect(result).toEqual([
      { conceptId: 'shared', status: 'solid', evidenceRefs: [{ nodeId: 'n1', reportId: 'r1', routeVersion: 1 }, { nodeId: 'n3', reportId: 'r3', routeVersion: 2 }] },
      { conceptId: 'skipped', status: 'skipped', evidenceRefs: [] },
      { conceptId: 'unseen', status: 'unseen', evidenceRefs: [] },
    ]);
    expect({ route, reports }).toEqual(before);
  });

  it('只汇总本课程已合并记录，not_tested 不覆盖观察，支持回退', () => {
    const reports = [report('r1', 'solid', 1), report('r2', 'not_tested', 2), report('pending', 'fragile', 3, { status: 'pending' }),
      report('rejected', 'fragile', 4, { status: 'rejected' }), report('conflict', 'fragile', 5, { status: 'conflict' }), report('other', 'fragile', 6, { courseId: 'other' })];
    expect(projectKnownSet(route, [], reports)[0]).toMatchObject({ status: 'solid', evidenceRefs: [{ reportId: 'r1' }, { reportId: 'r2' }] });
    expect(projectKnownSet(route, [], [...reports, report('regressed', 'regressed', 7)])[0].status).toBe('regressed');
    expect(projectKnownSet(route, [], [report('untested', 'not_tested', 1)])[0].status).toBe('unseen');
  });

  it('持久化报告继续接受无 facts 的旧评估，证据条目仍须包含引文', () => {
    const extended = report('r1', 'solid', 1).payload;
    expect(Check(ReportPayloadSchema, extended)).toBe(true);
    const incompleteEvidence = [{ entryId: 'entry' }];
    expect(Check(ReportPayloadSchema, { ...extended, conceptAssessments: [{ ...extended.conceptAssessments![0], evidence: incompleteEvidence }] })).toBe(false);
    expect(Check(SubmissionSchema, { ...submission, conceptAssessments: [{ ...conceptSubmission(), evidence: incompleteEvidence }] })).toBe(false);
  });

  it('拦截先修时间倒挂（requires 指向后续节点才首次出现的概念）', () => {
    const ordered = [node('n1', 'shared'), node('n2', 'skipped')];
    expect(() => validateConceptOrder(ordered, [{ from: 'skipped', to: 'shared', type: 'requires' }])).not.toThrow();
    expect(() => validateConceptOrder(ordered, [{ from: 'shared', to: 'skipped', type: 'requires' }])).toThrow(expect.objectContaining({ code: 'INVALID_ROUTE' }));
    expect(granularityWarnings(ordered, [{ from: 'shared', to: 'skipped', type: 'requires' }])[0]).toContain('时间倒挂');
    const three = [node('n1', 'a'), node('n2', 'b'), node('n3', 'c')];
    expect(() => validateConceptOrder(three, [
      { from: 'a', to: 'b', type: 'requires' },
      { from: 'a', to: 'c', type: 'requires' },
    ])).toThrow(/共 2 处[\s\S]*a.*b[\s\S]*a.*c/);
  });

  it('拒绝同一对概念之间叠加多条关系（禁止重边）', () => {
    expect(() => validateConcepts(concepts, [
      { from: 'skipped', to: 'shared', type: 'requires' },
      { from: 'skipped', to: 'shared', type: 'contrasts' },
    ], ['shared', 'skipped'])).toThrow(expect.objectContaining({ code: 'INVALID_ROUTE' }));
    expect(() => validateConcepts(concepts, [
      { from: 'skipped', to: 'shared', type: 'requires' },
      { from: 'shared', to: 'skipped', type: 'contrasts' },
    ], ['shared', 'skipped'])).toThrow(expect.objectContaining({ code: 'INVALID_ROUTE' }));
  });
});
