import { Type, type Static } from 'typebox';
import { ConceptDefinitionSchema, ConceptRelationSchema } from './concepts.ts';
import type { NodeStateView, RouteView } from './types.ts';

const text = Type.String({ minLength: 1, maxLength: 4000, pattern: '\\S' });
const key = Type.String({ minLength: 1, maxLength: 80, pattern: '^[a-zA-Z0-9_-]+$' });
export const LearningRequestSchema = Type.Object({
  goal: text, basis: Type.Optional(text), depth: Type.Optional(text),
  materials: Type.Optional(Type.String({ maxLength: 20000 })),
}, { additionalProperties: false });
export type LearningRequest = Static<typeof LearningRequestSchema>;
export const DraftSchema = Type.Object({
  title: text, goal: text, depth: text,
  concepts: Type.Optional(Type.Array(ConceptDefinitionSchema)),
  conceptRelations: Type.Optional(Type.Array(ConceptRelationSchema)),
  nodes: Type.Array(Type.Object({
    key, title: text, goal: text,
    conceptIds: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { minItems: 1, maxItems: 5, uniqueItems: true })),
    criteria: Type.Array(text, { minItems: 1, maxItems: 10, uniqueItems: true }),
    dependencies: Type.Optional(Type.Array(key, { maxItems: 20, uniqueItems: true })),
    referenceQuotes: Type.Optional(Type.Array(text, { maxItems: 3, uniqueItems: true })),
  }, { additionalProperties: false }), { minItems: 1, maxItems: 30 }),
}, { additionalProperties: false });
export type Draft = Static<typeof DraftSchema>;
export interface PlanningView {
  courseId: string;
  revision: number;
  input: LearningRequest;
  status: 'needs_clarification' | 'ready' | 'draft' | 'frozen';
  questions: Array<{ field: 'basis' | 'depth'; question: string }>;
}
export interface ProgressView {
  courseId: string; routeVersion?: number;
  status: 'not_ready' | 'learning' | 'completed';
  currentNodeId?: string; completedCount: number; verifiedCount: number; skippedCount: number; total: number;
}
export function passed(state?: NodeStateView): boolean {
  if (state?.advanced !== undefined) return state.advanced;
  return state?.mastery === '已验证' || state?.progress === '诊断通过' || state?.progress === '用户跳过';
}
export function progressOf(courseId: string, route: RouteView | undefined, states: NodeStateView[]): ProgressView {
  if (!route || route.status !== 'frozen') return { courseId, status: 'not_ready', completedCount: 0, verifiedCount: 0, skippedCount: 0, total: route?.nodes.length ?? 0 };
  const completed = route.nodes.filter((node) => passed(states.find((state) => state.nodeId === node.id)));
  const next = route.nodes.find((node) => !passed(states.find((state) => state.nodeId === node.id)));
  return { courseId, routeVersion: route.version, status: next ? 'learning' : 'completed', currentNodeId: next?.id, completedCount: completed.length,
    verifiedCount: route.nodes.filter((node) => states.find((state) => state.nodeId === node.id)?.mastery === '已验证').length,
    skippedCount: route.nodes.filter((node) => states.find((state) => state.nodeId === node.id)?.progress === '用户跳过').length, total: route.nodes.length };
}
