import { join } from 'node:path';
import { TeachingApplication } from './application/application.ts';
import { MemoryCourseReader } from './adapters/memory-course-reader.ts';
import { PiDemoRuntime } from './adapters/pi-demo-runtime.ts';
import { PiLearningRuntime } from './adapters/pi-learning-runtime.ts';
import { SqliteLearningStore } from './adapters/sqlite-learning-store.ts';
import { ReportCoordinator } from './application/report-coordinator.ts';
import { CoursePlanning } from './application/course-planning.ts';
import { PiCoursePlanner } from './adapters/pi-course-planner.ts';
import type { CoursePlanner, ModelSelection } from './application/planning-ports.ts';
import { TeachingBackend } from './application/backend.ts';

export function createBackendApplication(dataRoot=join(process.cwd(),'.teacher-agent','learning'),options:{model?:ModelSelection}={}):TeachingBackend {
  return new TeachingBackend(dataRoot,options);
}

export function createDemoApplication(dataRoot = join(process.cwd(), '.teacher-agent', 'demo')): TeachingApplication {
  const courses = new MemoryCourseReader({
    course: { id: 'demo', title: '接口验收测试课程', goal: '验证单节点交互入口', depth: '接口演示', fixture: true },
    route: { courseId: 'demo', version: 1, status: 'frozen', nodes: [{
      id: 'loop', title: '循环', goal: '独立编写基础循环', criteria: ['完成一个循环练习'],
    }] },
    states: [{ nodeId: 'loop', progress: '未开始', mastery: '未知', revision: 0 }],
  });
  return new TeachingApplication(courses, new PiDemoRuntime(dataRoot));
}

export function createLearningApplication(dataRoot = join(process.cwd(), '.teacher-agent', 'learning'), options: { model?: ModelSelection; planner?: CoursePlanner } = {}): TeachingApplication {
  const store = new SqliteLearningStore(join(dataRoot, 'teaching.sqlite'), {
    course: { id: 'demo', title: '单节点闭环验收课程', goal: '理解 range(4) 的循环求和', depth: '固定练习验证', fixture: true },
    route: { courseId: 'demo', version: 1, status: 'frozen', nodes: [{
      id: 'loop', title: '循环求和', goal: '理解 range(4) 迭代及累加', criteria: ['正确计算 sum(range(4)) 的结果'],
    }] },
    states: [{ nodeId: 'loop', progress: '未开始', mastery: '未知', revision: 0 }],
  });
  const runtime = new PiLearningRuntime(join(dataRoot, 'pi'), (id) => store.sessions().find((record) => record.view.id === id)?.reference, options.model);
  const learning = new ReportCoordinator(store, (id, entryId) => runtime.readOriginal(id, entryId));
  const planning = new CoursePlanning(store, options.planner ?? new PiCoursePlanner(join(dataRoot, 'pi'), options.model));
  return new TeachingApplication(store, runtime, { persistence: store, learning, planning });
}
