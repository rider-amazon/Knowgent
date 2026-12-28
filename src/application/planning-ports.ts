import type { LearningStore } from './learning-ports.ts';
import type { CourseView, RouteView } from '../domain/types.ts';
import type { Draft, LearningRequest, PlanningView } from '../domain/planning.ts';

export interface PlanningStore extends LearningStore {
  courses(): CourseView[];
  saveCourse(course: CourseView): void;
  saveRoute(route: RouteView): void;
  planning(courseId: string): PlanningView | undefined;
  savePlanning(plan: PlanningView): void;
  archiveRoute(route: RouteView): void;
  routeHistory(courseId: string): RouteView[];
}
export interface CoursePlanner {
  readonly fixture: boolean;
  generate(input: LearningRequest, signal?: AbortSignal): Promise<unknown>;
}
export type ModelProtocol = 'openai-completions' | 'openai-responses' | 'anthropic-messages' | 'google-generative-ai';
export interface ModelSelection { provider: string; model: string; api?: ModelProtocol; baseUrl?: string }
export interface PlanningCoordinator {
  courses(): CourseView[];
  create(input: LearningRequest): PlanningView;
  get(courseId: string): PlanningView;
  clarify(courseId: string, revision: number, fields: Partial<LearningRequest>): PlanningView;
  generate(courseId: string, revision: number): Promise<RouteView>;
  edit(courseId: string, revision: number, draft: Draft): RouteView;
  confirm(courseId: string, revision: number): RouteView;
  history(courseId: string): RouteView[];
  skip(courseId: string, nodeId: string, revision: number): void;
}
