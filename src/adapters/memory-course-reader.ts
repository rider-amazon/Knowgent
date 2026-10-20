import type { CourseReader } from '../application/contracts.ts';
import type { CourseView, NodeStateView, RouteView } from '../domain/types.ts';

export class MemoryCourseReader implements CourseReader {
  private readonly data: { course: CourseView; route: RouteView; states: NodeStateView[] };
  constructor(data: { course: CourseView; route: RouteView; states: NodeStateView[] }) {
    this.data = structuredClone(data);
  }
  course(id: string): CourseView | undefined { return id === this.data.course.id ? structuredClone(this.data.course) : undefined; }
  route(id: string): RouteView | undefined { return id === this.data.course.id ? structuredClone(this.data.route) : undefined; }
  states(id: string): NodeStateView[] { return id === this.data.course.id ? structuredClone(this.data.states) : []; }
}
