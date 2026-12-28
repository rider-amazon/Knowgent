import { describe, expect, it, vi } from 'vitest';
import { prepareTeacher, selectTeacherContext } from '../src/application/teacher-context.ts';
import { ReportCoordinator } from '../src/application/report-coordinator.ts';
import { auditDecision } from '../src/domain/assessment.ts';
import type { CourseView, RouteView, NodeStateView } from '../src/domain/types.ts';
import type { TeachingReport } from '../src/domain/reports.ts';
import type { LearningStore, StoredSession, OriginalMessage } from '../src/application/learning-ports.ts';

const evidence = [{ entryId: 'student', quote: '独立回答' }];
const course: CourseView = { id: 'course', title: '课', goal: '目标', depth: '基础', fixture: false };
const route: RouteView = { courseId: course.id, version: 1, status: 'frozen', concepts: ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, name: id, scopeNote: '边界' })),
  conceptRelations: [{ from: 'b', to: 'a', type: 'requires' }],
  nodes: [{ id: 'n1', title: '一', goal: '一', criteria: ['标准'], conceptIds: ['a', 'e'] },
    { id: 'n2', title: '二', goal: '二', criteria: ['标准'], conceptIds: ['a', 'b'] },
    { id: 'n3', title: '三', goal: '三', criteria: ['标准'], conceptIds: ['a', 'c', 'd'] }] };
const states: NodeStateView[] = route.nodes.map(node => ({ nodeId: node.id, status: '已跳过', revision: 0 }));
const report: TeachingReport = { id: 'selected', courseId: course.id, nodeId: 'n1', teacherId: 'teacher', routeVersion: 1, stateRevision: 0, status: 'merged', createdAt: '2026-12-01',
  payload: { activityCompleted: true, criteria: [{ index: 0, outcome: 'met', reason: '完成', evidence }],
    conceptAssessments: [{ conceptId: 'a', outcome: 'solid', note: '独立验证', evidence }] } };

