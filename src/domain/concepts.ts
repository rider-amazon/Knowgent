import { Type, type Static } from 'typebox';
import { Check } from 'typebox/value';
import { ApplicationError } from '../application/errors.ts';
import type { NodeDefinition, NodeStateView, RouteView } from './types.ts';
import type { TeachingReport } from './reports.ts';

const text = Type.String({ minLength: 1, maxLength: 4000, pattern: '\\S' });
const id = Type.String({ minLength: 1, maxLength: 200, pattern: '\\S' });
export const ConceptDefinitionSchema = Type.Object({ id, name: text, scopeNote: text }, { additionalProperties: false });
export type ConceptDefinition = Static<typeof ConceptDefinitionSchema>;
export const ConceptRelationTypeSchema = Type.Union([Type.Literal('requires'), Type.Literal('extends'), Type.Literal('contrasts')]);
export type ConceptRelationType = Static<typeof ConceptRelationTypeSchema>;
export const ConceptRelationSchema = Type.Object({ from: id, to: id, type: ConceptRelationTypeSchema }, { additionalProperties: false });
export type ConceptRelation = Static<typeof ConceptRelationSchema>;
export const ConceptOutcomeSchema = Type.Union([Type.Literal('solid'), Type.Literal('fragile'), Type.Literal('regressed'), Type.Literal('not_tested')]);
export type ConceptOutcome = Static<typeof ConceptOutcomeSchema>;
const evidence = Type.Array(Type.Object({ entryId: id, quote: text }, { additionalProperties: false }), { minItems: 1, maxItems: 10 });
export const ConceptAssessmentSchema = Type.Object({ conceptId: id, outcome: ConceptOutcomeSchema, note: text, evidence }, { additionalProperties: false });
export type ConceptAssessment = Static<typeof ConceptAssessmentSchema>;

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
}

/** Creation time orders reports: the existing model has no mergedAt.
 * not_tested preserves previous observations.
 */
export function projectKnownSet(route: RouteView, states: readonly NodeStateView[], mergedReports: readonly TeachingReport[]): KnownSetEntry[] {
  const reports = mergedReports.filter(report => report.status === 'merged' && report.courseId === route.courseId)
    .slice().sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  return (route.concepts ?? []).map(concept => {
    const result: KnownSetEntry = { conceptId: concept.id, status: 'unseen', evidenceRefs: [] };
    for (const report of reports) {
      const assessments = report.payload.conceptAssessments?.filter(item => item.conceptId === concept.id) ?? [];
      if (!assessments.length) continue;
      result.evidenceRefs.push({ nodeId: report.nodeId, reportId: report.id, routeVersion: report.routeVersion });
      for (const assessment of assessments) {
        if (assessment.outcome !== 'not_tested') result.status = assessment.outcome;
      }
    }
    if (!result.evidenceRefs.length && route.nodes.some(node => node.conceptIds?.includes(concept.id)
      && states.some(state => state.nodeId === node.id && state.progress === '用户跳过'))) result.status = 'skipped';
    return result;
  });
}

/** 交通路口原则：只诊断拥堵，不阻止保存；requires 从当前概念指向先修。 */
export function granularityWarnings(nodes: readonly Pick<NodeDefinition, 'title' | 'criteria' | 'conceptIds'>[], conceptRelations: readonly ConceptRelation[] = []): string[] {
  return nodes.flatMap((node, index) => {
    const ids = new Set(node.conceptIds ?? []);
    const prerequisites = new Set(conceptRelations.filter(r => r.type === 'requires' && ids.has(r.from) && !ids.has(r.to)).map(r => r.to));
    const reasons = [
      (node.conceptIds?.length ?? 0) > 3 ? '核心概念超过 3 个' : '',
      node.criteria.length > 4 ? '完成标准超过 4 条' : '',
      prerequisites.size > 3 ? '外部直接先修概念超过 3 个（去重后）' : '',
    ].filter(Boolean);
    return reasons.length ? ['节点「' + (node.title || String(index + 1)) + '」存在认知拥堵：' + reasons.join('；') + '。建议拆成更细的连续节点。'] : [];
  });
}
