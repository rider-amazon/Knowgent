import { Check } from 'typebox/value';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SqliteLearningStore } from '../src/adapters/sqlite-learning-store.ts';
import { ReportCoordinator } from '../src/application/report-coordinator.ts';
import { localConceptProjection } from '../src/application/teacher-context.ts';
import { auditDecision, submittedReport, type Audit, type Submission } from '../src/domain/assessment.ts';
import {
  ProposedConceptRecordSchema, ProposedConceptSubmissionSchema, projectKnownSet, proposedRelationToEdge,
  type ConceptDefinition, type ConceptFacts, type ProposedConceptRelation, type ProposedConceptSubmission,
} from '../src/domain/concepts.ts';
import { reportEvidence, ReportPayloadSchema } from '../src/domain/reports.ts';
import type { CourseView, RouteView } from '../src/domain/types.ts';

const facts: ConceptFacts = {
  tested: true,
  answeredCorrectly: true,
  neededScaffolding: true,
  independentTransferPassed: false,
  hasResidualConfusion: false,
  priorConceptRegressed: false,
};
const quote = { entryId: 'eigen-answer', quote: 'Av 与 v 同方向且相差一个倍数' } as const;
const anotherQuote = { entryId: 'other-answer', quote: '矩阵的谱还包含代数重数' };

function proposal(id = 'c-eigenvalue'): ProposedConceptSubmission {
  return {
    id, name: '特征值与特征向量', scopeNote: '解释 Av=λv 的含义',
    relations: [{ targetConceptId: 'c-svd', direction: 'target_requires_new' }],
    reason: '需要在后续降维课程复用', facts: { ...facts }, note: '提示后能解释定义', evidence: [{ ...quote }],
  };
}
function otherProposal(): ProposedConceptSubmission {
  return {
    ...proposal('c-spectrum'), name: '矩阵的谱', scopeNote: '解释谱与代数重数',
    relations: [{ targetConceptId: 'c-svd', direction: 'contrasts_with_target' }], evidence: [{ ...anotherQuote }],
  };
}
function submission(proposedConcepts: ProposedConceptSubmission[] = [proposal()]): Submission {
  return {
    activityCompleted: true, proposedConcepts,
    criteria: [{
      index: 0, assessment: 'student_answer_meets_standard', reason: '正确解释奇异值分解',
      evidence: [{ entryId: 'svd-answer', quote: '奇异值是平方根' }],
    }],
  };
}
const audit: Audit = {
  criteria: [{ index: 0, assessment: 'student_answer_meets_standard', reason: '标准有原始作答支持' }],
  processFaithful: true, reason: '报告忠实于原始作答',
};

