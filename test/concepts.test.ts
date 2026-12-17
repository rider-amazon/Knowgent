import { describe, expect, it } from 'vitest';
import { Check } from 'typebox/value';
import { projectKnownSet, validateConcepts, type CausalTriple, type ConceptOutcome } from '../src/domain/concepts.ts';
import { DraftSchema } from '../src/domain/planning.ts';
import { CanvasSchema, orderedNodes, type Canvas } from '../src/domain/route-editor.ts';
import { ReportPayloadSchema, type ReportPayload, type TeachingReport } from '../src/domain/reports.ts';
import { SubmissionSchema, submittedReport } from '../src/domain/assessment.ts';
import type { RouteView } from '../src/domain/types.ts';

const concepts = ['shared', 'skipped', 'unseen'].map(id => ({ id, name: id, scopeNote: '概念边界' }));
const evidence = [{ entryId: 'entry-1', quote: '原始学生回答' }];
const triple: CausalTriple = { conceptId: 'shared', beforeWrongRule: '错误规则', beforeEvidence: evidence, effectiveAction: 'trace_state', afterVerifiedEvidence: evidence };
const node = (id: string, conceptId = 'shared') => ({ id, title: id, goal: '目标', criteria: ['标准'], conceptIds: [conceptId] });
const route: RouteView = { courseId: 'course', version: 2, status: 'frozen', concepts, nodes: [node('n1'), node('n2', 'skipped'), node('n3')] };
const canvas: Canvas = { title: '课程', goal: '目标', depth: '深度', concepts, nodes: [node('n1')], edges: [] };
const payload: ReportPayload = { activityCompleted: true, criteria: [{ index: 0, outcome: 'met', reason: '完成', evidence }] };
function report(id: string, outcome: ConceptOutcome, day: number, extra: Partial<TeachingReport> = {}): TeachingReport {
  return { id, courseId: 'course', nodeId: day === 1 ? 'n1' : 'n3', teacherId: 'teacher', routeVersion: day === 1 ? 1 : 2,
    stateRevision: 0, status: 'merged', createdAt: `2026-12-${String(day).padStart(2, '0')}T00:00:00Z`,
    payload: { ...payload, conceptAssessments: [{ conceptId: 'shared', outcome, note: '观察结论', evidence }] }, ...extra };
}

describe('概念 Known Set', () => {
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

  it('T3: 跨节点按时间演化、保留两份来源与最近因果三元组，并投影跳过状态', () => {
    const early = report('r1', 'fragile', 1, { payload: { ...report('r1', 'fragile', 1).payload, causalTriples: [{ ...triple, effectiveAction: 'direct_rule' }] } });
    const late = report('r3', 'solid', 3, { payload: { ...report('r3', 'solid', 3).payload, causalTriples: [triple] } });
    const reports = [late, early];
    const before = structuredClone({ route, reports });
    expect(projectKnownSet(route, [], [early])[0].status).toBe('fragile');
    const result = projectKnownSet(route, [{ nodeId: 'n2', progress: '用户跳过', mastery: '未知', revision: 0 }], reports);
    expect(result).toEqual([
      { conceptId: 'shared', status: 'solid', evidenceRefs: [{ nodeId: 'n1', reportId: 'r1', routeVersion: 1 }, { nodeId: 'n3', reportId: 'r3', routeVersion: 2 }], priorCausalTriple: triple },
      { conceptId: 'skipped', status: 'skipped', evidenceRefs: [] },
      { conceptId: 'unseen', status: 'unseen', evidenceRefs: [] },
    ]);
    result[0].priorCausalTriple!.beforeEvidence[0].quote = '修改输出';
    expect({ route, reports }).toEqual(before);
  });

  it('只汇总本课程已合并记录，not_tested 不覆盖观察，支持回退', () => {
    const reports = [report('r1', 'solid', 1), report('r2', 'not_tested', 2), report('pending', 'fragile', 3, { status: 'pending' }),
      report('rejected', 'fragile', 4, { status: 'rejected' }), report('conflict', 'fragile', 5, { status: 'conflict' }), report('other', 'fragile', 6, { courseId: 'other' })];
    expect(projectKnownSet(route, [], reports)[0]).toMatchObject({ status: 'solid', evidenceRefs: [{ reportId: 'r1' }, { reportId: 'r2' }] });
    expect(projectKnownSet(route, [], [...reports, report('regressed', 'regressed', 7)])[0].status).toBe('regressed');
    expect(projectKnownSet(route, [], [report('untested', 'not_tested', 1)])[0].status).toBe('unseen');
  });

  it('报告及提交保留概念证据字段，拒绝缺失原始引文的条目', () => {
    const extended = { ...report('r1', 'solid', 1).payload, causalTriples: [triple] };
    const submission = { ...extended, criteria: [{ index: 0, assessment: 'student_answer_meets_standard', reason: '完成', evidence }] };
    expect(Check(ReportPayloadSchema, extended)).toBe(true);
    expect(Check(SubmissionSchema, submission)).toBe(true);
    expect(submittedReport(submission)).toEqual(extended);
    for (const schema of [ReportPayloadSchema, SubmissionSchema]) {
      const base = schema === ReportPayloadSchema ? extended : submission;
      expect(Check(schema, { ...base, conceptAssessments: [{ conceptId: 'shared', outcome: 'solid', note: '结论', evidence: [{ entryId: 'entry' }] }] })).toBe(false);
      expect(Check(schema, { ...base, causalTriples: [{ ...triple, afterVerifiedEvidence: [] }] })).toBe(false);
      expect(Check(schema, { ...base, causalTriples: [{ ...triple, beforeEvidence: [{ quote: '无来源' }] }] })).toBe(false);
    }
  });
});
