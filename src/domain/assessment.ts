import { Type, type Static } from 'typebox';
import { ConceptSubmissionSchema, ProposedConceptSubmissionSchema, deriveConceptOutcome, validateProposedConcept } from './concepts.ts';
import { Check } from 'typebox/value';
import { describeSchemaErrors, validateCriteriaCoverage } from './validation.ts';
import { LearningProcessSchema, validateAcceptedProposedConceptIds, type ReportPayload } from './reports.ts';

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
  conceptAssessments: Type.Optional(Type.Array(ConceptSubmissionSchema)),
  proposedConcepts: Type.Optional(Type.Array(ProposedConceptSubmissionSchema, {
    maxItems: 2,
    description: '可选（每节最多 2 条）：仅当本节教学现场实际补讲并经学生真实作答检验（tested: true）了原路线漏规划的核心前置或重要概念，且后续有必要长期追踪其掌握状态时填写；随口比喻、琐碎记号或未检验的一句话带过词严禁提议。',
  })),
  criteria: Type.Array(Type.Object({ index, assessment, reason, evidence }, { additionalProperties: false }), { minItems: 1, maxItems: 30 }),
}, { additionalProperties: false });
export type Submission = Static<typeof SubmissionSchema>;

export const AuditSchema = Type.Object({
  processFaithful:Type.Optional(Type.Boolean({description:"学习过程是否忠实于原始学生证据及其先后顺序，没有夸大独立掌握或遗漏提示限定"})),
  acceptedProposedConceptIds: Type.Optional(Type.Array(Type.String({ minLength: 1, pattern: '\\S' }), {
    maxItems: 2, description: '逐条审核后接纳的 proposedConcepts ID，全部拒收时填 []。',
  })),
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
  if (!Check(SubmissionSchema, input)) throw new Error('Invalid report payload: ' + describeSchemaErrors(SubmissionSchema, input) + '。概念评估仅接受 facts，由系统计算 outcome。');
  const conceptAssessments = input.conceptAssessments?.map(({ conceptId, facts, note, evidence }, index) => {
    const path = `conceptAssessments[${index}] (${conceptId})`;
    if (!facts.tested && (facts.answeredCorrectly || facts.independentTransferPassed)) {
      const fields = (['answeredCorrectly', 'independentTransferPassed'] as const).filter(field => facts[field]);
      throw new Error(`${path}.facts.${fields.join(' / facts.')}: 未检验概念（tested=false）不能标为已答对或独立迁移通过`);
    }
    if (facts.tested && evidence.length === 0) {
      throw new Error(`${path}.evidence: 已检验概念（tested=true）必须提供至少 1 条原始学生作答引文`);
    }
    return { conceptId, outcome: deriveConceptOutcome(facts), note, evidence: structuredClone(evidence), facts: { ...facts } };
  });
  const proposedConcepts = input.proposedConcepts?.map((proposal, index) => {
    validateProposedConcept(proposal, index);
    return { ...structuredClone(proposal), outcome: deriveConceptOutcome(proposal.facts) };
  });
  return { activityCompleted: input.activityCompleted,
    ...(proposedConcepts !== undefined ? { proposedConcepts } : {}),
    ...(conceptAssessments !== undefined ? { conceptAssessments } : {}),
    ...(input.completionSummary?{completionSummary:input.completionSummary}:{}), ...(input.learningProcess?{learningProcess:input.learningProcess}:{}), criteria: input.criteria.map(({ assessment: value, ...item }) => ({ ...item, outcome: outcomeOf(value) })) };
}
export function auditDecision(report: ReportPayload, count: number, input: unknown, requireProcessAnswer = false): 'approve' | 'reject' {
  if (!Check(AuditSchema, input)) throw new Error('Invalid report audit: ' + describeSchemaErrors(AuditSchema, input));
  if (!input.reason.trim()) throw new Error('Invalid report audit: reason 不能为空白。');
  for (const [index, item] of input.criteria.entries()) {
    if (!item.reason.trim()) throw new Error(`Invalid report audit: criteria[${index}].reason 不能为空白。`);
  }
  validateCriteriaCoverage(input.criteria, count, 'Audit criteria coverage mismatch');
  const needsProcessAudit = Boolean(report.learningProcess?.length || report.conceptAssessments?.length || report.proposedConcepts?.length);
  if (needsProcessAudit && requireProcessAnswer && input.processFaithful === undefined) {
    throw new Error('Invalid report audit: 缺少 processFaithful，请核验 learningProcess / conceptAssessments / proposedConcepts 后填写 true 或 false。');
  }
  const criteriaMatch = input.criteria.every((item) => report.criteria.find((original) => original.index === item.index)?.outcome === outcomeOf(item.assessment));
  const decision: 'approve' | 'reject' = criteriaMatch && (!needsProcessAudit || Boolean(input.processFaithful)) && input.processFaithful !== false ? 'approve' : 'reject';
  validateAcceptedProposedConceptIds(report, input.acceptedProposedConceptIds, requireProcessAnswer && decision === 'approve');
  return decision;
}

export const ASSESSMENT_RULES = `逐项判定顺序：
1. 先检查该标准是否有学生本人的实际作答。仅说“我懂了”、拒绝回答、未涉及该标准、请求结束、教师讲解或参考答案，都不是有效学生作答，必须选 no_student_answer（程序映射为 not_tested）。不得因没有作答而选 below_standard。
2. 只有存在针对该标准的真实作答，才比较是否满足标准；答对并充分展示要求选 student_answer_meets_standard（met），答错或作答未满足标准选 student_answer_below_standard（not_met）。
3. 多项标准逐项检查，不能从其他项目、教师答案或学生自信推定掌握。引文必须来自本会话原始学生消息，不能伪造。
4. 新报告必须提供 completionSummary 与 learningProcess 两部分：前者仅节点完成情况，后者按发生顺序记录学生理解、错误、教师提示和纠正／复测，区分独立答对与提示后答对。过程观察引用本会话原始学生消息，不编造；没有观察则写空数组。历史学习错误不能直接判本次失败，只依据本次作答。
5. 若课程有概念图（上下文包含 conceptProjection），必须在 conceptAssessments 中逐个记录本节核心概念和本节实际检验过的前置概念。核心概念未检验时填 tested: false，允许空引文；已检验时至少提供一条真实学生作答引文。
6. 如实填写 facts 的六个布尔值：tested、answeredCorrectly、neededScaffolding、independentTransferPassed、hasResidualConfusion、priorConceptRegressed。靠提示或对照刚给的表格才答对，填 neededScaffolding: true。没独立答对脱离提示和对照表的新变体或迁移题，或没给出正确机制依据，填 independentTransferPassed: false；但若学生此前已在无提示下独立答对新变体或免修验证题，即使教师后续补充了总结表或复测，仍按已有独立作答如实判定。收尾仍对基础机制或写法发问，填 hasResidualConfusion: true。前置概念出现明显遗忘或根本性误用，填 priorConceptRegressed: true；本节新学概念填 false。
7. 概念掌握度（solid / fragile / regressed）由系统根据 facts 计算。fragile 不阻止节点按完成标准过关并解锁下一节，如实记录可供下一节精准复盘。
8. 课程已有概念图且确实补讲并检验了路线漏掉的核心概念时，可用 proposedConcepts 提议补录，最多 2 条。只提议值得长期追踪的概念，给出新 ID、范围、理由及真实学生作答引文，填 tested: true 和 priorConceptRegressed: false。每条关联 1 至 3 个当前或前序节点的已有概念，不重复目标。用 target_requires_new 时，已有目标须首次出现于当前节点。
例：独立解释并算出正确值→meets；给出错误值或错误解释→below；拒绝做题、只说已懂→no_student_answer。`;

export const REVIEW_RULES = `对照原始学生引文与 learningProcess，逐项核查 conceptAssessments 中 facts 的六个布尔字段是否如实反映教学过程。若引文或过程显示靠提示或查刚给的表才答对却填 neededScaffolding: false，把提示后答对写成 independentTransferPassed: true，或收尾仍有核心混淆却填 hasResidualConfusion: false，必须填 processFaithful: false，驳回报告。仅有提示后作答时，不得认作独立迁移；独立通过须有无提示的新变体作答和正确机制依据。旧报告没有 facts 时，依据原始引文核查概念结论。你检查报告是否忠实于证据，不决定是否让学生通过。存在 learningProcess 时还必须检查顺序、误解、提示和纠正是否有原始依据，不能把提示后答对写成独立掌握；填写 processFaithful，无法证实或失真填 false。completionSummary 仅反映节点完成情况，不夸大结论。请独立按每项标准和原始学生证据给出 assessment；程序会与 teacher 报告逐项比较，一致才接受报告。
如有 proposedConcepts，结合 existingConcepts 逐条检查是否已有同义概念、是否值得长期追踪、关系是否合理及 facts 和引文是否支持实际检验。主体报告核验一致时必须明确填写 acceptedProposedConceptIds，只列接纳的提案 ID，全部拒收填 []。拒收提案本身不影响主体报告合并，主体标准或学习过程失真才拒绝报告。
真实的答错报告与真实的未检验报告都应接受，不因为学生未掌握而拒绝。接受 not_met 会记录验证失败，不授予掌握；接受 not_tested 不提升掌握。伪造通过或与原始证据不一致应被拒绝。不要输出 approve/reject 代替逐项复核。`;
