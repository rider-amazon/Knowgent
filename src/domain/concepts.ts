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
export const ConceptFactsSchema = Type.Object({
  tested: Type.Boolean({ description: '本节是否有针对该概念的真实学生作答（仅自述已懂、拒答或只听讲解均为 false）。' }),
  answeredCorrectly: Type.Boolean({ description: '针对该概念的最终学生作答是否正确；tested 为 false 时必须为 false。' }),
  neededScaffolding: Type.Boolean({ description: '作答过程是否依赖教师提示、纠错示范或对照刚给出的公式/速查表才答对。' }),
  independentTransferPassed: Type.Boolean({ description: '是否在无提示、无刚给对照表的情况下，独立答对了至少 1 道新变体或迁移题并给出正确机制依据。' }),
  hasResidualConfusion: Type.Boolean({ description: '本节后半程或收尾阶段，学生是否仍对该概念存在核心混淆或提出基础疑问。' }),
  priorConceptRegressed: Type.Boolean({ description: '若该概念为前置已学概念，本节迁移应用时是否出现明显遗忘或根本性误用；本节新学概念填 false。' }),
}, { additionalProperties: false });
export type ConceptFacts = Static<typeof ConceptFactsSchema>;

export function deriveConceptOutcome(facts: ConceptFacts): ConceptOutcome {
  if (!facts.tested) return 'not_tested';
  if (facts.priorConceptRegressed && (!facts.answeredCorrectly || !facts.independentTransferPassed)) return 'regressed';
  if (!facts.answeredCorrectly) return 'fragile';
  if (facts.hasResidualConfusion) return 'fragile';
  if (facts.neededScaffolding && !facts.independentTransferPassed) return 'fragile';
  if (!facts.independentTransferPassed) return 'fragile';
  return 'solid';
}

const evidence = Type.Array(Type.Object({ entryId: id, quote: text }, { additionalProperties: false }), { maxItems: 10 });
export const ConceptSubmissionSchema = Type.Object({ conceptId: id, facts: ConceptFactsSchema, note: text, evidence }, { additionalProperties: false });
export const ConceptAssessmentSchema = Type.Object({
  conceptId: id, outcome: ConceptOutcomeSchema, note: text, evidence, facts: Type.Optional(ConceptFactsSchema),
}, { additionalProperties: false });
export type ConceptAssessment = Static<typeof ConceptAssessmentSchema>;

export const ProposedConceptRelationDirectionSchema = Type.Union([
  Type.Literal('target_requires_new'),
  Type.Literal('new_requires_target'),
  Type.Literal('extends_target'),
  Type.Literal('contrasts_with_target'),
], {
  description: 'target_requires_new=本节已有概念依赖该新前置概念；new_requires_target=新概念依赖已有概念；extends_target=新概念延伸已有概念；contrasts_with_target=新概念与已有概念易混对比。',
});
export const ProposedConceptRelationSchema = Type.Object({
  targetConceptId: Type.String({ minLength: 1, maxLength: 200, pattern: '\\S', description: '已有概念 id（仅限当前或前序节点已存在的概念，严禁指向未来节点或提案自身；target_requires_new 仅限当前节点概念）。' }),
  direction: ProposedConceptRelationDirectionSchema,
}, { additionalProperties: false });
export type ProposedConceptRelation = Static<typeof ProposedConceptRelationSchema>;

export const ProposedConceptSubmissionSchema = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 120, pattern: '^[a-z0-9][a-z0-9_-]*$' }),
  name: Type.String({ minLength: 1, maxLength: 120, pattern: '\\S' }),
  scopeNote: Type.String({ minLength: 1, maxLength: 400, pattern: '\\S' }),
  relations: Type.Array(ProposedConceptRelationSchema, { minItems: 1, maxItems: 3 }),
  reason: Type.String({ minLength: 1, maxLength: 400, pattern: '\\S', description: '说明为何值得纳入 Knownset 长期追踪。' }),
  facts: Type.Object(ConceptFactsSchema.properties, {
    additionalProperties: false,
    description: '新补录概念必须已实际检验（tested: true），此前未在 Knownset 中记录（priorConceptRegressed: false）。',
  }),
  note: text,
  evidence: Type.Array(evidence.items, { minItems: 1, maxItems: 10, description: '本会话原始学生作答引文。' }),
}, { additionalProperties: false });
export type ProposedConceptSubmission = Static<typeof ProposedConceptSubmissionSchema>;
export const ProposedConceptRecordSchema = Type.Object({
  ...ProposedConceptSubmissionSchema.properties,
  outcome: Type.Optional(ConceptOutcomeSchema),
}, { additionalProperties: false });
export type ProposedConceptRecord = Static<typeof ProposedConceptRecordSchema>;

export function proposedRelationToEdge(newConceptId: string, rel: ProposedConceptRelation): ConceptRelation {
  switch (rel.direction) {
    case 'target_requires_new': return { from: rel.targetConceptId, to: newConceptId, type: 'requires' };
    case 'new_requires_target': return { from: newConceptId, to: rel.targetConceptId, type: 'requires' };
    case 'extends_target': return { from: newConceptId, to: rel.targetConceptId, type: 'extends' };
    case 'contrasts_with_target': return { from: newConceptId, to: rel.targetConceptId, type: 'contrasts' };
  }
}

