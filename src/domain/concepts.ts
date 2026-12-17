import { Type, type Static } from 'typebox';
import { Check } from 'typebox/value';
import { ApplicationError } from '../application/errors.ts';
import type { NodeStateView, RouteView } from './types.ts';
import type { TeachingReport } from './reports.ts';

const text = Type.String({ minLength: 1, maxLength: 4000, pattern: '\\S' });
const id = Type.String({ minLength: 1, maxLength: 200, pattern: '\\S' });
export const ConceptDefinitionSchema = Type.Object({ id, name: text, scopeNote: text }, { additionalProperties: false });
export type ConceptDefinition = Static<typeof ConceptDefinitionSchema>;
export const ConceptRelationTypeSchema = Type.Union([Type.Literal('requires'), Type.Literal('extends'), Type.Literal('contrasts')]);
export type ConceptRelationType = Static<typeof ConceptRelationTypeSchema>;
export const ConceptRelationSchema = Type.Object({ from: id, to: id, type: ConceptRelationTypeSchema }, { additionalProperties: false });
export type ConceptRelation = Static<typeof ConceptRelationSchema>;
export const TeachingActionSchema = Type.Union([Type.Literal('direct_rule'), Type.Literal('trace_state'), Type.Literal('counterexample'), Type.Literal('contrast')]);
export type TeachingAction = Static<typeof TeachingActionSchema>;
export const ConceptOutcomeSchema = Type.Union([Type.Literal('solid'), Type.Literal('fragile'), Type.Literal('regressed'), Type.Literal('not_tested')]);
export type ConceptOutcome = Static<typeof ConceptOutcomeSchema>;
const evidence = Type.Array(Type.Object({ entryId: id, quote: text }, { additionalProperties: false }), { minItems: 1, maxItems: 10 });
export const ConceptAssessmentSchema = Type.Object({ conceptId: id, outcome: ConceptOutcomeSchema, note: text, evidence }, { additionalProperties: false });
export type ConceptAssessment = Static<typeof ConceptAssessmentSchema>;
export const CausalTripleSchema = Type.Object({ conceptId: id, beforeWrongRule: text, beforeEvidence: evidence, effectiveAction: TeachingActionSchema, afterVerifiedEvidence: evidence }, { additionalProperties: false });
export type CausalTriple = Static<typeof CausalTripleSchema>;

export function validateConcepts(concepts: readonly ConceptDefinition[] = [], relations: readonly ConceptRelation[] = [], nodeConceptIds: readonly string[] = []): void {
  if (!Check(Type.Array(ConceptDefinitionSchema), concepts) || !Check(Type.Array(ConceptRelationSchema), relations)) {
    throw new ApplicationError('INVALID_ROUTE', '概念定义或概念关系格式无效（需包含非空 id/name/scopeNote 与合法关系类型）。');
  }
  const ids = new Set<string>();
  for (const concept of concepts) {
    if (ids.has(concept.id)) throw new ApplicationError('INVALID_ROUTE', `概念定义存在重复 id：${concept.id}`);
    ids.add(concept.id);
  }
  const missingNodeConcept = nodeConceptIds.find(value => !ids.has(value));
  if (missingNodeConcept) {
    throw new ApplicationError('INVALID_ROUTE', `节点 conceptIds 引用了未定义的概念 id：${missingNodeConcept}（请只引用 concepts 中定义的 id）。`);
  }
  for (const relation of relations) {
    if (relation.from === relation.to) {
      throw new ApplicationError('INVALID_ROUTE', `概念关系不能自环：${relation.from} -> ${relation.to}`);
    }
    if (!ids.has(relation.from)) {
      throw new ApplicationError('INVALID_ROUTE', `概念关系 from 引用了未定义的概念 id：${relation.from}（请勿填入节点 id，只引用 concepts 中的 id）。`);
    }
    if (!ids.has(relation.to)) {
      throw new ApplicationError('INVALID_ROUTE', `概念关系 to 引用了未定义的概念 id：${relation.to}（请勿填入节点 id，只引用 concepts 中的 id）。`);
    }
  }
}

export interface KnownSetEntry {
  conceptId: string;
  status: 'unseen' | 'solid' | 'fragile' | 'regressed' | 'skipped';
  evidenceRefs: Array<{ nodeId: string; reportId: string; routeVersion: number }>;
  priorCausalTriple?: CausalTriple;
}

/** Creation time orders reports: the existing model has no mergedAt.
 * not_tested preserves previous observations; causal triples alone do not grant mastery.
 */
export function projectKnownSet(route: RouteView, states: readonly NodeStateView[], mergedReports: readonly TeachingReport[]): KnownSetEntry[] {
  const reports = mergedReports.filter(report => report.status === 'merged' && report.courseId === route.courseId)
    .slice().sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  return (route.concepts ?? []).map(concept => {
    const result: KnownSetEntry = { conceptId: concept.id, status: 'unseen', evidenceRefs: [] };
    for (const report of reports) {
      const assessments = report.payload.conceptAssessments?.filter(item => item.conceptId === concept.id) ?? [];
      const triples = report.payload.causalTriples?.filter(item => item.conceptId === concept.id) ?? [];
      if (!assessments.length && !triples.length) continue;
      result.evidenceRefs.push({ nodeId: report.nodeId, reportId: report.id, routeVersion: report.routeVersion });
      for (const assessment of assessments) {
        if (assessment.outcome !== 'not_tested') result.status = assessment.outcome;
      }
      if (triples.length) result.priorCausalTriple = structuredClone(triples.at(-1)!);
    }
    if (!result.evidenceRefs.length && route.nodes.some(node => node.conceptIds?.includes(concept.id)
      && states.some(state => state.nodeId === node.id && state.progress === '用户跳过'))) result.status = 'skipped';
    return result;
  });
}