describe('补录提案的领域契约', () => {
  it('最多提交并持久化两条提案，outcome 由事实计算', () => {
    const report = submittedReport(submission([proposal(), otherProposal()]));
    expect(report.proposedConcepts).toEqual([
      { ...proposal(), outcome: 'fragile' }, { ...otherProposal(), outcome: 'fragile' },
    ]);
    expect(Check(ReportPayloadSchema, report)).toBe(true);
    expect(Check(ProposedConceptRecordSchema, proposal())).toBe(true);
    expect(Check(ProposedConceptSubmissionSchema, report.proposedConcepts?.[0])).toBe(false);
    expect(() => submittedReport(submission([proposal(), otherProposal(), proposal('third')]))).toThrow(/proposedConcepts/);
    expect(Check(ReportPayloadSchema, { ...report, proposedConcepts: [...report.proposedConcepts!, proposal('third')] })).toBe(false);
  });

  it.each([
    ['id 非法', { id: 'C Eigen' }, /proposedConcepts\[0\]\.id/],
    ['id 过长', { id: 'a'.repeat(121) }, /proposedConcepts\[0\]\.id/],
    ['名称空白', { name: ' \t' }, /\.name/],
    ['名称过长', { name: 'a'.repeat(121) }, /\.name/],
    ['范围空白', { scopeNote: ' ' }, /\.scopeNote/],
    ['范围过长', { scopeNote: 'a'.repeat(401) }, /\.scopeNote/],
    ['缺少理由', { reason: ' ' }, /\.reason/],
    ['理由过长', { reason: 'a'.repeat(401) }, /\.reason/],
    ['评语空白', { note: ' ' }, /\.note/],
    ['没有关系', { relations: [] }, /\.relations/],
    ['关系超过三条', { relations: Array.from({ length: 4 }, (_, index) => ({ targetConceptId: `c-${index}`, direction: 'extends_target' })) }, /\.relations/],
    ['关系含额外字段', { relations: [{ ...proposal().relations[0], extra: true }] }, /\.relations/],
    ['没有引文', { evidence: [] }, /\.evidence/],
    ['引文超过十条', { evidence: Array(11).fill(quote) }, /\.evidence/],
    ['未实际检验', { facts: { ...facts, tested: false } }, /facts\.tested.*true/],
    ['此前尚未记录却声称回退', { facts: { ...facts, priorConceptRegressed: true } }, /facts\.priorConceptRegressed.*false.*此前未在 Knownset 中记录/],
    ['关系指向自身', { relations: [{ targetConceptId: 'c-eigenvalue', direction: 'extends_target' }] }, /relations\[0\]\.targetConceptId.*自环/],
    ['重复关系目标', { relations: [...proposal().relations, { targetConceptId: 'c-svd', direction: 'extends_target' }] }, /relations\[1\]\.targetConceptId.*重复/],
  ] as const)('拒绝无效提案：%s', (_label, fields, error) => {
    expect(() => submittedReport({ ...submission(), proposedConcepts: [{ ...proposal(), ...fields }] })).toThrow(error);
  });

  it.each([
    ['target_requires_new', { from: 'existing', to: 'new', type: 'requires' }],
    ['new_requires_target', { from: 'new', to: 'existing', type: 'requires' }],
    ['extends_target', { from: 'new', to: 'existing', type: 'extends' }],
    ['contrasts_with_target', { from: 'new', to: 'existing', type: 'contrasts' }],
  ] as const)('将 %s 转成对应的概念边', (direction, edge) => {
    expect(proposedRelationToEdge('new', { targetConceptId: 'existing', direction })).toEqual(edge);
  });

  it('遍历提案独有引文并给出精确路径', () => {
    const report = submittedReport(submission([proposal(), otherProposal()]));
    expect([...reportEvidence(report)].slice(1)).toEqual([
      { path: 'proposedConcepts[0].evidence[0]', ref: quote },
      { path: 'proposedConcepts[1].evidence[0]', ref: anotherQuote },
    ]);
  });

  it('批准含提案的报告时要求明确取舍，拒收提案仍可批准主体报告，且漏填 processFaithful 先于接纳列表报错', () => {
    const report = submittedReport(submission());
    expect(auditDecision(report, 1, audit)).toBe('approve');
    expect(() => auditDecision(report, 1, { criteria: audit.criteria, reason: audit.reason }, true)).toThrow(/processFaithful/);
    expect(() => auditDecision(report, 1, audit, true)).toThrow(/acceptedProposedConceptIds.*\[\]/);
    for (const ids of [[], ['c-eigenvalue']]) {
      expect(auditDecision(report, 1, { ...audit, acceptedProposedConceptIds: ids }, true)).toBe('approve');
    }
    expect(auditDecision(report, 1, { ...audit, processFaithful: false }, true)).toBe('reject');
    expect(auditDecision(report, 1, { ...audit, criteria: [{ ...audit.criteria[0], assessment: 'student_answer_below_standard' }] }, true)).toBe('reject');
  });

  it.each([
    [['missing'], /不属于本报告/],
    [['c-eigenvalue', 'c-eigenvalue'], /重复/],
    [['c-eigenvalue', 'x', 'y'], /acceptedProposedConceptIds/],
    [[' '], /acceptedProposedConceptIds/],
  ] as const)('拒绝无效接纳列表 %j', (acceptedProposedConceptIds, error) => {
    const report = submittedReport(submission());
    expect(() => auditDecision(report, 1, { ...audit, acceptedProposedConceptIds }, true)).toThrow(error);
  });
});

