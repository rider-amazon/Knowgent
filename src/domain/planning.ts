import { Type, type Static } from 'typebox';
import { Check } from 'typebox/value';
import { ApplicationError } from '../application/errors.ts';
import { describeSchemaErrors } from './validation.ts';
import { validateReferenceQuotes } from './route-editor.ts';
import { ConceptDefinitionSchema, ConceptRelationSchema, validateConcepts, validateConceptOrder } from './concepts.ts';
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
export function validateDraft(value: unknown, materials: string, agentProposal = false): Draft {
  if (!Check(DraftSchema, value)) throw new ApplicationError('INVALID_ROUTE', '路线草案格式错误：' + describeSchemaErrors(DraftSchema, value));
  const seen = new Set<string>();
  for (const [index, node] of value.nodes.entries()) {
    const path = `nodes[${index}] (${node.key})`;
    if (seen.has(node.key)) throw new ApplicationError('INVALID_ROUTE', path + '.key 重复。');
    for (const [i, dependency] of (node.dependencies ?? []).entries()) {
      if (!seen.has(dependency)) throw new ApplicationError('INVALID_ROUTE', `${path}.dependencies[${i}] 必须指向前序节点：${dependency}`);
    }
    if (agentProposal) {
      const previous = value.nodes[index - 1]?.key;
      const dependencies = node.dependencies ?? [];
      if (dependencies.length !== (previous ? 1 : 0) || (previous && dependencies[0] !== previous)) {
        throw new ApplicationError('INVALID_ROUTE', path + '.dependencies 无法形成单链，' + (previous ? '唯一依赖应为上一节点 ' + previous : '首节点不应有依赖') + '。');
      }
    }
    validateReferenceQuotes(node, path, materials);
    seen.add(node.key);
  }
  validateConcepts(value.concepts, value.conceptRelations, value.nodes.flatMap(node => node.conceptIds ?? []));
  if (agentProposal) validateConceptOrder(value.nodes, value.conceptRelations, true);
  return value;
}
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
  return state?.status === '已完成' || state?.status === '已跳过';
}
export function progressOf(courseId: string, route: RouteView | undefined, states: NodeStateView[]): ProgressView {
  if (!route || route.status !== 'frozen') return { courseId, status: 'not_ready', completedCount: 0, verifiedCount: 0, skippedCount: 0, total: route?.nodes.length ?? 0 };
  const completed = route.nodes.filter((node) => passed(states.find((state) => state.nodeId === node.id)));
  const next = route.nodes.find((node) => !passed(states.find((state) => state.nodeId === node.id)));
  return { courseId, routeVersion: route.version, status: next ? 'learning' : 'completed', currentNodeId: next?.id, completedCount: completed.length,
    verifiedCount: route.nodes.filter((node) => states.find((state) => state.nodeId === node.id)?.status === '已完成').length,
    skippedCount: route.nodes.filter((node) => states.find((state) => state.nodeId === node.id)?.status === '已跳过').length, total: route.nodes.length };
}
