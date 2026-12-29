import { Type, type Static } from 'typebox';
import { Check } from 'typebox/value';
import { ApplicationError } from '../application/errors.ts';
import { ConceptDefinitionSchema, ConceptRelationSchema } from './concepts.ts';
import { orderedNodes, type Canvas } from './route-editor.ts';
import type { RouteView } from './types.ts';
import { describeSchemaErrors } from './validation.ts';

const nonblank = (maxLength: number) => Type.String({ minLength: 1, maxLength, pattern: '\\S' });
const strict = { additionalProperties: false };

export const SuggestDetourSchema = Type.Object({
  severity: Type.Union([Type.Literal('blocking_prerequisite'), Type.Literal('node_overloaded')], { description: 'blocking_prerequisite=缺失整块前置基础；node_overloaded=当前节点塞入过多重度模块导致过载。' }),
  missingPrerequisites: Type.Array(Type.Object({
    name: Type.String({ minLength: 1, maxLength: 100, pattern: '\\S', description: '缺失的前置模块或核心主题名称。' }),
    whyNeeded: Type.String({ minLength: 1, maxLength: 300, pattern: '\\S', description: '为什么当前节点目标强依赖它。' }),
  }, strict), { minItems: 1, maxItems: 3, description: '导致无法推进的核心缺失先修列表（1~3 项）。' }),
  suggestedAction: Type.Union([Type.Literal('insert_prerequisite_node'), Type.Literal('split_current_node'), Type.Literal('both')], { description: 'insert_prerequisite_node=在当前节点前插入前置节；split_current_node=拆轻当前节；both=既插前置又拆轻当前节。' }),
  rationale: Type.String({ minLength: 1, maxLength: 600, pattern: '\\S', description: '给后台路线规划器看的客观诊断，说明为何 2~4 轮微补课无法消化。' }),
  studentSummary: Type.String({ minLength: 1, maxLength: 300, pattern: '\\S', description: '给学生看的一两句温和人话说明。' }),
}, strict);
export type SuggestDetourInput = Static<typeof SuggestDetourSchema>;

const nodeContent = {
  title: nonblank(160),
  goal: nonblank(600),
  criteria: Type.Array(nonblank(400), { minItems: 1, maxItems: 4 }),
  conceptIds: Type.Array(Type.String(), { maxItems: 3 }),
};
export const DetourPatchNodeSchema = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 120, pattern: '^[a-z0-9][a-z0-9_-]*$' }),
  ...nodeContent,
}, strict);
export const DetourPatchSchema = Type.Object({
  insertBeforeCurrent: Type.Array(DetourPatchNodeSchema, { maxItems: 2, description: '插入在当前节点之前的 0~2 个轻量前置基础节点（使用新 id）。' }),
  updatedCurrentNode: Type.Optional(Type.Object(nodeContent, { ...strict, description: '可选：拆轻当前节点后保留在原节点 ID 下的内容（不得丢弃原节点概念）。' })),
  insertAfterCurrent: Type.Optional(Type.Array(DetourPatchNodeSchema, { maxItems: 1, description: '可选：从当前节点拆出、排在当前节点之后的独立节点（最多 1 个）。' })),
  addedConcepts: Type.Array(ConceptDefinitionSchema, { maxItems: 4, description: '新增的原子概念定义（id 不可与已有概念重复；无概念图时填 []）。' }),
  addedRelations: Type.Array(ConceptRelationSchema, { maxItems: 8, description: '新增的概念关系边（不得与 existingRelations 概念对重复，requires 严禁倒挂；无概念图时填 []）。' }),
  summaryForStudent: Type.String({ minLength: 1, maxLength: 300, pattern: '\\S', description: '展示在一键确认横幅上的简短中文方案说明。' }),
}, strict);
export type DetourPatch = Static<typeof DetourPatchSchema>;

type AddedNode = { id: string; title: string; placement: 'before' | 'after' };

