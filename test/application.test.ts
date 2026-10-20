import { describe, expect, it } from 'vitest';
import { TeachingApplication } from '../src/application/application.ts';
import { MemoryCourseReader } from '../src/adapters/memory-course-reader.ts';
import type { AppEvent, ApplicationApi, RuntimeEvent, RuntimeSessionSpec, SessionRuntime } from '../src/application/contracts.ts';

class ControlledRuntime implements SessionRuntime {
  opened = new Map<string, RuntimeSessionSpec>();
  closed: string[] = [];
  gate?: Promise<string>;
  fail = false;
  async open(id: string, spec: RuntimeSessionSpec): Promise<void> { this.opened.set(id, structuredClone(spec)); }
  async send(_id: string, _text: string, emit: (event: RuntimeEvent) => void): Promise<string> {
    emit({ type: 'text', delta: '测试回复' });
    if (this.fail) throw new Error('SECRET_SENTINEL must not reach clients');
    return this.gate ?? '测试回复';
  }
  async close(id: string): Promise<void> { this.closed.push(id); }
}

function setup(frozen = true) {
  const runtime = new ControlledRuntime();
  const reader = new MemoryCourseReader({
    course: { id: 'test', title: '测试', goal: '学习基础', depth: '基础', fixture: true },
    route: { courseId: 'test', version: 3, status: frozen ? 'frozen' : 'draft', nodes: [
      { id: 'loop', title: '循环', goal: '编写循环', criteria: ['独立完成练习'] },
      { id: 'unrelated', title: 'UNRELATED', goal: '不应披露', criteria: ['其他标准'] },
    ] },
    states: [{ nodeId: 'loop', progress: '未开始', mastery: '未知', revision: 0 }],
  });
  const app = new TeachingApplication(reader, runtime);
  return { app, runtime };
}

async function openTeacher(app: ApplicationApi): Promise<string> {
  const result = await app.execute({ type: 'session.open-teacher', courseId: 'test', nodeId: 'loop' });
  if (!result.ok || result.data.kind !== 'session') throw new Error('Expected open session');
  return result.data.session.id;
}

