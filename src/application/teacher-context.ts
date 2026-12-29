import { createHash } from 'node:crypto';
import type { CourseReader } from './contracts.ts';
import type { TeachingReport } from '../domain/reports.ts';
import type { CourseView, RouteView, NodeStateView } from '../domain/types.ts';
import { passed } from '../domain/planning.ts';
import { ApplicationError } from './errors.ts';
import { projectKnownSet, type ConceptDefinition, type ConceptRelationType, type KnownSetEntry } from '../domain/concepts.ts';

export interface ConceptProjection {
  currentConcepts: ConceptDefinition[];
  knownAnchors: Array<{ conceptId: string; name: string; status: KnownSetEntry['status']; relation: ConceptRelationType | 'shared'; sourceNodeId: string; note?: string }>;
  otherFragileConcepts?: Array<{ conceptId: string; name: string; status: 'fragile' | 'regressed'; sourceNodeId: string; note?: string }>;
  futureBoundary: Array<{ conceptId: string; name: string; nodeId: string; status: 'unseen' }>;
}

const MAX_OTHER_FRAGILE_CONCEPTS = 6;

export function localConceptProjection(route: RouteView, states: NodeStateView[], reports: TeachingReport[], index: number): ConceptProjection {
  const definitions = route.concepts ?? [];
  const currentIds = new Set(route.nodes[index].conceptIds ?? []);
  const relations = route.conceptRelations ?? [];
  const prerequisites = relations.filter(relation => relation.type === 'requires');
  const directLinkedIds = new Set<string>();
  for (const relation of relations) {
    if (currentIds.has(relation.from) && !currentIds.has(relation.to)) directLinkedIds.add(relation.to);
    if (currentIds.has(relation.to) && !currentIds.has(relation.from)) directLinkedIds.add(relation.from);
  }
  const secondHopPrerequisites = new Set(prerequisites.filter(relation => directLinkedIds.has(relation.from)).map(relation => relation.to));
  const previous = route.nodes.slice(0, index);
  const previousIndex = new Map(previous.map((node, i) => [node.id, i]));
  reports = reports.filter(report => report.status === 'merged' && report.courseId === route.courseId && previous.some(node => node.id === report.nodeId));
  const sortedAssessments = reports.slice().sort((a,b) => Date.parse(a.createdAt)-Date.parse(b.createdAt)).flatMap(r => r.payload.conceptAssessments ?? []);
  const encountered = new Set([...previous.flatMap(node => node.conceptIds ?? []), ...currentIds]);
  const known = projectKnownSet(route, states, reports);
  const knownAnchors: ConceptProjection['knownAnchors'] = [];
  const otherFragileCandidates: Array<{ recency: number; item: NonNullable<ConceptProjection['otherFragileConcepts']>[number] }> = [];
  for (const concept of definitions) {
    const source = previous.findLast(node => node.conceptIds?.includes(concept.id));
    if (!source) continue;
    const types = new Set<ConceptProjection['knownAnchors'][number]['relation']>();
    if (currentIds.has(concept.id)) {
      types.add('shared');
    } else {
      for (const relation of relations) {
        if ((relation.from === concept.id && currentIds.has(relation.to)) || (relation.to === concept.id && currentIds.has(relation.from))) {
          types.add(relation.type);
        }
      }
      if (secondHopPrerequisites.has(concept.id)) types.add('requires');
    }
    const entry = known.find(item => item.conceptId === concept.id)!;
    const assessment = sortedAssessments.findLast(a => a.conceptId === concept.id && a.outcome !== 'not_tested');
    const sourceNodeId = entry.evidenceRefs.at(-1)?.nodeId ?? source.id;
    if (types.size) {
      for (const relation of types) knownAnchors.push({ conceptId: concept.id, name: concept.name, status: entry.status, relation, sourceNodeId,
        ...(assessment ? { note: assessment.note } : {}) });
    } else if (entry.status === 'fragile' || entry.status === 'regressed') {
      otherFragileCandidates.push({
        recency: previousIndex.get(sourceNodeId) ?? previousIndex.get(source.id) ?? -1,
        item: { conceptId: concept.id, name: concept.name, status: entry.status, sourceNodeId, ...(assessment ? { note: assessment.note } : {}) },
      });
    }
  }
  const otherFragileConcepts = otherFragileCandidates
    .sort((a, b) => b.recency - a.recency)
    .slice(0, MAX_OTHER_FRAGILE_CONCEPTS)
    .map(entry => entry.item);
  const futureBoundary: ConceptProjection['futureBoundary'] = [];
  for (const node of route.nodes.slice(index + 1)) for (const id of node.conceptIds ?? []) {
    const definition = definitions.find(c => c.id === id);
    if (!encountered.has(id) && definition) { futureBoundary.push({ conceptId: id, name: definition.name, nodeId: node.id, status: 'unseen' }); encountered.add(id); }
  }
  return structuredClone({
    currentConcepts: definitions.filter(c => currentIds.has(c.id)),
    knownAnchors,
    ...(otherFragileConcepts.length ? { otherFragileConcepts } : {}),
    futureBoundary,
  });
}

