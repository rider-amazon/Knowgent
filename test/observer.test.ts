import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { getCurrentTools, type Context } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configuredModel } from '../src/adapters/pi-model.ts';
import { PiSessionObserver, type ObserverRunInput } from '../src/adapters/pi-session-observer.ts';
import { TeachingBackend, type BackendEvent } from '../src/application/backend.ts';
import type { SessionView } from '../src/application/contracts.ts';
import type { Task } from '../src/application/run-scheduler.ts';
import type { DetourProposalRecord, SuggestDetourInput } from '../src/domain/detour.ts';
import { EXERCISE_ANSWER_PREFIX } from '../src/domain/exercises.ts';
import { shouldRunShadowObserver, sliceSessionWindow, validateSessionObservation, type SessionObservation, type SessionObserverState } from '../src/domain/observer.ts';
import { FINISH_PROMPT } from '../src/domain/reports.ts';

vi.mock('../src/adapters/pi-model.ts', () => ({ configuredModel: vi.fn() }));

const quiet: SessionObservation = {
  action: 'none', recurringGaps: [], teachingAntiPatterns: [], nextTurnSteering: '', rationale: '暂时没有反复出现的卡点。',
};
const diagnosis: SuggestDetourInput = {
  severity: 'blocking_prerequisite',
  missingPrerequisites: [{ name: '累加规则', whyNeeded: '循环求和需要理解每一步如何累加。' }],
  suggestedAction: 'insert_prerequisite_node',
  rationale: '学生在两个不同例子里均无法解释累加步骤，前序路线未覆盖。',
  studentSummary: '可以先用一节小练习补充累加，再回到循环。',
};

describe('会话观察规则', () => {
  it('普通对话在第 5 轮及每隔 5 轮触发；跳过题卡须满 3 轮且冷却 2 轮', () => {
    const due = (turnCount: number, lastObservedTurn = 0, lastTurnWasSkip = false, isClosedOrFinalized = false) =>
      shouldRunShadowObserver({ turnCount, lastObservedTurn, lastTurnWasSkip, isClosedOrFinalized });
    expect([1, 2, 3, 4, 5].map(turn => due(turn))).toEqual([false, false, false, false, true]);
    expect(due(9, 5)).toBe(false);
    expect(due(10, 5)).toBe(true);
    expect(due(2, 0, true)).toBe(false);
    expect(due(3, 0, true)).toBe(true);
    expect(due(4, 3, true)).toBe(false);
    expect(due(5, 3, true)).toBe(true);
    expect(due(15, 5, false, true)).toBe(false);
    expect(due(10, 5, true, true)).toBe(false);
  });

  it('保留窗口内原文片段，按截断前的导师回复长度计算平均值', () => {
    const head = '甲'.repeat(200);
    const tail = '丙'.repeat(150);
    const firstUser = '  学生原文\n'.padEnd(400, '字');
    const messages = [
      { role: 'assistant', text: '单独的开场信息' },
      { role: 'user', text: '窗口外的第一轮' },
      { role: 'assistant', text: '窗口外回复' },
      { role: 'user', text: firstUser + '隐藏的尾部' },
      { role: 'assistant', text: head + '乙'.repeat(50) + tail },
      { role: 'user', text: FINISH_PROMPT },
      { role: 'assistant', text: '收尾回执' },
      { role: 'user', text: '窗口内最后一轮' },
      { role: 'assistant', text: '继续' },
      { role: 'assistant', text: '回答' },
    ] as const;
    const result = sliceSessionWindow(messages, 2);
    expect(result).toEqual({
      totalTurns: 3, windowCount: 2, avgAssistantChars: (400 + 5) / 2,
      transcript: `[第2轮]\n学生：${firstUser}\n导师：${head}\n…\n${tail}\n\n[第3轮]\n学生：窗口内最后一轮\n导师：继续\n回答`,
    });
    expect(sliceSessionWindow(messages, 2)).toEqual(result);
    expect(sliceSessionWindow(messages, 0)).toEqual({ totalTurns: 3, windowCount: 0, avgAssistantChars: 0, transcript: '' });
    const atThreshold = '🧭'.repeat(380);
    expect(sliceSessionWindow([{ role: 'user', text: '问' }, { role: 'assistant', text: atThreshold }]).transcript).toContain(atThreshold);
  });

  it('校验动作、严格字段、先修诊断与下一轮引导', () => {
    for (const invalid of [
      { ...quiet, action: 'steer_and_detour' },
      { ...quiet, unexpected: true },
      { ...quiet, action: 'trigger_detour' },
      { ...quiet, action: 'trigger_detour', detourDiagnosis: { ...diagnosis, missingPrerequisites: [] } },
      { ...quiet, action: 'trigger_detour', detourDiagnosis: { ...diagnosis, unexpected: true } },
      { ...quiet, action: 'steer_only', nextTurnSteering: '  \n' },
      { ...quiet, action: 'steer_only', nextTurnSteering: '字'.repeat(141) },
      { ...quiet, recurringGaps: Array(6).fill('缺口') },
      { ...quiet, teachingAntiPatterns: Array(5).fill('问题') },
      { ...quiet, rationale: '  ' },
    ]) expect(() => validateSessionObservation(invalid)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    expect(validateSessionObservation({ ...quiet, nextTurnSteering: '多余指令' })).toEqual(quiet);
    const steering = { ...quiet, action: 'steer_only', nextTurnSteering: '只核对刚才的例子。' };
    expect(validateSessionObservation(steering)).toEqual(steering);
    const detour = { ...quiet, action: 'trigger_detour', detourDiagnosis: diagnosis };
    expect(validateSessionObservation(detour)).toEqual(detour);
  });
});

const roots: string[] = [];
const apps: TeachingBackend[] = [];
const gates: Array<() => void> = [];
const model = { provider: 'offline', model: 'test' };

function holdObserver() {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  gates.push(release);
  return { gate, release };
}

afterEach(async () => {
  for (const release of gates.splice(0)) release();
  for (const app of apps.splice(0)) await app.dispose();
  vi.clearAllMocks();
  for (const root of roots.splice(0)) {
    const target = resolve(root);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('knowgent-observer-')) throw new Error('Unsafe cleanup');
    await rm(target, { recursive: true, force: true });
  }
});