describe('统一应用接口', () => {
  it('拒绝非法参数与未实现的写操作，不调用运行时', async () => {
    const { app, runtime } = setup();
    for (const input of [null, {}, { type: 'message.send', sessionId: 'x', text: '  ' },
      { type: 'state.update', mastery: '已验证' },
      { type: 'session.open-main', courseId: 'test', role: 'teacher' },
      { type: 'session.open-main', courseId: 'test', requestId: '' }]) {
      expect(await app.execute(input)).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    }
    expect(app.query({ type: 'route.get', courseId: 42 })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    expect(runtime.opened.size).toBe(0);
    await app.dispose();
  });

  it('缺失课程、节点、会话和未冻结路线返回确定错误', async () => {
    const { app } = setup();
    expect(await app.execute({ type: 'session.open-main', courseId: 'missing' })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await app.execute({ type: 'session.open-teacher', courseId: 'test', nodeId: 'missing' })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(await app.execute({ type: 'message.send', sessionId: 'missing', text: '你好' })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    const draft = setup(false);
    expect(await draft.app.execute({ type: 'session.open-teacher', courseId: 'test', nodeId: 'loop' })).toMatchObject({ ok: false, error: { code: 'ROUTE_NOT_FROZEN' } });
    await app.dispose(); await draft.app.dispose();
  });

  it('teacher 绑定节点与路线版本，多次教学使用独立会话', async () => {
    const { app, runtime } = setup();
    const id = await openTeacher(app);
    const another = await openTeacher(app);
    expect(another).not.toBe(id);
    const spec = runtime.opened.get(id)!;
    expect(spec.role).toBe('teacher');
    expect(spec.node).toEqual({ title: '循环', goal: '编写循环', criteria: ['独立完成练习'] });
    expect(JSON.stringify(spec)).not.toContain('UNRELATED');
    expect(spec.node).not.toHaveProperty('id');
    const result = app.query({ type: 'conversation.get', sessionId: id });
    expect(result).toMatchObject({ ok: true, data: { session: { routeVersion: 3, nodeId: 'loop' } } });
    await app.dispose();
  });

  it('查询和事件副本不能修改内部数据，订阅错误不破坏消息执行', async () => {
    const { app } = setup();
    const course = app.query({ type: 'course.get', courseId: 'test' });
    if (course.ok && course.data.kind === 'course') course.data.course.goal = '被外部改动';
    expect(app.query({ type: 'course.get', courseId: 'test' })).toMatchObject({ ok: true, data: { course: { goal: '学习基础' } } });
    const id = await openTeacher(app);
    const events: AppEvent[] = [];
    app.subscribe((event) => { event.sessionId = 'tampered'; throw new Error('subscriber'); });
    app.subscribe(async () => { throw new Error('async subscriber'); });
    const unsubscribe = app.subscribe((event) => events.push(event), { sessionId: id });
    app.subscribe(() => { throw new Error('wrong filter should not fire'); }, { sessionId: 'another' });
    const result = await app.execute({ type: 'message.send', sessionId: id, text: '你好', requestId: 'req-123' });
    expect(result).toMatchObject({ ok: true, requestId: 'req-123' });
    expect(events.map((event) => event.type)).toEqual(['run.started', 'message.delta', 'message.completed', 'run.completed']);
    expect(events.every((event) => event.sessionId === id && event.requestId === 'req-123')).toBe(true);
    expect(new Set(events.map((event) => event.eventId)).size).toBe(events.length);
    expect(events.map((event) => event.sequence)).toEqual([...events.map((event) => event.sequence)].sort((a, b) => a - b));
    unsubscribe();
    await app.execute({ type: 'message.send', sessionId: id, text: '再次发送' });
    expect(events).toHaveLength(4);
    await app.dispose();
  });

  it('同会话运行时拒绝重复发送和关闭，不影响其他会话', async () => {
    const { app, runtime } = setup();
    const id = await openTeacher(app);
    let release!: (text: string) => void;
    runtime.gate = new Promise((resolve) => { release = resolve; });
    const first = app.execute({ type: 'message.send', sessionId: id, text: '第一条' });
    await Promise.resolve();
    expect(await app.execute({ type: 'message.send', sessionId: id, text: '第二条' })).toMatchObject({ ok: false, error: { code: 'BUSY' } });
    expect(await app.execute({ type: 'session.close', sessionId: id })).toMatchObject({ ok: false, error: { code: 'BUSY' } });
    expect(await app.execute({ type: 'session.open-main', courseId: 'test' })).toMatchObject({ ok: true });
    release('结束');
    expect(await first).toMatchObject({ ok: true });
    await app.dispose();
  });

  it('运行失败发出失败事件并允许重试，不泄露内部异常或更新学习状态', async () => {
    const { app, runtime } = setup();
    const id = await openTeacher(app);
    const before = app.query({ type: 'state.list', courseId: 'test' });
    const events: AppEvent[] = [];
    app.subscribe((event) => events.push(event));
    runtime.fail = true;
    const result = await app.execute({ type: 'message.send', sessionId: id, text: '测试' });
    expect(result).toMatchObject({ ok: false, error: { code: 'RUNTIME_ERROR' } });
    expect(events.at(-1)?.type).toBe('run.failed');
    expect(events.some((event) => event.type === 'run.completed')).toBe(false);
    expect(JSON.stringify([result, events])).not.toContain('SECRET_SENTINEL');
    runtime.fail = false;
    expect(await app.execute({ type: 'message.send', sessionId: id, text: '重试' })).toMatchObject({ ok: true });
    const after = app.query({ type: 'state.list', courseId: 'test' });
    if (before.ok && after.ok) expect(after.data).toEqual(before.data);
    await app.dispose();
  });

  it('输入参数在校验后快照化，关闭后不能发送，应用释放可重复调用', async () => {
    const { app, runtime } = setup();
    const command = { type: 'session.open-teacher', courseId: 'test', nodeId: 'loop' };
    const pending = app.execute(command);
    command.nodeId = 'unrelated';
    const opened = await pending;
    if (!opened.ok || opened.data.kind !== 'session') throw new Error('Expected session');
    const id = opened.data.session.id;
    expect(runtime.opened.get(id)?.node?.title).toBe('循环');
    await app.execute({ type: 'session.close', sessionId: id });
    expect(await app.execute({ type: 'message.send', sessionId: id, text: '测试' })).toMatchObject({ ok: false, error: { code: 'CLOSED' } });
    await app.dispose(); await app.dispose();
    expect(runtime.closed).toEqual([id]);
    expect(await app.execute({ type: 'session.open-main', courseId: 'test' })).toMatchObject({ ok: false, error: { code: 'DISPOSED' } });
  });

  it('释放应用等待已接受的创建完成，再关闭其会话', async () => {
    const { app, runtime } = setup();
    const pending = app.execute({ type: 'session.open-main', courseId: 'test' });
    await app.dispose();
    const result = await pending;
    expect(result.ok).toBe(true);
    expect(runtime.closed).toHaveLength(1);
  });
});