describe('T4 局部星型投影', () => {
  it('仅使用选定的有效前序报告，隔离未选报告及未来概念', () => {
    const unselected: TeachingReport = { ...report, id: 'unselected', createdAt: '2026-12-02', payload: { ...report.payload, conceptAssessments: [{ conceptId: 'a', outcome: 'regressed', note: '未选秘密', evidence }] } };
    const prepared = prepareTeacher(course, route, states, [report, unselected], 'n2');
    const selected = selectTeacherContext(prepared, { fingerprint: prepared.fingerprint, reports: { n1: 'selected' } });
    expect(selected.conceptProjection?.currentConcepts.map(c => c.id)).toEqual(['a', 'b']);
    expect(selected.conceptProjection?.knownAnchors).toEqual([{ conceptId: 'a', name: 'a', status: 'solid', relation: 'shared', sourceNodeId: 'n1', note: '独立验证' }]);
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

describe('T7 原始学生消息证据核对', () => {
  function setup(original: OriginalMessage = { role: 'user', text: '独立回答' }) {
    const saveReport = vi.fn();
    const record: StoredSession = { view: { id: 'teacher', courseId: course.id, role: 'teacher', nodeId: 'n1', routeVersion: 1, status: 'open' }, stateRevision: 0, spec: { role: 'teacher', course } };
    const store = { sessions: () => [record], route: () => route, reports: () => [], transaction: <T>(fn: () => T) => fn(), saveReport } as unknown as LearningStore;
    const read = vi.fn(async (_session: string, entry: string) => entry === 'student' ? original : undefined);
    return { coordinator: new ReportCoordinator(store, read), saveReport, read };
  }
  it('合法概念证据可保存，引用限定本教学会话', async () => {
    const { coordinator, saveReport, read } = setup();
    await coordinator.bindings('teacher').submitReport(report.payload);
    expect(saveReport).toHaveBeenCalledOnce();
    expect(read.mock.calls.every(([session]) => session === 'teacher')).toBe(true);
  });
  it('已检验概念必须有原始引文，未检验概念允许无引文', async () => {
    const { coordinator, saveReport } = setup();
    const facts = {
      tested: true, answeredCorrectly: true, neededScaffolding: false, independentTransferPassed: true,
      hasResidualConfusion: false, priorConceptRegressed: false,
    };
    const assessment = { ...report.payload.conceptAssessments![0], facts, evidence: [] };
    await expect(coordinator.bindings('teacher').submitReport({ ...report.payload, conceptAssessments: [assessment] }))
      .rejects.toThrow('已检验概念（tested=true）必须提供至少 1 条原始学生作答引文');
    expect(saveReport).not.toHaveBeenCalled();

    const untested = { ...assessment, outcome: 'not_tested', facts: { ...facts, tested: false, answeredCorrectly: false, independentTransferPassed: false } };
    await coordinator.bindings('teacher').submitReport({ ...report.payload, conceptAssessments: [untested] });
    expect(saveReport).toHaveBeenCalledOnce();
  });
  it('伪造概念引文拒绝保存', async () => {
    const { coordinator, saveReport } = setup(); const payload = structuredClone(report.payload);
    const forged = [{ entryId: 'student', quote: '伪造原话' }];
    payload.conceptAssessments![0].evidence = forged;
    await expect(coordinator.bindings('teacher').submitReport(payload)).rejects.toThrow('Invalid evidence reference');
    expect(saveReport).not.toHaveBeenCalled();
  });
  it('教师消息和其他会话 entryId 不能作为学生证据，审查失真不能合并', async () => {
    const { coordinator, saveReport } = setup({ role: 'assistant', text: '独立回答' });
    await expect(coordinator.bindings('teacher').submitReport(report.payload)).rejects.toThrow('Invalid evidence reference');
    expect(saveReport).not.toHaveBeenCalled();
    const other = setup(); const payload = structuredClone(report.payload); payload.conceptAssessments![0].evidence = [{ entryId: 'foreign', quote: '独立回答' }];
    await expect(other.coordinator.bindings('teacher').submitReport(payload)).rejects.toThrow('Invalid evidence reference');
    const audit = { criteria: [{ index: 0, assessment: 'student_answer_meets_standard', reason: '复核' }], reason: '复核', processFaithful: false };
    expect(auditDecision(report.payload, 1, audit)).toBe('reject');
    expect(auditDecision(report.payload, 1, { ...audit, processFaithful: true })).toBe('approve');
  });
});

describe('报告证据诊断与审查时间序', () => {
  it('在三个报告区域分别定位缺失 ID、教师消息及不匹配的引文', async () => {
    const { coordinator, saveReport } = reportFixture();
    const payload = structuredClone(report.payload);
    payload.criteria[0].evidence = [{ entryId: 'missing', quote: '答案' }];
    payload.learningProcess = [{ topic: '知识点', observation: '有过程', evidence: [{ entryId: 'teacher-message', quote: '先试一下' }] }];
    payload.conceptAssessments![0].evidence = [{ entryId: 'early', quote: '伪造的句子' }];
    await expect(coordinator.bindings('teacher').submitReport(payload)).rejects.toThrow(
      /Invalid evidence reference.*criteria\[0\]\.evidence\[0\].*entryId=missing.*entryId 不存在.*learningProcess\[0\]\.evidence\[0\].*entryId=teacher-message.*不是学生消息.*conceptAssessments\[0\]\.evidence\[0\].*entryId=early.*逐字子串.*早期的学生原始回答.*read_observations/,
    );
    expect(saveReport).not.toHaveBeenCalled();
  });

  it('审查按对话顺序返回去重的全文，并附最近的教师提示', async () => {
    const { coordinator, saveReport } = reportFixture();
    const payload = structuredClone(report.payload);
    payload.criteria[0].evidence = [{ entryId: 'late', quote: '后续' }, { entryId: 'early', quote: '早期' }];
    payload.conceptAssessments![0].evidence = [{ entryId: 'early', quote: '原始回答' }];
    const saved = await coordinator.bindings('teacher').submitReport(payload);
    expect(saveReport).toHaveBeenCalledOnce();
    expect(await coordinator.reviewContext('main', saved.id)).toMatchObject({
      evidence: [{ entryId: 'early', text: '早期的学生原始回答' }, { entryId: 'late', text: '后续的学生独立答案' }],
      surroundingContext: [{ entryId: 'early', turn: 2, teacherPrompt: '先试一下' }, { entryId: 'late', turn: 5, teacherPrompt: '请给一个新例子' }],
    });
  });

  it('概念评估拒绝重复、未知或属于后续节点的 ID', async () => {
    const { coordinator } = reportFixture();
    const concept = { ...report.payload.conceptAssessments![0], evidence: [{ entryId: 'early', quote: '原始回答' }] };
    const payload = { ...report.payload, criteria: [{ ...report.payload.criteria[0], evidence: concept.evidence }] };
    for (const [items, pattern] of [
      [[concept, concept], /conceptAssessments\[1\]\.conceptId 重复：a/],
      [[{ ...concept, conceptId: 'unknown' }], /conceptAssessments\[0\]\.conceptId 未定义：unknown/],
      [[{ ...concept, conceptId: 'd' }], /conceptAssessments\[0\]\.conceptId 超出当前及前序节点范围：d/],
    ] as const) {
      await expect(coordinator.bindings('teacher').submitReport({ ...payload, conceptAssessments: items })).rejects.toThrow(pattern);
    }
  });
});

function reportFixture() {
  const records: StoredSession[] = [
    { view: { id: 'teacher', courseId: course.id, role: 'teacher', nodeId: 'n1', routeVersion: 1, status: 'open' }, stateRevision: 0, spec: { role: 'teacher', course } },
    { view: { id: 'main', courseId: course.id, role: 'main', routeVersion: 1, status: 'open' }, spec: { role: 'main', course } },
  ];
  let saved: typeof report | undefined;
  const saveReport = vi.fn((value: typeof report) => { saved = value; });
  const store = {
    sessions: () => records, route: () => route, reports: () => saved ? [saved] : [], report: () => saved,
    transaction: <T>(fn: () => T) => fn(), saveReport,
  } as unknown as LearningStore;
  const messages: Record<string, OriginalMessage> = {
    early: { role: 'user', text: '早期的学生原始回答', turn: 2, teacherPrompt: '先试一下' },
    late: { role: 'user', text: '后续的学生独立答案', turn: 5, teacherPrompt: '请给一个新例子' },
    'teacher-message': { role: 'assistant', text: '先试一下' },
  };
  return { coordinator: new ReportCoordinator(store, async (_id, entryId) => messages[entryId]), saveReport };
}