const course: CourseView = { id: 'linear', title: '线性代数', goal: '用矩阵分解理解降维', depth: '掌握', fixture: true };
const concept = (id: string): ConceptDefinition => ({ id, name: id, scopeNote: id });
const route: RouteView = {
  courseId: course.id, version: 3, status: 'frozen',
  concepts: ['c-matrix', 'c-svd', 'c-pca', 'c-compression'].map(concept),
  conceptRelations: [
    { from: 'c-svd', to: 'c-matrix', type: 'requires' },
    { from: 'c-pca', to: 'c-svd', type: 'requires' },
    { from: 'c-compression', to: 'c-pca', type: 'requires' },
  ],
  nodes: ['matrix', 'svd', 'pca', 'compression'].map(id => ({
    id, title: id, goal: '理解 ' + id, criteria: ['说明概念'], conceptIds: ['c-' + id],
  })),
};
const originals = {
  'svd-answer': '奇异值是平方根',
  'eigen-answer': '我的回答：Av 与 v 同方向且相差一个倍数。',
  'other-answer': '补充：矩阵的谱还包含代数重数。',
};
const stores: SqliteLearningStore[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const store of stores.splice(0)) store.close();
});
function fixture(startRoute = route) {
  const store = new SqliteLearningStore(':memory:', {
    course, route: startRoute,
    states: startRoute.nodes.map((node, index) => ({ nodeId: node.id, status: index === 0 ? '已完成' : '未开始', revision: 1 })),
  });
  stores.push(store);
  const core = new ReportCoordinator(store, async (_sessionId, entryId) => {
    const text = originals[entryId as keyof typeof originals];
    return text ? { role: 'user', text } : undefined;
  });
  const view = { courseId: course.id, routeVersion: startRoute.version, status: 'open' as const };
  core.register({ view: { ...view, id: 'main', role: 'main' }, spec: { role: 'main', course } });
  core.register({ view: { ...view, id: 'teacher', role: 'teacher', nodeId: 'svd' }, spec: { role: 'teacher', course } });
  return { store, core, teacher: core.bindings('teacher'), main: core.bindings('main') };
}
function relatedTo(targetConceptId: string, direction: ProposedConceptRelation['direction'] = 'extends_target'): ProposedConceptSubmission {
  return { ...proposal(), relations: [{ targetConceptId, direction }] };
}

