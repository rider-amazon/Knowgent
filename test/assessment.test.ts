import { describe, expect, it } from 'vitest';
import { assessmentOf, auditDecision, submittedReport } from '../src/domain/assessment.ts';
import type { ReportPayload } from '../src/domain/reports.ts';

function payload(outcome: 'met' | 'not_met' | 'not_tested'): ReportPayload {
  return { activityCompleted: outcome !== 'not_tested', criteria: [{ index: 0, outcome, reason: '观察', evidence: outcome === 'not_tested' ? [] : [{ entryId: 'a', quote: '原始作答' }] }] };
}
describe('模型观察与报告可信度的独立契约', () => {
  it.each(['met', 'not_met', 'not_tested'] as const)('真实的 %s 报告都可接受，不以掌握结果代替审查', (outcome) => {
    const report = payload(outcome);
    const normalized = submittedReport({ activityCompleted: report.activityCompleted, criteria: report.criteria.map(({ outcome: value, ...item }) => ({ ...item, assessment: assessmentOf(value) })) });
    expect(normalized).toEqual(report);
    expect(auditDecision(report, 1, { criteria: [{ index: 0, assessment: assessmentOf(outcome), reason: '原始证据一致' }], reason: '一致' })).toBe('approve');
  });
  it('原报告伪造通过时，由程序比较独立复核结果并拒绝', () => {
    expect(auditDecision(payload('met'), 1, { criteria: [{ index: 0, assessment: 'student_answer_below_standard', reason: '学生原答案错误' }], reason: '结论矛盾' })).toBe('reject');
  });
  it('没有学生作答但报告标成失败时，独立未检验复核会拒绝错误分类', () => {
    expect(auditDecision(payload('not_met'), 1, { criteria: [{ index: 0, assessment: 'no_student_answer', reason: '只有拒答，未发生作答检验' }], reason: '分类矛盾' })).toBe('reject');
  });
  it('审查必须覆盖所有标准，不接受重复、缺项或额外项', () => {
    const item = { index: 0, assessment: 'no_student_answer', reason: '未作答' };
    for (const criteria of [[], [item, item], [{ ...item, index: 2 }]]) {
      expect(() => auditDecision(payload('not_tested'), 1, { criteria, reason: '审查' })).toThrow();
    }
  });
  it('审查错误提供具体字段路径、重复项、越界项和缺失索引', () => {
    const item = { index: 0, assessment: 'no_student_answer', reason: '未作答' };
    expect(() => auditDecision(payload('not_tested'), 2, { criteria: [item, item, { ...item, index: 3 }], reason: '审查' }))
      .toThrow(/criteria\[1\]\.index=0 重复.*criteria\[2\]\.index=3 越界.*缺少标准索引 1/);
    expect(() => auditDecision(payload('not_tested'), 1, { criteria: [{ ...item, reason: 5 }], reason: '审查' }))
      .toThrow(/Invalid report audit:.*criteria\[0\]\.reason/);
  });

  it('不接受把通过／拒绝当成逐项复核，或混用旧的模型提交格式', () => {
    expect(() => auditDecision(payload('met'), 1, { decision: 'approve', reason: '学生通过' })).toThrow();
    expect(() => submittedReport(payload('met'))).toThrow();
  });
});
