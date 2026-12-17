import { validateConcepts } from '../domain/concepts.ts';
import { randomUUID } from 'node:crypto';
import { Check } from 'typebox/value';
import { DraftSchema, progressOf } from '../domain/planning.ts';
import type { Draft, LearningRequest, PlanningView } from '../domain/planning.ts';
import type { RouteView } from '../domain/types.ts';
import type { CoursePlanner, PlanningCoordinator, PlanningStore } from './planning-ports.ts';
import { ApplicationError } from './errors.ts';

export class CoursePlanning implements PlanningCoordinator {
  private readonly store: PlanningStore;
  private readonly planner: CoursePlanner;
  constructor(store: PlanningStore, planner: CoursePlanner) { this.store = store; this.planner = planner; }
  courses() { return this.store.courses(); }
  get(id: string): PlanningView {
    const plan = this.store.planning(id);
    if (!plan) throw new ApplicationError('NOT_FOUND', '该课程没有规划记录。');
    return plan;
  }
  private questions(input: LearningRequest): PlanningView['questions'] {
    return [
      ...(!input.basis?.trim() ? [{ field: 'basis' as const, question: '你目前具备哪些相关基础？没有基础也请明确说明。' }] : []),
      ...(!input.depth?.trim() ? [{ field: 'depth' as const, question: '你希望学到什么程度，能够完成什么任务？' }] : []),
    ];
  }
  create(input: LearningRequest): PlanningView {
    const courseId = randomUUID(); const questions = this.questions(input);
    const plan: PlanningView = { courseId, revision: 1, input: structuredClone(input), questions, status: questions.length ? 'needs_clarification' : 'ready' };
    this.store.transaction(() => {
      this.store.saveCourse({ id: courseId, title: input.goal.slice(0, 80), goal: input.goal, depth: input.depth ?? '', fixture: this.planner.fixture });
      this.store.savePlanning(plan);
    });
    return plan;
  }
  private editable(id: string): PlanningView {
    const plan = this.get(id);
    if (plan.status === 'frozen' || this.store.route(id)?.status === 'frozen') throw new ApplicationError('ROUTE_FROZEN', '路线已冻结，本阶段不允许静默修改；后续通过路线补丁处理。');
    return plan;
  }
  private checkRevision(actual: number, expected: number): void {
    if (actual !== expected) throw new ApplicationError('CONFLICT', '内容已更新，请重新读取后操作。');
  }
  clarify(id: string, revision: number, fields: Partial<LearningRequest>): PlanningView {
    return this.store.transaction(() => {
      const plan = this.editable(id); this.checkRevision(plan.revision, revision);
      if (plan.status === 'draft') throw new ApplicationError('CONFLICT', '草案生成后请使用草案编辑修改目标与深度。');
      if (Object.keys(fields).length === 0) throw new ApplicationError('INVALID_INPUT', '至少补充一项学习需求。');
      plan.input = { ...plan.input, ...fields }; plan.questions = this.questions(plan.input);
      plan.status = plan.questions.length ? 'needs_clarification' : 'ready'; plan.revision++;
      const course = this.store.course(id)!;
      this.store.saveCourse({ ...course, title: course.workspace ? course.title : plan.input.goal.slice(0, 80), goal: plan.input.goal, depth: plan.input.depth ?? '' });
      this.store.savePlanning(plan); return plan;
    });
  }
  private draft(id: string, proposal: unknown, previous?: RouteView): RouteView {
    if (!Check(DraftSchema, proposal)) throw new ApplicationError('INVALID_ROUTE', '模型或编辑结果不符合路线结构，未保存。');
    validateConcepts(proposal.concepts, proposal.conceptRelations, proposal.nodes.flatMap(node => node.conceptIds ?? []));
    const seen = new Set<string>(); const ids = new Map<string, string>();
    const materials = this.get(id).input.materials ?? '';
    for (const node of proposal.nodes) {
      if (seen.has(node.key) || (node.dependencies ?? []).some((dependency) => !seen.has(dependency))) {
        throw new ApplicationError('INVALID_ROUTE', '节点键必须唯一，依赖只能指向前面的节点。');
      }
      if ((node.referenceQuotes ?? []).some((quote) => !materials.includes(quote))) throw new ApplicationError('INVALID_ROUTE', '节点引用必须来自用户提供的文本资料。');
      seen.add(node.key); ids.set(node.key, previous?.nodes.find((item) => item.key === node.key)?.id ?? randomUUID());
    }
    return { courseId: id, version: 1, status: 'draft', revision: (previous?.revision ?? 0) + 1,
      ...(proposal.concepts ? { concepts: structuredClone(proposal.concepts) } : {}),
      ...(proposal.conceptRelations ? { conceptRelations: structuredClone(proposal.conceptRelations) } : {}),
      goal: proposal.goal, depth: proposal.depth, title: proposal.title,
      nodes: proposal.nodes.map((node) => ({ id: ids.get(node.key)!, key: node.key, ...(node.conceptIds ? { conceptIds: [...node.conceptIds] } : {}), title: node.title, goal: node.goal, criteria: [...node.criteria], dependencies: (node.dependencies ?? []).map((dependency) => ids.get(dependency)!), ...(node.referenceQuotes?.length ? { referenceQuotes: [...node.referenceQuotes] } : {}) })),
    };
  }
  async generate(id: string, revision: number, planner:CoursePlanner=this.planner): Promise<RouteView> {
    const plan = this.editable(id); this.checkRevision(plan.revision, revision);
    if (plan.questions.length) throw new ApplicationError('NEEDS_CLARIFICATION', '请先补齐基础与目标深度。');
    const proposal = await planner.generate(structuredClone(plan.input));
    return this.store.transaction(() => {
      const current = this.editable(id); this.checkRevision(current.revision, revision);
      const route = this.draft(id, proposal, this.store.route(id));
      this.store.saveCourse({ ...this.store.course(id)!, fixture: planner.fixture });
      this.store.saveRoute(route); this.store.archiveRoute(route);
      this.store.savePlanning({ ...current, status: 'draft', revision: current.revision + 1 });
      return route;
    });
  }
  edit(id: string, revision: number, draft: Draft): RouteView {
    return this.store.transaction(() => {
      const plan = this.editable(id); const current = this.store.route(id);
      if (!current) throw new ApplicationError('NOT_FOUND', '请先生成草案。');
      this.checkRevision(current.revision ?? 1, revision);
      const route = this.draft(id, draft, current);
      this.store.saveRoute(route); this.store.archiveRoute(route);
      this.store.savePlanning({ ...plan, revision: plan.revision + 1 }); return route;
    });
  }
  confirm(id: string, revision: number): RouteView {
    return this.store.transaction(() => {
      const plan = this.get(id); const route = this.store.route(id);
      if (!route) throw new ApplicationError('NOT_FOUND', '请先生成草案。');
      this.checkRevision(route.revision ?? 1, revision);
      if (route.status === 'frozen') return route;
      const frozen: RouteView = { ...route, status: 'frozen', confirmedAt: new Date().toISOString() };
      this.store.saveRoute(frozen);
      const course = this.store.course(id)!;
      this.store.saveCourse({ ...course, goal: route.goal!, depth: route.depth!, title: course.workspace ? course.title : route.title! });
      for (const node of route.nodes) this.store.setState(id, { nodeId: node.id, progress: '未开始', mastery: '未知', revision: 0 });
      this.store.savePlanning({ ...plan, status: 'frozen', revision: plan.revision + 1 });
      return frozen;
    });
  }
  history(id: string) { return this.store.routeHistory(id); }
  skip(id: string, nodeId: string, revision: number): void {
    this.store.transaction(() => {
      if (!this.store.course(id)) throw new ApplicationError('NOT_FOUND', '课程不存在。');
      const route = this.store.route(id); const states = this.store.states(id);
      const progress = progressOf(id, route, states);
      if (progress.status !== 'learning' || progress.currentNodeId !== nodeId) throw new ApplicationError('CONFLICT', '只能明确跳过当前待完成节点。');
      const before = states.find((state) => state.nodeId === nodeId)!;
      this.checkRevision(before.revision, revision);
      const after = { ...before, progress: '用户跳过' as const, revision: before.revision + 1, ...(before.advanced!==undefined?{advanced:true}:{}) };
      this.store.setState(id, after);
      this.store.addChange({ id: randomUUID(), courseId: id, nodeId, actorId: 'user', before, after, reason: '用户明确确认跳过当前节点并继续', timestamp: new Date().toISOString() });
    });
  }
}