export function validateProposedConcept(proposal: ProposedConceptSubmission, index: number): void {
  const path = `proposedConcepts[${index}] (${proposal.id})`;
  if (!proposal.facts.tested) throw new Error(`${path}.facts.tested 必须填 true，只有实际检验过的概念才能提议补录。`);
  if (proposal.facts.priorConceptRegressed) {
    throw new Error(`${path}.facts.priorConceptRegressed 必须填 false，新补录概念此前未在 Knownset 中记录。`);
  }
  const targets = new Set<string>();
  for (const [position, { targetConceptId }] of proposal.relations.entries()) {
    const field = `${path}.relations[${position}].targetConceptId`;
    if (targetConceptId === proposal.id) throw new Error(`${field} 不能指向提案自身（自环）。`);
    if (targets.has(targetConceptId)) throw new Error(`${field} 重复指向同一个概念：${targetConceptId}`);
    targets.add(targetConceptId);
  }
}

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
  const seenPairs = new Map<string, ConceptRelation['type']>();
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
    const pairKey = [relation.from, relation.to].sort().join('\0');
    const prev = seenPairs.get(pairKey);
    if (prev) {
      throw new ApplicationError('INVALID_ROUTE', `同一对概念之间只允许一条主关系：${relation.from} 与 ${relation.to} 同时存在 ${prev} 和 ${relation.type}（已有 requires 时勿再叠 contrasts，请将 contrasts 留给非直接先修的易混概念）。`);
    }
    seenPairs.set(pairKey, relation.type);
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
      && states.some(state => state.nodeId === node.id && state.status === '已跳过'))) result.status = 'skipped';
    return result;
  });
}

/** 检查 requires 先修关系是否存在时间倒挂：A requires B 时，B 首次出现的节点不能晚于 A 首次出现的节点。 */
export function validateConceptOrder(nodes: readonly Pick<NodeDefinition, 'title' | 'conceptIds'>[], relations: readonly ConceptRelation[] = [], requireAssignedPrerequisites = false): void {
  const firstIndex = new Map<string, number>();
  nodes.forEach((node, index) => {
    for (const cid of node.conceptIds ?? []) if (!firstIndex.has(cid)) firstIndex.set(cid, index);
  });
  const violations: string[] = [];
  for (const [index, r] of relations.entries()) {
    if (r.type !== 'requires') continue;
    const fromAt = firstIndex.get(r.from), toAt = firstIndex.get(r.to);
    if (requireAssignedPrerequisites && toAt === undefined) {
      throw new ApplicationError('INVALID_ROUTE', `conceptRelations[${index}].to 先修概念 ${r.to} 未分配到任何节点（${r.from} requires ${r.to}）。`);
    }
    if (fromAt !== undefined && toAt !== undefined && toAt > fromAt) {
      violations.push(`${r.from}（首次出现于第 ${fromAt + 1} 节）依赖 ${r.to}（首次出现于第 ${toAt + 1} 节）`);
    }
  }
  if (violations.length === 1) {
    throw new ApplicationError('INVALID_ROUTE', `概念先修时间倒挂：${violations[0]}，请调整节点顺序或修正 conceptIds/conceptRelations。`);
  }
  if (violations.length > 1) {
    throw new ApplicationError('INVALID_ROUTE', `概念先修时间倒挂（共 ${violations.length} 处，请一次性全部修正后再提交）：\n- ${violations.join('\n- ')}`);
  }
}

/** 交通路口原则：只诊断拥堵与先修倒挂，不阻止保存；requires 从当前概念指向先修。 */
export function granularityWarnings(nodes: readonly Pick<NodeDefinition, 'title' | 'criteria' | 'conceptIds'>[], conceptRelations: readonly ConceptRelation[] = []): string[] {
  const firstIndex = new Map<string, number>();
  nodes.forEach((node, index) => {
    for (const cid of node.conceptIds ?? []) if (!firstIndex.has(cid)) firstIndex.set(cid, index);
  });
  return nodes.flatMap((node, index) => {
    const ids = new Set(node.conceptIds ?? []);
    const prerequisites = new Set(conceptRelations.filter(r => r.type === 'requires' && ids.has(r.from) && !ids.has(r.to)).map(r => r.to));
    const forwardReqs = [...prerequisites].filter(prereqId => (firstIndex.get(prereqId) ?? -1) > index);
    const reasons = [
      (node.conceptIds?.length ?? 0) > 3 ? '核心概念超过 3 个' : '',
      node.criteria.length > 4 ? '完成标准超过 4 条' : '',
      prerequisites.size > 3 ? '外部直接先修概念超过 3 个（去重后）' : '',
      forwardReqs.length ? `先修概念（${forwardReqs.join('、')}）首次出现在后续节点，存在时间倒挂` : '',
    ].filter(Boolean);
    return reasons.length ? ['节点「' + (node.title || String(index + 1)) + '」存在认知拥堵或顺序问题：' + reasons.join('；') + '。建议拆成更细的连续节点或调整顺序。'] : [];
  });
}