export interface DetourProposalRecord {
  id: string;
  courseId: string;
  teacherSessionId: string;
  nodeId: string;
  baseRouteVersion: number;
  diagnosis: SuggestDetourInput;
  status: 'preparing' | 'ready' | 'applied' | 'dismissed' | 'failed';
  proposalRevision?: number;
  detourStartNodeId?: string;
  summaryForStudent?: string;
  addedNodes?: AddedNode[];
  splitCurrentNode?: boolean;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export function validateSuggestDetour(input: unknown): SuggestDetourInput {
  if (!Check(SuggestDetourSchema, input)) {
    throw new ApplicationError('INVALID_INPUT', '偏航诊断格式错误：' + describeSchemaErrors(SuggestDetourSchema, input));
  }
  return input;
}

export function applyDetourPatch(baseRoute: RouteView, targetNodeId: string, input: unknown, materials = ''):
  { canvas: Canvas; detourStartNodeId?: string; addedNodes: AddedNode[]; splitCurrentNode: boolean } {
  const fail = (message: string): never => { throw new ApplicationError('INVALID_ROUTE', message); };
  if (!Check(DetourPatchSchema, input)) {
    throw new ApplicationError('INVALID_ROUTE', '偏航补丁格式错误：' + describeSchemaErrors(DetourPatchSchema, input));
  }
  const index = baseRoute.nodes.findIndex(node => node.id === targetNodeId);
  if (index < 0) fail('偏航目标节点不存在：' + targetNodeId);
  const { insertBeforeCurrent: before, insertAfterCurrent: after = [], updatedCurrentNode: update, addedConcepts, addedRelations } = input;
  const inserted = [...before, ...after];
  const nodeIds = new Set(baseRoute.nodes.map(node => node.id));
  for (const node of inserted) {
    if (nodeIds.has(node.id)) fail('偏航新增节点 ID 重复：' + node.id);
    nodeIds.add(node.id);
  }

  const canvasNodes = baseRoute.nodes.map(({ id, key, title, goal, criteria, referenceQuotes, conceptIds }) => ({
    id, title, goal, criteria, ...(key === undefined ? {} : { key }),
    ...(referenceQuotes ? { referenceQuotes } : {}), ...(conceptIds?.length ? { conceptIds } : {}),
  }));
  const current = canvasNodes[index];
  const hasConcepts = Boolean(baseRoute.concepts?.length);
  const { conceptIds: currentConcepts, ...currentContent } = current;
  const splitCurrentNode = Boolean(update && (update.title !== current.title || update.goal !== current.goal
    || JSON.stringify(update.criteria) !== JSON.stringify(current.criteria)
    || JSON.stringify(update.conceptIds) !== JSON.stringify(currentConcepts ?? [])));
  if (!inserted.length && !splitCurrentNode) fail('偏航补丁至少需要一项实际节点变更。');

  if (hasConcepts) {
    for (const node of inserted) {
      if (!node.conceptIds.length) fail('偏航新增节点缺少 conceptIds：' + node.id);
    }
    if (update && !update.conceptIds.length) fail('偏航更新的当前节点缺少 conceptIds：' + targetNodeId);
    const covered = new Set([...(update?.conceptIds ?? currentConcepts ?? []), ...inserted.flatMap(node => node.conceptIds)]);
    const missing = currentConcepts?.filter(id => !covered.has(id)) ?? [];
    if (missing.length) fail('偏航补丁丢弃了原节点概念：' + missing.join('、'));

    const existingPairs = new Set(baseRoute.conceptRelations?.map(({ from, to }) => JSON.stringify([from, to].sort())));
    for (const { from, to } of addedRelations) {
      if (existingPairs.has(JSON.stringify([from, to].sort()))) fail('新增概念关系与已有关系冲突：' + from + ' 与 ' + to);
    }
  } else if (addedConcepts.length || addedRelations.length) {
    fail('原路线未启用概念图，偏航补丁不能新增概念或概念关系。');
  }

  // Canvas represents an empty concept list by omitting the node field.
  const canvasNode = ({ conceptIds, ...node }: typeof inserted[number]) => ({
    ...node, ...(conceptIds.length ? { conceptIds } : {}),
  });
  const nodes = [
    ...canvasNodes.slice(0, index),
    ...before.map(canvasNode),
    update ? { ...currentContent, ...canvasNode({ id: targetNodeId, ...update }) } : current,
    ...after.map(canvasNode),
    ...canvasNodes.slice(index + 1),
  ];
  const canvas: Canvas = structuredClone({
    title: baseRoute.title ?? '学习路线',
    goal: baseRoute.goal ?? current.goal,
    depth: baseRoute.depth ?? '基础',
    ...(baseRoute.concepts ? { concepts: [...baseRoute.concepts, ...addedConcepts] } : {}),
    ...(baseRoute.conceptRelations || addedRelations.length ? { conceptRelations: [...baseRoute.conceptRelations ?? [], ...addedRelations] } : {}),
    nodes,
    edges: nodes.slice(1).map((node, i) => ({ from: nodes[i].id, to: node.id })),
  });
  // Agent proposals validate both concept definitions and prerequisite order.
  orderedNodes(canvas, materials, true);
  return {
    canvas,
    detourStartNodeId: before[0]?.id,
    addedNodes: [
      ...before.map(({ id, title }) => ({ id, title, placement: 'before' as const })),
      ...after.map(({ id, title }) => ({ id, title, placement: 'after' as const })),
    ],
    splitCurrentNode,
  };
}