describe('SQLite 提交预检与审核合入', () => {
  it.each([
    ['已有概念 ID', [proposal('c-matrix')], /id 与路线已有概念重复/],
    ['报告内重复 ID', [proposal(), proposal()], /id 与本报告其他提案重复/],
    ['目标未定义', [relatedTo('c-unknown')], /targetConceptId 未在路线中定义/],
    ['目标在未来节点', [relatedTo('c-pca')], /targetConceptId 超出当前及前序节点范围/],
    ['前序节点依赖新概念', [relatedTo('c-matrix', 'target_requires_new')], /前序节点概念.*先修时间倒挂/],
    ['伪造引文', [proposal(), { ...otherProposal(), evidence: [{ ...anotherQuote, quote: '伪造内容' }] }], /Invalid evidence reference: proposedConcepts\[1\]\.evidence\[0\].*other-answer/],
  ] as const)('提交时拒绝%s', async (_label, proposals, error) => {
    const { store, teacher } = fixture();
    await expect(teacher.submitReport(submittedReport({ ...submission(), proposedConcepts: proposals }))).rejects.toThrow(error);
    expect(store.reports(course.id)).toEqual([]);
    expect(store.route(course.id)).toEqual(route);
  });

  it('拒绝无概念图的路线与评估中重复使用的概念 ID', async () => {
    const { teacher: legacyTeacher } = fixture({ ...route, concepts: undefined, conceptRelations: undefined });
    await expect(legacyTeacher.submitReport(submittedReport(submission()))).rejects.toThrow(/未建立概念图/);
    const { teacher } = fixture();
    const payload = submittedReport(submission());
    payload.conceptAssessments = [{ conceptId: 'c-eigenvalue', outcome: 'fragile', facts, note: '重复的评估', evidence: [quote] }];
    await expect(teacher.submitReport(payload)).rejects.toThrow(/id 与 conceptAssessments 的 conceptId 重复/);
  });

  it('模拟合入检查当前节点共享概念的首次出现时间', async () => {
    const first = { ...route.nodes[0], conceptIds: ['c-matrix', 'c-svd'] };
    const { store, teacher } = fixture({ ...route, nodes: [first, ...route.nodes.slice(1)] });
    await expect(teacher.submitReport(submittedReport(submission()))).rejects.toThrow(/概念先修时间倒挂.*c-svd.*c-eigenvalue/);
    expect(store.reports(course.id)).toEqual([]);
  });

  it('Main 按报告路线版本核对概念', async () => {
    const { core, store, teacher } = fixture();
    const report = await teacher.submitReport(submittedReport(submission()));
    store.put('route-version', `${course.id}:${route.version}`, course.id, route);
    store.saveRoute({ ...route, version: route.version + 1, concepts: [...route.concepts!, concept('c-new-version')] });
    const context = await core.reviewContext('main', report.id);
    expect(context.existingConcepts).toEqual(route.concepts);
    expect(context.evidence).toContainEqual({ entryId: quote.entryId, text: originals[quote.entryId] });
  });

  it('选择性合入一路线版本，后续节点获得一跳与两跳先修及薄弱状态', async () => {
    const { store, teacher, main } = fixture();
    const pending = await teacher.submitReport(submittedReport(submission([proposal(), otherProposal()])));
    expect(store.route(course.id)).toEqual(route);
    const merged = await main.reviewReport(pending.id, 'approve', '接纳特征值，谱的范围暂不合适', ['c-eigenvalue']);
    const result = store.route(course.id)!;
    const edge = { from: 'c-svd', to: 'c-eigenvalue', type: 'requires' } as const;
    expect(result).toEqual({
      ...route,
      concepts: [...route.concepts!, { id: 'c-eigenvalue', name: proposal().name, scopeNote: proposal().scopeNote }],
      conceptRelations: [...route.conceptRelations!, edge],
      nodes: route.nodes.map(node => node.id === 'svd' ? { ...node, conceptIds: ['c-svd', 'c-eigenvalue'] } : node),
    });
    expect(store.report(pending.id)).toEqual(merged);
    expect(merged).toMatchObject({
      status: 'merged', routeVersion: route.version, acceptedProposedConceptIds: ['c-eigenvalue'],
      payload: {
        proposedConcepts: pending.payload.proposedConcepts,
        conceptAssessments: [{ conceptId: 'c-eigenvalue', outcome: 'fragile', facts, note: proposal().note, evidence: [quote] }],
      },
    });
    const reports = store.reports(course.id);
    const states = store.states(course.id);
    expect(projectKnownSet(result, states, reports)).toContainEqual({
      conceptId: 'c-eigenvalue', status: 'fragile',
      evidenceRefs: [{ nodeId: 'svd', reportId: merged.id, routeVersion: route.version }],
    });
    // 同时连上直接先修边和两跳先修链，投影中只出现一次。
    const directAndSecondHop: RouteView = { ...result, conceptRelations: [...result.conceptRelations!, { ...edge, from: 'c-pca' }] };
    const anchor = { conceptId: 'c-eigenvalue', name: proposal().name, status: 'fragile', relation: 'requires', note: proposal().note, sourceNodeId: 'svd' };
    for (const graph of [result, directAndSecondHop]) {
      expect(localConceptProjection(graph, states, reports, 2).knownAnchors.filter(item => item.conceptId === anchor.conceptId)).toEqual([anchor]);
    }
    expect(localConceptProjection(result, states, reports, 3).knownAnchors.map(item => item.conceptId)).not.toContain('c-eigenvalue');
    expect(await main.reviewReport(pending.id, 'approve', '重试', ['c-eigenvalue'])).toEqual(merged);
    expect(store.route(course.id)).toEqual(result);
  });

  it.each([
    ['approve', [], 'merged'],
    ['reject', ['c-eigenvalue'], 'rejected'],
  ] as const)('%s 时零路线改动（接纳列表 %j）', async (decision, ids, status) => {
    const { store, teacher, main } = fixture();
    const pending = await teacher.submitReport(submittedReport(submission([proposal(), otherProposal()])));
    const report = await main.reviewReport(pending.id, decision, '主体审查', [...ids]);
    expect(report.status).toBe(status);
    expect(report.acceptedProposedConceptIds).toEqual(decision === 'approve' ? [] : undefined);
    expect(report.payload).toEqual(pending.payload);
    expect(store.route(course.id)).toEqual(route);
  });

  it('拒绝漏填、重复或未知接纳 ID，报告保持待审核', async () => {
    const { store, teacher, main } = fixture();
    const pending = await teacher.submitReport(submittedReport(submission()));
    for (const [ids, error] of [
      [undefined, /acceptedProposedConceptIds.*\[\]/],
      [['c-eigenvalue', 'c-eigenvalue'], /重复/],
      [['unknown'], /不属于本报告/],
    ] as const) {
      await expect(main.reviewReport(pending.id, 'approve', '审核', ids && [...ids])).rejects.toThrow(error);
    }
    expect(store.report(pending.id)).toEqual(pending);
    expect(store.route(course.id)).toEqual(route);
    const { teacher: otherTeacher, main: otherMain } = fixture();
    const legacy = await otherTeacher.submitReport(submittedReport(submission([])));
    await expect(otherMain.reviewReport(legacy.id, 'approve', '审核', ['c-eigenvalue'])).rejects.toThrow(/不属于本报告/);
  });

  it('同版本并发引入同 ID 时重新验证，允许改为拒收后继续合并', async () => {
    const { store, teacher, main } = fixture();
    const pending = await teacher.submitReport(submittedReport(submission()));
    const changed = { ...route, concepts: [...route.concepts!, concept('c-eigenvalue')] };
    store.saveRoute(changed);
    await expect(main.reviewReport(pending.id, 'approve', '确认补录', ['c-eigenvalue'])).rejects.toThrow(/重复 id.*c-eigenvalue/);
    expect(store.report(pending.id)).toEqual(pending);
    expect(store.route(course.id)).toEqual(changed);
    expect(await main.reviewReport(pending.id, 'approve', '已有同 ID 概念', [])).toMatchObject({ status: 'merged' });
  });

  it('保存审核结果时失败会回滚路线、报告和学习状态，重试能完整合入', async () => {
    const { store, teacher, main } = fixture();
    const pending = await teacher.submitReport(submittedReport(submission()));
    const states = store.states(course.id);
    const changes = store.changes(course.id);
    const save = store.saveReport.bind(store);
    vi.spyOn(store, 'saveReport').mockImplementationOnce(report => {
      save(report);
      throw new Error('写入中断');
    });
    await expect(main.reviewReport(pending.id, 'approve', '确认补录', ['c-eigenvalue'])).rejects.toThrow('写入中断');
    expect(store.route(course.id)).toEqual(route);
    expect(store.report(pending.id)).toEqual(pending);
    expect(store.states(course.id)).toEqual(states);
    expect(store.changes(course.id)).toEqual(changes);
    expect(store.evidence(course.id)).toEqual([]);
    expect(await main.reviewReport(pending.id, 'approve', '重试', ['c-eigenvalue'])).toMatchObject({
      status: 'merged', acceptedProposedConceptIds: ['c-eigenvalue'],
    });
  });
});