export function prepareTeacher(course:CourseView,route:RouteView|undefined,states:NodeStateView[],reports:TeachingReport[],nodeId:string,basis='',reader?:CourseReader){
  if(!route||route.status!=='frozen')throw new ApplicationError('ROUTE_NOT_FROZEN','请先确认路线。');
  const index=route.nodes.findIndex(n=>n.id===nodeId);
  if(index<0)throw new ApplicationError('NOT_FOUND','节点不存在。');
  const predecessors=route.nodes.slice(0,index).map(node=>({node,state:states.find(s=>s.nodeId===node.id),reports:reports.filter(r=>r.courseId===course.id&&r.nodeId===node.id&&r.status==='merged').flatMap(report=>{
    const old=report.routeVersion===route.version?node:reader?.routeAtVersion?.(course.id,report.routeVersion)?.nodes.find(n=>n.id===node.id);
    return old?[{report,criteria:old.criteria,warning:old.goal!==node.goal||JSON.stringify(old.criteria)!==JSON.stringify(node.criteria)?'报告依据的目标或标准与当前节点不同，仅作历史参考。':report.routeVersion!==route.version?'来自旧路线版本；不会覆盖当前学习状态。':''}]:[];
  })}));
  if(predecessors.some(p=>!passed(p.state)))throw new ApplicationError('PREREQUISITE_NOT_MET','前序节点尚未通过或明确跳过。');
  const value={courseId:course.id,routeVersion:route.version,course:{goal:course.goal,basis,depth:course.depth},node:route.nodes[index],state:states.find(s=>s.nodeId===nodeId),predecessors,
    ...(route.concepts?.length ? { conceptBasis: { route: structuredClone(route), states: structuredClone(states), index } } : {})};
  return {...value,fingerprint:createHash('sha256').update(JSON.stringify(value)).digest('hex')};
}
export type TeacherPreparation=ReturnType<typeof prepareTeacher>;
export type TeacherSelection={fingerprint:string;reports:Record<string,string|null>};
export function selectTeacherContext(prepared:TeacherPreparation,selection?:TeacherSelection){
  if(selection&&selection.fingerprint!==prepared.fingerprint)throw new ApplicationError('CONFLICT','路线、状态或报告已变化，请重新确认教学资料。');
  if(!selection&&prepared.predecessors.some(p=>p.reports.length))throw new ApplicationError('INVALID_INPUT','请先选择前序节点的有效报告并确认创建。');
  const selected=prepared.predecessors.map(p=>{
    const id=selection?.reports[p.node.id];
    if(selection&&!Object.hasOwn(selection.reports,p.node.id))throw new ApplicationError('INVALID_INPUT','请逐项选择有效报告或确认报告空缺。');
    const candidate=p.reports.find(r=>r.report.id===id);
    if((p.reports.length&&!candidate)||(!p.reports.length&&id!=null))throw new ApplicationError('INVALID_INPUT','有效报告不属于该节点或不再符合条件。');
    return {p,candidate};
  });
  if(selection&&Object.keys(selection.reports).some(id=>!prepared.predecessors.some(p=>p.node.id===id)))throw new ApplicationError('INVALID_INPUT','报告选择包含范围外节点。');
  return {
    ...(prepared.conceptBasis ? { conceptProjection: localConceptProjection(prepared.conceptBasis.route, prepared.conceptBasis.states, selected.flatMap(({candidate}) => candidate ? [candidate.report] : []), prepared.conceptBasis.index) } : {}),
    previousLearning:selected.map(({p,candidate:c})=>({nodeId:p.node.id,title:p.node.title,goal:p.node.goal,criteria:p.node.criteria,currentState:p.state,
      completion:c?{reportId:c.report.id,routeVersion:c.report.routeVersion,criteria:c.criteria,activityCompleted:c.report.payload.activityCompleted,summary:c.report.payload.completionSummary??null,outcomes:c.report.payload.criteria.map(item=>({index:item.index,outcome:item.outcome})),warning:c.warning}:null})),
    learningHistory:selected.flatMap(({p,candidate:c})=>c?[{nodeId:p.node.id,title:p.node.title,criteria:[...c.criteria],report:structuredClone(c.report)}]:[]),
  };
}
