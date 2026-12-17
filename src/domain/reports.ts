import { Type, type Static } from 'typebox';
import { ConceptAssessmentSchema, CausalTripleSchema } from './concepts.ts';
import type { NodeStateView } from './types.ts';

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
  causalTriples: Type.Optional(Type.Array(CausalTripleSchema)),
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
  evidence: Array<{ entryId: string; text: string }>;
}

export function stateFromReport(before: NodeStateView, payload: ReportPayload): NodeStateView {
  return {
    ...before,
    progress: payload.activityCompleted ? '已完成' : before.progress,
    mastery: payload.criteria.every((item) => item.outcome === 'met') ? '已验证'
      : payload.criteria.some((item) => item.outcome === 'not_met') ? '验证未通过' : before.mastery,
    revision: before.revision + 1,
    ...(before.advanced !== undefined ? { advanced: before.advanced || payload.criteria.every((item) => item.outcome === 'met'), needsRevalidation: !payload.criteria.every((item) => item.outcome === 'met') } : {}),
  };
}
