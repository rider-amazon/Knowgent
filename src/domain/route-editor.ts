import { Type, type Static } from 'typebox';
import { ConceptDefinitionSchema, ConceptRelationSchema, validateConcepts } from './concepts.ts';
import { Check } from 'typebox/value';
import type { NodeDefinition } from './types.ts';
import { ApplicationError } from '../application/errors.ts';

const short = Type.String({ maxLength: 4000 });
export const CanvasSchema = Type.Object({
  title: short, goal: short, depth: short,
  concepts: Type.Optional(Type.Array(ConceptDefinitionSchema)),
  conceptRelations: Type.Optional(Type.Array(ConceptRelationSchema)),
  nodes: Type.Array(Type.Object({ id: Type.String({ minLength: 1, maxLength: 200 }), title: short, goal: short,
    conceptIds: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { minItems: 1, maxItems: 5, uniqueItems: true })),
    criteria: Type.Array(short, { maxItems: 10 }), referenceQuotes: Type.Optional(Type.Array(short, { maxItems: 3 })) }, { additionalProperties: false }), { maxItems: 30 }),
  edges: Type.Array(Type.Object({ from: Type.String(), to: Type.String() }, { additionalProperties: false }), { maxItems: 60 }),
}, { additionalProperties: false });
export type Canvas = Static<typeof CanvasSchema>;
export function orderedNodes(value: unknown, materials = ''): NodeDefinition[] {
  if (!Check(CanvasSchema, value)) throw new ApplicationError('INVALID_ROUTE', '路线编辑数据格式不正确。');
  const { nodes, edges } = value;
  validateConcepts(value.concepts, value.conceptRelations, nodes.flatMap(node => node.conceptIds ?? []));
  const fail = () => { throw new ApplicationError('INVALID_ROUTE', '确认需要完整的单链、唯一节点及非空目标与标准，引用必须来自已提供的材料。'); };
  if (!value.title.trim() || !value.goal.trim() || !value.depth.trim() || !nodes.length || edges.length !== nodes.length-1) fail();
  const byId = new Map(nodes.map(n => [n.id,n]));
  if (byId.size !== nodes.length) fail();
  const next = new Map<string,string>(), previous = new Set<string>();
  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to) || e.from===e.to || next.has(e.from) || previous.has(e.to)) fail();
    next.set(e.from,e.to); previous.add(e.to);
  }
  const starts = nodes.filter(n => !previous.has(n.id));
  if (starts.length !== 1) fail();
  const result: NodeDefinition[] = [], seen = new Set<string>();
  let id: string | undefined = starts[0].id;
  while (id) {
    if (seen.has(id)) fail();
    seen.add(id); const n = byId.get(id)!;
    if (!n.title.trim() || !n.goal.trim() || !n.criteria.length || n.criteria.some(c=>!c.trim()) || new Set(n.criteria).size !== n.criteria.length || n.referenceQuotes?.some(q=>!q.trim() || !materials.includes(q))) fail();
    result.push({ ...structuredClone(n), dependencies: result.length ? [result.at(-1)!.id] : [] });
    id = next.get(id);
  }
  if (result.length !== nodes.length) fail();
  return result;
}
export function insertNode(canvas: Canvas, node: Canvas['nodes'][number], from: string, to: string): Canvas {
  if (canvas.nodes.some(n=>n.id===node.id) || !canvas.edges.some(e=>e.from===from && e.to===to)) throw new ApplicationError('CONFLICT','插入目标不存在或节点重复。');
  return { ...canvas, nodes:[...canvas.nodes,node], edges:[...canvas.edges.filter(e=>e.from!==from || e.to!==to),{from,to:node.id},{from:node.id,to}] };
}
export function removeNode(canvas: Canvas, id: string): Canvas {
  const incoming=canvas.edges.filter(e=>e.to===id), outgoing=canvas.edges.filter(e=>e.from===id);
  return {...canvas, nodes:canvas.nodes.filter(n=>n.id!==id), edges:[...canvas.edges.filter(e=>e.from!==id && e.to!==id), ...(incoming.length===1 && outgoing.length===1 ? [{from:incoming[0].from,to:outgoing[0].to}] : [])]};
}
