import { Type, type Static } from 'typebox';
import { ConceptDefinitionSchema, ConceptRelationSchema, validateConceptOrder, validateConcepts } from './concepts.ts';
import { Check } from 'typebox/value';
import { describeSchemaErrors } from './validation.ts';
import type { NodeDefinition } from './types.ts';
import { ApplicationError } from '../application/errors.ts';

const short = Type.String({ maxLength: 4000 });
export const CanvasSchema = Type.Object({
  title: short, goal: short, depth: short,
  concepts: Type.Optional(Type.Array(ConceptDefinitionSchema)),
  conceptRelations: Type.Optional(Type.Array(ConceptRelationSchema)),
  nodes: Type.Array(Type.Object({ id: Type.String({ minLength: 1, maxLength: 200 }), key: Type.Optional(Type.String()), title: short, goal: short,
    conceptIds: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { minItems: 1, maxItems: 5, uniqueItems: true })),
    criteria: Type.Array(short, { maxItems: 10 }), referenceQuotes: Type.Optional(Type.Array(short, { maxItems: 3 })) }, { additionalProperties: false }), { maxItems: 30 }),
  edges: Type.Array(Type.Object({ from: Type.String(), to: Type.String() }, { additionalProperties: false }), { maxItems: 60 }),
}, { additionalProperties: false });
export type Canvas = Static<typeof CanvasSchema>;
export function validateReferenceQuotes(node: { referenceQuotes?: string[] }, path: string, materials: string): void {
  for (const [index, quote] of (node.referenceQuotes ?? []).entries()) {
    if (!quote.trim() || !materials.includes(quote)) {
      throw new ApplicationError('INVALID_ROUTE', `${path}.referenceQuotes[${index}] 必须逐字来自 plan_learning 保存的 materials；无资料时请省略。`);
    }
  }
}

export function orderedNodes(value: unknown, materials = '', agentProposal = false): NodeDefinition[] {
  const fail = (message: string): never => { throw new ApplicationError('INVALID_ROUTE', message); };
  if (!Check(CanvasSchema, value)) throw new ApplicationError('INVALID_ROUTE', '路线格式错误：' + describeSchemaErrors(CanvasSchema, value));
  const { nodes, edges } = value;
  for (const field of ['title', 'goal', 'depth'] as const) {
    if (!value[field].trim()) fail(field + ' 不能为空。');
  }
  if (!nodes.length) fail('nodes 至少需要一个节点。');
  const byId = new Map<string, { node: Canvas['nodes'][number]; index: number }>();
  for (const [index, node] of nodes.entries()) {
    if (byId.has(node.id)) fail(`nodes[${index}].id 重复：${node.id}（首次位于 nodes[${byId.get(node.id)!.index}]）`);
    byId.set(node.id, { node, index });
  }
  const next = new Map<string, string>(), previous = new Set<string>();
  for (const [index, { from, to }] of edges.entries()) {
    if (!byId.has(from)) fail(`edges[${index}].from 引用了不存在的节点：${from}`);
    if (!byId.has(to)) fail(`edges[${index}].to 引用了不存在的节点：${to}`);
    if (from === to) fail(`edges[${index}] 构成自环：${from}`);
    if (next.has(from) || previous.has(to)) fail(`edges[${index}] 重复或造成分支：${from} → ${to}`);
    next.set(from, to);
    previous.add(to);
  }
  const starts = nodes.filter(node => !previous.has(node.id));
  if (starts.length !== 1) fail(`edges 未形成单链（断链或环）：找到 ${starts.length} 个起点，预期 1 个。`);
  const chain: Array<{ node: Canvas['nodes'][number]; index: number }> = [];
  const seen = new Set<string>();
  let id: string | undefined = starts[0].id;
  while (id !== undefined) {
    if (seen.has(id)) fail(`edges 存在环：节点 ${id}`);
    seen.add(id);
    chain.push(byId.get(id)!);
    id = next.get(id);
  }
  if (chain.length !== nodes.length) fail('edges 未形成单链（断链或环），未连接节点：' + nodes.filter(node => !seen.has(node.id)).map(node => node.id).join(', '));
  validateConcepts(value.concepts, value.conceptRelations, chain.flatMap(({ node }) => node.conceptIds ?? []));
  if (agentProposal) validateConceptOrder(chain.map(({ node }) => node), value.conceptRelations, true);
  return chain.map(({ node, index }, position) => {
    const path = `nodes[${index}] (${node.id})`;
    if (!node.title.trim()) fail(path + '.title 不能为空。');
    if (!node.goal.trim()) fail(path + '.goal 不能为空。');
    if (!node.criteria.length) fail(path + '.criteria 至少需要一项标准。');
    const criteria = new Set<string>();
    for (const [i, criterion] of node.criteria.entries()) {
      if (!criterion.trim() || criteria.has(criterion)) fail(`${path}.criteria[${i}] 为空或重复。`);
      criteria.add(criterion);
    }
    validateReferenceQuotes(node, path, materials);
    return { ...structuredClone(node), dependencies: position ? [chain[position - 1].node.id] : [] };
  });
}
export function insertNode(canvas: Canvas, node: Canvas['nodes'][number], from: string, to: string): Canvas {
  if (canvas.nodes.some(n=>n.id===node.id) || !canvas.edges.some(e=>e.from===from && e.to===to)) throw new ApplicationError('CONFLICT','插入目标不存在或节点重复。');
  return { ...canvas, nodes:[...canvas.nodes,node], edges:[...canvas.edges.filter(e=>e.from!==from || e.to!==to),{from,to:node.id},{from:node.id,to}] };
}
export function removeNode(canvas: Canvas, id: string): Canvas {
  const incoming=canvas.edges.filter(e=>e.to===id), outgoing=canvas.edges.filter(e=>e.from===id);
  return {...canvas, nodes:canvas.nodes.filter(n=>n.id!==id), edges:[...canvas.edges.filter(e=>e.from!==id && e.to!==id), ...(incoming.length===1 && outgoing.length===1 ? [{from:incoming[0].from,to:outgoing[0].to}] : [])]};
}
