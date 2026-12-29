import { Type, type Static } from 'typebox';
import { ConceptAssessmentSchema, ProposedConceptRecordSchema, type ConceptDefinition } from './concepts.ts';
import type { NodeStateView } from './types.ts';

export const FINISH_PROMPT = '用户请求结束本次节点教学并提交报告。';

export const LearningProcessSchema = Type.Array(Type.Object({
  topic: Type.String({minLength:1,maxLength:2000}),
  observation: Type.String({minLength:1,maxLength:4000}),
  evidence: Type.Array(Type.Object({entryId:Type.String({minLength:1,maxLength:200}),quote:Type.String({minLength:1,maxLength:4000})},{additionalProperties:false}),{maxItems:10}),
},{additionalProperties:false}),{maxItems:60,description:'按教学发生顺序记录知识主题、学生实际理解、错误、提示和纠正；不凭空推断掌握，学生判断附原话证据。'});
export const ReportPayloadSchema = Type.Object({
  activityCompleted: Type.Boolean(),
  completionSummary: Type.Optional(Type.String({minLength:1,maxLength:4000})),
  learningProcess: Type.Optional(LearningProcessSchema),
  conceptAssessments: Type.Optional(Type.Array(ConceptAssessmentSchema)),
  proposedConcepts: Type.Optional(Type.Array(ProposedConceptRecordSchema, { maxItems: 2 })),
  criteria: Type.Array(Type.Object({
    index: Type.Integer({ minimum: 0 }),
    outcome: Type.Union([Type.Literal('met'), Type.Literal('not_met'), Type.Literal('not_tested')]),
    reason: Type.String({ minLength: 1, maxLength: 2000 }),
    evidence: Type.Array(Type.Object({
      entryId: Type.String({ minLength: 1, maxLength: 200 }),
      quote: Type.String({ minLength: 1, maxLength: 4000 }),
    }, { additionalProperties: false }), { maxItems: 10 }),
  }, { additionalProperties: false }), { minItems: 1, maxItems: 30 }),
}, { additionalProperties: false });
export type ReportPayload = Static<typeof ReportPayloadSchema>;
export function* reportEvidence(payload: ReportPayload) {
  for (const field of ['criteria', 'learningProcess', 'conceptAssessments', 'proposedConcepts'] as const) {
    for (const [index, item] of (payload[field] ?? []).entries()) {
      for (const [position, ref] of item.evidence.entries()) {
        yield { path: `${field}[${index}].evidence[${position}]`, ref };
      }
    }
  }
}

export function validateAcceptedProposedConceptIds(report: ReportPayload, ids?: readonly string[], required = false): void {
  if (ids === undefined) {
    if (required && report.proposedConcepts?.length) {
      throw new Error('请明确填写 acceptedProposedConceptIds，全部拒收时填 []。');
    }
    return;
  }
  const proposed = new Set(report.proposedConcepts?.map(concept => concept.id));
  const seen = new Set<string>();
  for (const [index, id] of ids.entries()) {
    if (!proposed.has(id)) throw new Error(`acceptedProposedConceptIds[${index}] 不属于本报告的 proposedConcepts：${id}`);
    if (seen.has(id)) throw new Error(`acceptedProposedConceptIds[${index}] 重复：${id}`);
    seen.add(id);
  }
}

export interface TeachingReport {
  id: string;
  courseId: string;
  nodeId: string;
  teacherId: string;
  routeVersion: number;
  stateRevision: number;
  payload: ReportPayload;
  status: 'pending' | 'merged' | 'rejected' | 'conflict';
  createdAt: string;
  reviewerId?: string;
  acceptedProposedConceptIds?: string[];
  reason?: string;
}
export interface EvidenceRecord {
  id: string; reportId: string; courseId: string; nodeId: string;
  sessionId: string; entryId: string; quote: string; criterion: number;
  source: 'Agent发起';
}
export interface StateChange {
  id: string; courseId: string; nodeId: string; actorId: string; reportId?: string;
  before: NodeStateView; after: NodeStateView; reason: string; timestamp: string;
}
export interface ReportReviewContext {
  report: TeachingReport;
  criteria: string[];
  existingConcepts?: ConceptDefinition[];
  evidence: Array<{ entryId: string; text: string }>;
  surroundingContext?: Array<{ entryId: string; turn?: number; teacherPrompt?: string }>;
}

export function stateFromReport(before: NodeStateView, payload: ReportPayload): NodeStateView {
  const { nodeId, revision } = before;
  if (payload.criteria.every((item) => item.outcome === 'met')) {
    return { nodeId, status: '已完成', revision: revision + 1 };
  }
  return {
    nodeId,
    status: before.status === '已完成' ? '已完成' : '学习中',
    revision: revision + 1,
    ...(before.status === '已完成' && before.needsRevalidation === true ? { needsRevalidation: true } : {}),
  };
}
