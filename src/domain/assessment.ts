import { Type, type Static } from 'typebox';
import { ConceptAssessmentSchema, CausalTripleSchema } from './concepts.ts';
import { Check } from 'typebox/value';
import { LearningProcessSchema, type ReportPayload } from './reports.ts';

const reason = Type.String({ minLength: 1, maxLength: 2000 });
const index = Type.Integer({ minimum: 0 });
const assessment = Type.Union([
  Type.Literal('no_student_answer'),
  Type.Literal('student_answer_meets_standard'),
  Type.Literal('student_answer_below_standard'),
], { description: '先判断是否有针对本项标准的学生实际作答。拒答、自述已懂、教师答案、结束命令都不是学生作答；无作答必须选 no_student_answer。有作答才比较是否达标。' });
const evidence = Type.Array(Type.Object({ entryId: Type.String({ minLength: 1, maxLength: 200 }), quote: Type.String({ minLength: 1, maxLength: 4000 }) }, { additionalProperties: false }), { maxItems: 10 });

// Model-facing vocabulary is explicit. Stored reports retain their existing schema.
export const SubmissionSchema = Type.Object({
  activityCompleted: Type.Boolean(),
  completionSummary: Type.Optional(Type.String({minLength:1,maxLength:4000,description:"节点完成情况，只总结教了什么及各标准完成结果；错误、提示、纠正细节写入 learningProcess。"})),
  learningProcess: Type.Optional(LearningProcessSchema),
  conceptAssessments: Type.Optional(Type.Array(ConceptAssessmentSchema)),
  causalTriples: Type.Optional(Type.Array(CausalTripleSchema)),
  criteria: Type.Array(Type.Object({ index, assessment, reason, evidence }, { additionalProperties: false }), { minItems: 1, maxItems: 30 }),
}, { additionalProperties: false });
export type Submission = Static<typeof SubmissionSchema>;

export const AuditSchema = Type.Object({
  processFaithful:Type.Optional(Type.Boolean({description:"学习过程是否忠实于原始学生证据及其先后顺序，没有夸大独立掌握或遗漏提示限定"})),
  criteria: Type.Array(Type.Object({ index, assessment, reason }, { additionalProperties: false }), { minItems: 1, maxItems: 30 }),
  reason,
}, { additionalProperties: false });
export type Audit = Static<typeof AuditSchema>;
export type Assessment = Submission['criteria'][number]['assessment'];

export function outcomeOf(value: Assessment): ReportPayload['criteria'][number]['outcome'] {
  switch (value) {
    case 'no_student_answer': return 'not_tested';
    case 'student_answer_meets_standard': return 'met';
    case 'student_answer_below_standard': return 'not_met';
  }
}
export function assessmentOf(value: ReportPayload['criteria'][number]['outcome']): Assessment {
  return value === 'met' ? 'student_answer_meets_standard' : value === 'not_met' ? 'student_answer_below_standard' : 'no_student_answer';
}
export function submittedReport(input: unknown): ReportPayload {
  if (!Check(SubmissionSchema, input)) throw new Error('Invalid submission assessment');
  return { activityCompleted: input.activityCompleted,
    ...(input.conceptAssessments !== undefined ? { conceptAssessments: structuredClone(input.conceptAssessments) } : {}),
    ...(input.causalTriples !== undefined ? { causalTriples: structuredClone(input.causalTriples) } : {}),
    ...(input.completionSummary?{completionSummary:input.completionSummary}:{}), ...(input.learningProcess?{learningProcess:input.learningProcess}:{}), criteria: input.criteria.map(({ assessment: value, ...item }) => ({ ...item, outcome: outcomeOf(value) })) };
}
export function auditDecision(report: ReportPayload, count: number, input: unknown): 'approve' | 'reject' {
  if (!Check(AuditSchema, input)) throw new Error('Invalid report audit');
  const indexes = input.criteria.map((item) => item.index).sort((a, b) => a - b);
  if (indexes.length !== count || indexes.some((value, i) => value !== i)) throw new Error('Audit criteria coverage mismatch');
  if((report.learningProcess?.length || report.conceptAssessments?.length || report.causalTriples?.length) && input.processFaithful!==true)return 'reject';
  return input.criteria.every((item) => report.criteria.find((original) => original.index === item.index)?.outcome === outcomeOf(item.assessment)) ? 'approve' : 'reject';
}

export const ASSESSMENT_RULES = `逐项判定顺序：
1. 先检查该标准是否有学生本人的实际作答。仅说“我懂了”、拒绝回答、未涉及该标准、请求结束、教师讲解或参考答案，都不是有效学生作答，必须选 no_student_answer（程序映射为 not_tested）。不得因没有作答而选 below_standard。
2. 只有存在针对该标准的真实作答，才比较是否满足标准；答对并充分展示要求选 student_answer_meets_standard（met），答错或作答未满足标准选 student_answer_below_standard（not_met）。
3. 多项标准逐项检查，不能从其他项目、教师答案或学生自信推定掌握。引文必须来自本会话原始学生消息，不能伪造。
4. 新报告必须提供 completionSummary 与 learningProcess 两部分：前者仅节点完成情况，后者按发生顺序记录学生理解、错误、教师提示和纠正／复测，区分独立答对与提示后答对。过程观察引用本会话原始学生消息，不编造；没有观察则写空数组。历史学习错误不能直接判本次失败，只依据本次作答。
例：独立解释并算出正确值→meets；给出错误值或错误解释→below；拒绝做题、只说已懂→no_student_answer。`;

export const REVIEW_RULES = `逐项审查 conceptAssessments 的判定和 causalTriples 是否忠实于原话：beforeWrongRule 必须有 beforeEvidence 支撑，effectiveAction 必须与实际教学吻合，afterVerifiedEvidence 必须是无提示换例独立答对；提示后复读不算有效因果三元组。概念结论或三元组失真时 processFaithful=false，真实时为true。你检查报告是否忠实于证据，不决定是否让学生通过。存在 learningProcess 时还必须检查顺序、误解、提示和纠正是否有原始依据，不能把提示后答对写成独立掌握；填写 processFaithful，无法证实或失真填 false。completionSummary 仅反映节点完成情况，不夸大结论。请独立按每项标准和原始学生证据给出 assessment；程序会与 teacher 报告逐项比较，一致才接受报告。
真实的答错报告与真实的未检验报告都应接受，不因为学生未掌握而拒绝。接受 not_met 会记录验证失败，不授予掌握；接受 not_tested 不提升掌握。伪造通过或与原始证据不一致应被拒绝。不要输出 approve/reject 代替逐项复核。`;
