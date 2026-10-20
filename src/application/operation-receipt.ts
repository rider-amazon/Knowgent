import type { TeachingReport } from '../domain/reports.ts';
import type { NodeStateView } from '../domain/types.ts';

// This is application-generated output, never a model's claim of success.
export function operationReceipt(report: TeachingReport, state?: NodeStateView): string {
  switch (report.status) {
    case 'pending': return `报告已保存（${report.id}），等待 main 审查；尚未据此合并学习状态。`;
    case 'merged': return `报告已合并（${report.id}）。${state ? `教学进度：${state.progress}；掌握状态：${state.mastery}。` : ''}接受报告不等于学生已掌握。`;
    case 'rejected': return `报告已拒绝（${report.id}）：${report.reason ?? '报告未通过证据审查'}。未据此修改学习状态。`;
    case 'conflict': return `报告存在状态冲突（${report.id}）：${report.reason ?? '所依据的状态已变化'}。未覆盖当前学习状态。`;
  }
}
