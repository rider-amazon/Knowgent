import { randomUUID } from 'node:crypto';
import { Check } from 'typebox/value';
import { CanvasSchema, orderedNodes, validateReferenceQuotes, type Canvas } from '../domain/route-editor.ts';
import { validateConcepts } from '../domain/concepts.ts';
import { describeSchemaErrors } from '../domain/validation.ts';
import type { NodeStateView, RouteView } from '../domain/types.ts';
import { passed, progressOf } from '../domain/planning.ts';
import type { SqliteLearningStore } from '../adapters/sqlite-learning-store.ts';
import { ApplicationError } from './errors.ts';

export interface Editor { courseId: string; revision: number; baseVersion: number; status: 'editing'|'stale'|'applied'|'rejected'; history: Canvas[]; cursor: number }
export class RouteRevisions {
  constructor(privateStore: SqliteLearningStore) { this.store=privateStore; }
  private readonly store: SqliteLearningStore;
  canvas(courseId: string): Canvas {
    const r=this.store.route(courseId); const c=this.store.course(courseId);
    if (!c) throw new ApplicationError('NOT_FOUND','教学不存在。');
    return { title:r?.title ?? c.title, goal:r?.goal ?? c.goal, depth:r?.depth ?? c.depth, ...(r?.concepts ? { concepts: structuredClone(r.concepts) } : {}), ...(r?.conceptRelations ? { conceptRelations: structuredClone(r.conceptRelations) } : {}), nodes:(r?.nodes ?? []).map(({id,title,goal,criteria,referenceQuotes,conceptIds})=>({id,title,goal,criteria,...(conceptIds?{conceptIds:[...conceptIds]}:{}),...(referenceQuotes?{referenceQuotes}:{})})), edges:(r?.nodes ?? []).flatMap(n=>(n.dependencies??[]).map(from=>({from,to:n.id}))) };
  }
  get(courseId: string, target: 'draft'|'proposal'): Editor | undefined { return this.store.object('editor',`${courseId}:${target}`); }
  save(courseId: string, target: 'draft'|'proposal', revision: number, value: unknown): Editor {
    return this.saveCanvas(courseId, target, revision, value, false);
  }
  propose(courseId: string, target: 'draft'|'proposal', revision: number, value: unknown): Editor {
    return this.saveCanvas(courseId, target, revision, value, true);
  }
  private saveCanvas(courseId: string, target: 'draft'|'proposal', revision: number, value: unknown, agentProposal: boolean): Editor {
    if (!Check(CanvasSchema, value)) throw new ApplicationError('INVALID_INPUT', '编辑稿格式错误：' + describeSchemaErrors(CanvasSchema, value));
    if (!this.store.course(courseId)) throw new ApplicationError('NOT_FOUND','教学不存在。');
    const materials = this.store.planning(courseId)?.input.materials ?? '';
    if (agentProposal) orderedNodes(value, materials, true);
    else {
      validateConcepts(value.concepts, value.conceptRelations, value.nodes.flatMap(node => node.conceptIds ?? []));
      for (const [index, node] of value.nodes.entries()) {
        validateReferenceQuotes(node, `nodes[${index}] (${node.id})`, materials);
      }
    }
    return this.store.transaction(()=>{
      const old=this.get(courseId,target);
      if ((old?.revision ?? 0)!==revision) throw new ApplicationError('CONFLICT','编辑稿已变更。');
      const history=old?.history.slice(0,old.cursor+1) ?? [];
      history.push(structuredClone(value));
      const editor:Editor={courseId,revision:revision+1,baseVersion:this.store.route(courseId)?.version ?? 0,status:'editing',history,cursor:history.length-1};
      this.store.put('editor',`${courseId}:${target}`,courseId,editor); return editor;
    });
  }
  move(courseId: string,target: 'draft'|'proposal',revision:number,direction:-1|1):Editor {
    const editor=this.get(courseId,target);
    if (!editor || editor.revision!==revision) throw new ApplicationError('CONFLICT','编辑稿已变更。');
    const cursor=editor.cursor+direction;
    if(cursor<0 || cursor>=editor.history.length) throw new ApplicationError('CONFLICT','没有可撤销或重做的编辑。');
    editor.cursor=cursor;editor.revision++;this.store.put('editor',`${courseId}:${target}`,courseId,editor);return editor;
  }
  reject(courseId:string,revision:number):Editor {
    const e=this.get(courseId,'proposal'); if(!e || e.revision!==revision) throw new ApplicationError('CONFLICT','提案已变更。');
    e.status='rejected';e.revision++;this.store.put('editor',`${courseId}:proposal`,courseId,e);return e;
  }
  apply(courseId:string, baseVersion:number, value:unknown, choices:Record<string,'keep'|'revalidate'>, proposalRevision?:number, options?:{detourStartNodeId?:string}):RouteView {
    return this.store.transaction(()=>{
      const old=this.store.route(courseId), course=this.store.course(courseId);
      if(!course) throw new ApplicationError('NOT_FOUND','教学不存在。');
      if((old?.version ?? 0)!==baseVersion) throw new ApplicationError('CONFLICT','正式路线已变更。');
      let editor:Editor|undefined;
      if(proposalRevision!==undefined) {
        editor=this.get(courseId,'proposal');
        if(!editor || editor.revision!==proposalRevision || editor.status!=='editing' || editor.baseVersion!==baseVersion) throw new ApplicationError('CONFLICT','提案修订或基线已过期。');
        value=editor.history[editor.cursor];
      }
      const nodes=orderedNodes(value,this.store.planning(courseId)?.input.materials ?? '');
      const canvas=value as Canvas, states=this.store.states(courseId);
      const oldCurrent=old?.status==='frozen' ? progressOf(courseId,old,states).currentNodeId : undefined;
      const oldIndex=oldCurrent ? old!.nodes.findIndex(n=>n.id===oldCurrent) : old?.nodes.length ?? 0;
      const current=old?.status==='frozen' ? nodes.find(n=>n.id===oldCurrent)?.id ?? old.nodes.slice(oldIndex+1).find(n=>nodes.some(x=>x.id===n.id))?.id : nodes[0].id;
      const currentIndex=current ? nodes.findIndex(n=>n.id===current) : nodes.length;
      const detourIndex=options?.detourStartNodeId ? nodes.findIndex(n=>n.id===options.detourStartNodeId) : -1;
      const effectiveCurrentIndex=detourIndex>=0 && detourIndex<currentIndex ? detourIndex : currentIndex;
      const affected=nodes.filter(n=>{
        const before=old?.nodes.find(x=>x.id===n.id), state=states.find(s=>s.nodeId===n.id);
        return before && state && state.status!=='未开始' && (before.goal!==n.goal || JSON.stringify(before.criteria)!==JSON.stringify(n.criteria));
      });
      if(affected.some(n=>!['keep','revalidate'].includes(choices[n.id]))) throw new ApplicationError('INVALID_INPUT','需逐项选择保留状态或重新验证。');
      const route:RouteView={courseId,version:old?.status==='frozen'?baseVersion+1:1,revision:(old?.revision??0)+1,status:'frozen',nodes,...(canvas.concepts?{concepts:structuredClone(canvas.concepts)}:{}),...(canvas.conceptRelations?{conceptRelations:structuredClone(canvas.conceptRelations)}:{}),title:canvas.title,goal:canvas.goal,depth:canvas.depth,confirmedAt:new Date().toISOString()};
      for(const [i,n] of nodes.entries()) {
        const before=states.find(s=>s.nodeId===n.id);
        const revalidate=affected.some(x=>x.id===n.id) && choices[n.id]==='revalidate';
        const after: NodeStateView = {
          nodeId: n.id,
          status: i<effectiveCurrentIndex && !passed(before) ? '已跳过' : before?.status ?? '未开始',
          ...(revalidate || before?.needsRevalidation ? { needsRevalidation: true } : {}),
          revision: (before?.revision ?? -1) + 1,
        };
        this.store.setState(courseId,after);
        if(before) this.store.addChange({id:randomUUID(),courseId,nodeId:n.id,actorId:'user',before,after,reason:revalidate?'路线变更：用户选择重新验证，不回退主线':`路线版本 ${route.version}：保留／映射主线`,timestamp:new Date().toISOString()});
      }
      if(old?.status==='frozen')this.store.put('route-version',`${courseId}:${old.version}`,courseId,old);
      this.store.saveRoute(route);this.store.archiveRoute(route);this.store.put('route-version',`${courseId}:${route.version}`,courseId,route);
      this.store.saveCourse({...course,goal:canvas.goal,depth:canvas.depth});
      const plan=this.store.planning(courseId);if(plan)this.store.savePlanning({...plan,status:'frozen',revision:plan.revision+1});
      const proposal=this.get(courseId,'proposal');
      if(proposal){proposal.status=editor?'applied':'stale';proposal.revision++;this.store.put('editor',`${courseId}:proposal`,courseId,proposal);}
      const draft=this.get(courseId,'draft');if(draft&&old?.status!=='frozen'){draft.status='applied';draft.revision++;this.store.put('editor',`${courseId}:draft`,courseId,draft);}
      this.store.put('notification',randomUUID(),courseId,{courseId,route,choices,message:'正式路线已更新；可以返回标记节点重学，不强制回退。'});
      return route;
    });
  }
}