async function newRoot() {
  const root = await mkdtemp(join(tmpdir(), 'knowgent-observer-'));
  roots.push(root);
  return root;
}

async function configuredFaux(root: string) {
  const provider = fauxProvider({ provider: 'observer-test-fixture' });
  const runtime = await ModelRuntime.create({ authPath: join(root, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  runtime.registerNativeProvider(provider.provider);
  vi.mocked(configuredModel).mockResolvedValue({ runtime, model: provider.getModel() });
  return provider;
}

const observerInput: ObserverRunInput = {
  courseId: 'course', sessionId: 'teacher', nodeId: 'source',
  route: { courseId: 'course', version: 1, status: 'frozen', nodes: [
    { id: 'source', title: '史料来源', goal: '比较不同来源的证词', criteria: ['说明判断可信度时要核对的背景'] },
  ] },
  ...sliceSessionWindow([{ role: 'user', text: '作者亲历过这件事吗？' }, { role: 'assistant', text: '先核对写作时间。' }]),
};

describe('PiSessionObserver', () => {
  it('没有模型配置时通过离线工具提交干净的 none 观察', async () => {
    const root = await newRoot();
    await expect(new PiSessionObserver(root).observe(observerInput)).resolves.toMatchObject({
      action: 'none', recurringGaps: [], teachingAntiPatterns: [], nextTurnSteering: '',
    });
  });

  it('成功提交后立即中止，不请求第二次模型回复', async () => {
    const root = await newRoot();
    const provider = await configuredFaux(root);
    const observation = { ...quiet, action: 'steer_only', nextTurnSteering: '只核对证词的适用范围。' };
    const capture = vi.fn((context: Context) => {
      expect(getCurrentTools(context.messages).map(tool => tool.name)).toEqual(['report_observation']);
      return fauxAssistantMessage(fauxToolCall('report_observation', observation), { stopReason: 'toolUse' });
    });
    const extraReply = vi.fn(() => fauxAssistantMessage('多余的总结。'));
    provider.setResponses([capture, extraReply]);

    await expect(new PiSessionObserver(root, model).observe(observerInput)).resolves.toEqual(observation);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(extraReply).not.toHaveBeenCalled();
  });
});

function data<T>(result: unknown): T {
  if (!result || typeof result !== 'object' || !('ok' in result) || !result.ok || !('data' in result)) {
    throw new Error(JSON.stringify(result));
  }
  return result.data as T;
}

async function setup(observerRunner: (input: ObserverRunInput, signal: AbortSignal) => Promise<SessionObservation>, live = false) {
  const root = await newRoot();
  const app = new TeachingBackend(join(root, 'data'), { ...(live ? { model } : {}), observerRunner });
  apps.push(app);
  let courseId = 'demo';
  if (live) {
    const { session } = data<{ session: SessionView }>(await app.execute({ type: 'teaching.create', title: '比较史料', workspace: root }));
    courseId = session.courseId;
    data(await app.execute({
      type: 'route.save-formal', courseId, expectedVersion: 0, choices: {},
      canvas: {
        title: '比较史料', goal: '比较来源', depth: '基础', edges: [],
        nodes: [{ id: 'source', title: '史料来源', goal: '核对证词', criteria: ['说明应核对的背景'] }],
      },
    }));
  }
  const { session: teacher } = data<{ session: SessionView }>(await app.execute({ type: 'session.next', courseId }));
  const observerTasks = () => app.scheduler.list().filter(task => task.sessionId === '$observer:' + courseId);
  const observerState = () => app.store.object<SessionObserverState>('observer', teacher.id);
  const send = async (text: string) => {
    const task = data<Task>(await app.execute({ type: 'message.send', sessionId: teacher.id, text }));
    await vi.waitFor(() => expect(app.store.object<Task>('task', task.id)).toMatchObject({ status: 'succeeded' }));
  };
  return { app, root, teacher, courseId, observerTasks, observerState, send };
}

function latestRunContext(context: Context) {
  for (const message of context.messages.toReversed()) {
    if (message.role !== 'user') continue;
    const text = typeof message.content === 'string' ? message.content
      : message.content.map(part => part.type === 'text' ? part.text : '').join('');
    if (text.startsWith('{"mode":')) return JSON.parse(text) as Record<string, unknown>;
  }
  throw new Error('缺少 run-context');
}

describe('TeachingBackend 后台观察', () => {
  it('在第 5 轮后台入队，不占用聊天并发位，引导只在下一次自由对话注入', async () => {
    const { gate, release } = holdObserver();
    const steering = '本轮只核对一个例子的来源。';
    const runner = vi.fn(async (_input: ObserverRunInput): Promise<SessionObservation> => {
      await gate;
      return { ...quiet, action: 'steer_only', nextTurnSteering: '  ' + steering + ' ' };
    });
    const { app, root, teacher, courseId, observerTasks, observerState, send } = await setup(runner, true);
    const provider = await configuredFaux(root);
    app.scheduler.setLimit(1);
    const authority = { mode: 'chat', reportSubmissionAuthorized: false, reportReviewAuthorized: false };
    const chat = async (text: string, expectedContext: Record<string, unknown> = authority, showExercise = true) => {
      provider.setResponses([context => {
        expect(latestRunContext(context)).toEqual(expectedContext);
        const tools = getCurrentTools(context.messages).map(tool => tool.name);
        expect(tools.includes('present_exercise')).toBe(showExercise);
        return fauxAssistantMessage('这次只讲一个点。');
      }]);
      await send(text);
    };

    await chat('开场', {
      ...authority, event: 'opening',
      instruction: expect.stringContaining('【本轮单任务：开场】'),
    });
    for (let turn = 2; turn <= 4; turn++) await chat('继续讨论 ' + turn);
    expect(observerTasks()).toEqual([]);

    await chat('第五轮');
    await vi.waitFor(() => expect(runner).toHaveBeenCalledTimes(1));
    expect(runner.mock.calls[0][0]).toMatchObject({ sessionId: teacher.id, totalTurns: 5, windowCount: 5 });
    expect(observerTasks()).toMatchObject([{ status: 'running', command: { type: 'session.observe', courseId, sessionId: teacher.id, turnCount: 5 } }]);
    expect(data<Task[]>(await app.query({ type: 'task.list', sessionId: '$observer:' + courseId }))).toHaveLength(1);
    await chat('后台仍在观察');
    expect(observerTasks()).toHaveLength(1);

    release();
    await app.scheduler.idle();
    expect(observerState()).toMatchObject({
      lastObservedTurn: 5, lastAction: 'steer_only', pendingSteering: steering,
      history: [expect.objectContaining({ turn: 5, action: 'steer_only', steering, rationale: quiet.rationale })],
    });
    await chat(EXERCISE_ANSWER_PREFIX + '证词来源', {
      ...authority, event: 'exercise_feedback', exerciseDisabledAfterAnswer: true,
      instruction: expect.stringContaining('【本轮单任务：交互题反馈】'),
    }, false);
    expect(observerState()?.pendingSteering).toBe(steering);
    await chat('好', { ...authority, steering });
    expect(observerState()?.pendingSteering).toBeUndefined();
    await chat('再说一个例子');
    expect(data(await app.query({ type: 'conversation.get', sessionId: teacher.id }))).toMatchObject({ messages: expect.any(Array) });
    data(await app.execute({ type: 'session.delete', sessionId: teacher.id, confirm: true }));
    expect(observerState()).toBeUndefined();
  });

  it('后台生成可确认的偏航草案，拒绝后同版本不再提议，删除教学时清除状态', async () => {
    const runner = vi.fn(async (): Promise<SessionObservation> => ({ ...quiet, action: 'trigger_detour', detourDiagnosis: diagnosis }));
    const { app, teacher, courseId, observerTasks, observerState, send } = await setup(runner);
    const events: BackendEvent[] = [];
    app.subscribe(event => events.push(event));
    for (let turn = 1; turn <= 5; turn++) await send('累加到这一步时卡住了。第 ' + turn + ' 轮');
    const detours = () => app.store.objects<DetourProposalRecord>('detour');
    await vi.waitFor(() => expect(detours()).toMatchObject([{ status: 'ready', teacherSessionId: teacher.id }]));
    expect(app.scheduler.list().filter(task => task.sessionId === '$detour:' + courseId)).toMatchObject([
      { command: { type: 'route.detour-patch' } },
    ]);
    expect(events.filter(event => event.type === 'detour.updated')).toEqual(expect.arrayContaining([
      expect.objectContaining({ detour: expect.objectContaining({ status: 'ready' }) }),
    ]));
    const [detour] = detours();
    data(await app.execute({ type: 'detour.dismiss', courseId, detourId: detour.id }));

    for (let turn = 6; turn <= 10; turn++) await send('继续练习累加。第 ' + turn + ' 轮');
    await vi.waitFor(() => expect(observerTasks()).toMatchObject([{ status: 'succeeded' }, { status: 'succeeded' }]));
    expect(runner).toHaveBeenCalledTimes(2);
    expect(detours()).toMatchObject([{ id: detour.id, status: 'dismissed' }]);
    expect(observerState()?.lastObservedTurn).toBe(10);
    expect(observerState()?.history).toMatchObject([
      { turn: 5, action: 'trigger_detour', rationale: quiet.rationale },
      { turn: 10, action: 'trigger_detour', rationale: quiet.rationale },
    ]);
    data(await app.execute({ type: 'teaching.delete', courseId, confirm: true }));
    expect(observerState()).toBeUndefined();
    expect(observerTasks()).toEqual([]);
  });

  it.each(['run.stop', 'teaching.delete'] as const)('%s 会停止后台观察并丢弃迟到结果', async (type) => {
    const { gate, release } = holdObserver();
    const runner = vi.fn(async (_input: ObserverRunInput, _signal: AbortSignal): Promise<SessionObservation> => {
      await gate;
      return { ...quiet, action: 'trigger_detour', detourDiagnosis: diagnosis };
    });
    const { app, courseId, observerState, observerTasks, send } = await setup(runner);
    for (let turn = 1; turn <= 5; turn++) await send('第 ' + turn + ' 轮');
    await vi.waitFor(() => expect(runner).toHaveBeenCalledTimes(1));
    const [, signal] = runner.mock.calls[0];
    data(await app.execute(type === 'run.stop'
      ? { type, sessionId: '$observer:' + courseId }
      : { type, courseId, confirm: true }));
    expect(signal.aborted).toBe(true);
    release();
    await app.scheduler.idle();
    expect(observerState()).toBeUndefined();
    expect(observerTasks()).toMatchObject(type === 'run.stop' ? [{ status: 'stopped' }] : []);
    expect(app.store.objects('detour')).toEqual([]);
  });
});
