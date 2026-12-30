import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { Check } from 'typebox/value';
import { getCurrentTools } from '@earendil-works/pi-ai';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TeachingBackend, type BackendEvent } from '../src/application/backend.ts';
import type { ConversationMessage, SessionView } from '../src/application/contracts.ts';
import type { Task } from '../src/application/run-scheduler.ts';
import { configuredModel } from '../src/adapters/pi-model.ts';
import {
  PresentExerciseSchema, formatExerciseUserMessage, validateExerciseSpec, validateExerciseSubmission,
  type ExerciseRecord, type PresentExerciseInput,
} from '../src/domain/exercises.ts';

vi.mock('../src/adapters/pi-model.ts', () => ({ configuredModel: vi.fn() }));

const single: PresentExerciseInput = {
  kind: 'single_choice', prompt: 'sum(range(4)) 的结果是多少？',
  options: [{ id: 'A', text: '3' }, { id: 'B', text: '6' }, { id: 'C', text: '10' }],
  allowRationale: true,
};
const multi: PresentExerciseInput = { ...single, kind: 'multi_choice', prompt: '哪些是正确结论？' };
const fill: PresentExerciseInput = {
  kind: 'fill_blank', prompt: '分别填入循环次数和累加结果。',
  blanks: [{ id: 'count', label: '循环次数' }, { id: 'total', label: '累加结果' }],
};
function pending(exercise: PresentExerciseInput): ExerciseRecord {
  return { id: 'exercise', sessionId: 'teacher', courseId: 'course', status: 'pending', exercise, createdAt: '2026-12-27T00:00:00.000Z' };
}

describe('交互题题目与作答校验', () => {
  it.each([single, multi, fill])('接受 $kind 并保留单个目标概念', (spec) => {
    const input = { ...spec, conceptIds: ['loop'] };
    expect(validateExerciseSpec(input)).toEqual({ ...spec, conceptIds: ['loop'] });
  });

  it('还原题干中双重转义的字面 \\n，同时保护 LaTeX 命令与代码片段', () => {
    const spec: PresentExerciseInput = {
      kind: 'fill_blank',
      prompt: '设 $a=\\text{ReLU}(2x+1)$ 且 $\\nabla f \\neq 0$。\\n当 x=1 时，a = ___。\\n保留代码 `\\n` 不变。',
      blanks: [{ id: 'a1', label: '第一行\\n第二行' }],
    };
    const validated = validateExerciseSpec(spec);
    expect(validated.prompt).toBe('设 $a=\\text{ReLU}(2x+1)$ 且 $\\nabla f \\neq 0$。\n当 x=1 时，a = ___。\n保留代码 `\\n` 不变。');
    expect(validated.blanks?.[0].label).toBe('第一行\n第二行');
  });

  it('允许 4 空填空题（如 2×2 矩阵）并拒绝超上限的空位、选项、概念数与过长题干', () => {
    const fourBlanks: PresentExerciseInput = {
      kind: 'fill_blank', prompt: '写出 2×2 投影矩阵的 4 个元素。',
      blanks: [
        { id: 'a11', label: '第 1 行第 1 列' }, { id: 'a12', label: '第 1 行第 2 列' },
        { id: 'a21', label: '第 2 行第 1 列' }, { id: 'a22', label: '第 2 行第 2 列' },
      ],
      conceptIds: ['projection'],
    };
    expect(validateExerciseSpec(fourBlanks)).toEqual(fourBlanks);
    expect(() => validateExerciseSpec({ ...fourBlanks, blanks: [...fourBlanks.blanks!, { id: 'extra', label: '第 5 空' }] }))
      .toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    expect(() => validateExerciseSpec({ ...single, options: [
      { id: 'A', text: '1' }, { id: 'B', text: '2' }, { id: 'C', text: '3' },
      { id: 'D', text: '4' }, { id: 'E', text: '5' }, { id: 'F', text: '6' },
    ] })).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    expect(() => validateExerciseSpec({ ...single, conceptIds: ['loop', 'sum'] }))
      .toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    expect(() => validateExerciseSpec({ ...single, prompt: '题'.repeat(801) }))
      .toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });

  it.each([
    ['选项仅两个', { ...single, options: single.options!.slice(0, 2) }],
    ['选项 ID 重复', { ...single, options: [single.options![0], ...single.options!.slice(0, 2)] }],
    ['选项 ID 无效', { ...single, options: [{ id: 'A!', text: '3' }, ...single.options!.slice(1)] }],
    ['选项文本仅空白', { ...single, options: [{ id: 'A', text: ' ' }, ...single.options!.slice(1)] }],
    ['选择题带有空位', { ...single, blanks: fill.blanks }],
    ['填空题带有选项', { ...fill, options: single.options }],
    ['填空题没有空位', { ...fill, blanks: [] }],
    ['空位 ID 重复', { ...fill, blanks: [fill.blanks![0], fill.blanks![0]] }],
    ['空位包含提示文字', { ...fill, blanks: [{ id: 'count', label: '循环次数', placeholder: '不要剧透' }] }],
    ['空白题干', { ...single, prompt: ' \n ' }],
    ['携带答案字段', { ...single, correctOptionIds: ['B'] }],
    ['未知题型', { ...single, kind: 'essay' }],
  ])('拒绝 %s', (_name, spec) => {
    expect(() => validateExerciseSpec(spec)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });


  it('选择题 Schema 要求至少三个选项，重复选项和空位准确指出 ID', () => {
    const tooFew = { ...single, options: single.options!.slice(0, 2) };
    expect(Check(PresentExerciseSchema, tooFew)).toBe(false);
    expect(() => validateExerciseSpec(tooFew)).toThrow(/options.*3/);
    expect(() => validateExerciseSpec({ ...single, options: [...single.options!.slice(0, 2), single.options![0]] })).toThrow(/选项 ID 不能重复：A/);
    expect(() => validateExerciseSpec({ ...fill, blanks: [fill.blanks![0], fill.blanks![0]] })).toThrow(/空位 ID 不能重复：count/);
  });

  it('单选作答保留选项文本、多选按首次出现的顺序去重', () => {
    const record = pending(single);
    const answer = validateExerciseSubmission(record, { action: 'answer', selectedOptionIds: ['B'], rationale: ' 依次累加 0 到 3。 ' });
    expect(new Date(answer.submittedAt).toISOString()).toBe(answer.submittedAt);
    expect(formatExerciseUserMessage(record, answer)).toBe('[交互题作答] sum(range(4)) 的结果是多少？\n- B：6\n补充理由：依次累加 0 到 3。');

    const multiRecord = pending(multi);
    const multiple = validateExerciseSubmission(multiRecord, { action: 'answer', selectedOptionIds: ['C', 'A', 'C'] });
    expect(multiple.selectedOptionIds).toEqual(['C', 'A']);
    expect(formatExerciseUserMessage(multiRecord, multiple)).toContain('- C：10\n- A：3');
  });

  it('部分填空合法，在消息中逐项列出已填和未填空位', () => {
    const record = pending(fill);
    const answer = validateExerciseSubmission(record, { action: 'answer', blankAnswers: { count: ' 4 ', total: '  ' }, rationale: '范围不含上界。' });
    expect(answer.blankAnswers).toEqual({ count: '4' });
    expect(formatExerciseUserMessage(record, answer)).toContain('- 循环次数：4\n- 累加结果：（未填）\n补充说明：范围不含上界。');

    const fullAnswer = validateExerciseSubmission(record, { action: 'answer', blankAnswers: { count: '4', total: '6' } });
    expect(formatExerciseUserMessage(record, fullAnswer)).toContain('- 累加结果：6');
  });

  it.each([
    [single, { selectedOptionIds: [] }],
    [single, { selectedOptionIds: ['B', 'B'] }],
    [single, { selectedOptionIds: ['D'] }],
    [multi, { selectedOptionIds: [] }],
    [multi, { selectedOptionIds: ['B', 'Z'] }],
    [fill, { blankAnswers: { count: '4', unknown: ' ' } }],
    [fill, { blankAnswers: { count: ' ', total: '' } }],
  ])('拒绝 $kind 的非法作答 %#', (spec, input) => {
    expect(() => validateExerciseSubmission(pending(spec), { action: 'answer', ...input }))
      .toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });

  it.each(['submitted', 'skipped'] as const)('拒绝向 %s 题卡再次提交', (status) => {
    expect(() => validateExerciseSubmission({ ...pending(single), status }, { action: 'skip' }))
      .toThrow(expect.objectContaining({ code: 'CONFLICT', message: '该交互题已作答或已跳过，不能重复提交。' }));
  });

  it('跳过不需作答，消息含原因或默认引导，长题干摘要限制为 160 字', () => {
    const record = pending({ ...single, prompt: '题'.repeat(200) });
    const skipped = validateExerciseSubmission(record, { action: 'skip', note: ' 还没理解 range。 ', selectedOptionIds: ['Z'] });
    expect(skipped).not.toHaveProperty('selectedOptionIds');
    expect(formatExerciseUserMessage(record, skipped)).toBe('[暂不作答 · 跳过交互题] ' + '题'.repeat(159) + '…\n跳过原因：还没理解 range。');
    expect(formatExerciseUserMessage(record, validateExerciseSubmission(record, { action: 'skip', rationale: '需要例子。' }))).toContain('跳过原因：需要例子。');
    expect(formatExerciseUserMessage(record, validateExerciseSubmission(record, { action: 'skip' }))).toContain('本题暂不作答，请先讲清机制或换个方式引导。');
  });
});

const roots: string[] = [];
const apps: TeachingBackend[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.dispose();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  for (const root of roots.splice(0)) {
    const target = resolve(root);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('knowgent-exercises-')) throw new Error('Unsafe cleanup');
    await rm(target, { recursive: true, force: true });
  }
});

function data<T>(result: unknown): T {
  if (!result || typeof result !== 'object' || !('ok' in result) || !result.ok || !('data' in result)) {
    throw new Error(JSON.stringify(result));
  }
  return result.data as T;
}
async function setup() {
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('Exercise tests only use the scripted provider'))));
  const root = await mkdtemp(join(tmpdir(), 'knowgent-exercises-'));
  roots.push(root);
  const provider = fauxProvider({ provider: 'exercise-fixture' });
  const models = await ModelRuntime.create({ authPath: join(root, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  models.registerNativeProvider(provider.provider);
  vi.mocked(configuredModel).mockResolvedValue({ runtime: models, model: provider.getModel() });

  const app = new TeachingBackend(join(root, 'data'), {
    model: { provider: 'offline', model: 'test' },
    observerRunner: async () => ({
      action: 'none', recurringGaps: [], teachingAntiPatterns: [], nextTurnSteering: '', rationale: '对话无需干预。',
    }),
  });
  apps.push(app);
  const { session: main } = data<{ session: SessionView }>(await app.execute({ type: 'teaching.create', title: '循环求和', workspace: root }));
  data(await app.execute({
    type: 'route.save-formal', courseId: main.courseId, expectedVersion: 0, choices: {},
    canvas: {
      title: '循环求和', goal: '理解 range', depth: '基础', edges: [],
      nodes: [{ id: 'loop', title: '循环', goal: '理解 range', criteria: ['正确计算 sum(range(4)) 的结果'] }],
    },
  }));
  const teacher = data<{ session: SessionView }>(await app.execute({ type: 'session.next', courseId: main.courseId })).session;
  return { app, provider, teacher, main };
}

const toolResponse = (name: string, params: Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage(fauxToolCall(name, params), { stopReason: 'toolUse' });

async function succeeded(app: TeachingBackend, task: Task) {
  await app.scheduler.idle();
  const finished = app.store.object<Task>('task', task.id);
  expect(finished).toMatchObject({ status: 'succeeded' });
  return finished!;
}

async function exercises(app: TeachingBackend, sessionId: string) {
  return data<ExerciseRecord[]>(await app.query({ type: 'exercise.list', sessionId }));
}

describe('Teacher 题卡后端闭环', () => {
  it('每轮至多出一道题，待答时可自由对话与收尾，结构化作答进入原始引文', async () => {
    const { app, provider, teacher, main } = await setup();
    const sessionId = teacher.id;
    const conversation = async () => data<{ exercises?: ExerciseRecord[]; messages: ConversationMessage[] }>(
      await app.query({ type: 'conversation.get', sessionId }),
    );
    const events: BackendEvent[] = [];
    app.subscribe(event => events.push(event));
    const send = async (text: string) => succeeded(app, data<Task>(await app.execute({ type: 'message.send', sessionId, text })));

    expect(await exercises(app, sessionId)).toEqual([]);
    expect(await conversation()).not.toHaveProperty('exercises');
    provider.setResponses([
      context => {
        expect(getCurrentTools(context.messages).map(tool => tool.name)).toContain('present_exercise');
        return toolResponse('present_exercise', single);
      },
      toolResponse('present_exercise', fill),
      fauxAssistantMessage('请选择答案，也可以先提问。'),
    ]);
    const firstRun = data<{ runId: string }>((await send('请出一道题。')).result);
    const [first] = await exercises(app, sessionId);
    expect(first).toMatchObject({ sessionId, courseId: teacher.courseId, status: 'pending', runId: firstRun.runId, exercise: single });
    expect(await conversation()).toMatchObject({
      exercises: [first],
      messages: expect.arrayContaining([expect.objectContaining({ role: 'assistant', runId: first.runId, text: '请选择答案，也可以先提问。' })]),
    });
    expect(events.filter(e => e.type === 'exercise.created')).toMatchObject([{ exercise: first }]);
    expect(events.filter(e => e.type === 'tool.completed' && e.toolName === 'present_exercise').map(e => e.isError)).toEqual([false, true]);
    expect(events.some(e => e.type === 'message.delta' && e.runId === first.runId)).toBe(true);

    // 旧题未作答/未跳过前，自由聊天不被阻塞，但禁止 Teacher 趁机再发新题
    provider.setResponses([toolResponse('present_exercise', fill), fauxAssistantMessage('先解释 range(4) 表示 0,1,2,3。')]);
    await send('先解释一下 range。');
    expect(await exercises(app, sessionId)).toHaveLength(1);
    expect(events.filter(e => e.type === 'tool.completed' && e.toolName === 'present_exercise').map(e => e.isError)).toEqual([false, true, true]);
    expect(await exercises(app, main.id)).toEqual([]);
    expect(await app.execute({ type: 'exercise.submit', sessionId: main.id, exerciseId: first.id, action: 'skip' }))
      .toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });

    provider.setResponses([context => {
      expect(getCurrentTools(context.messages).map(tool => tool.name)).not.toContain('present_exercise');
      return fauxAssistantMessage('收到你的答案，循环累加结果是 6。');
    }]);
    const answerCommand = { type: 'exercise.submit', requestId: 'answer-1', sessionId, exerciseId: first.id, action: 'answer', selectedOptionIds: ['B'], rationale: '0 + 1 + 2 + 3 = 6' };
    const answer = data<{ exercise: ExerciseRecord; task: Task }>(await app.execute(answerCommand));
    expect(answer.exercise).toMatchObject({ status: 'submitted', submission: { action: 'answer', selectedOptionIds: ['B'] } });
    expect(answer.task.command).toMatchObject({ type: 'message.send', requestId: answerCommand.requestId, sessionId });
    await succeeded(app, answer.task);
    expect(data(await app.execute(answerCommand))).toEqual(answer);
    expect(await app.execute({ ...answerCommand, requestId: 'answer-again' })).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });

    expect(await exercises(app, sessionId)).toEqual([answer.exercise]);
    provider.setResponses([
      context => {
        expect(getCurrentTools(context.messages).map(tool => tool.name)).toContain('present_exercise');
        return toolResponse('present_exercise', fill);
      },
      fauxAssistantMessage('试试填空。'),
    ]);
    await send('好。');
    const [, second] = await exercises(app, sessionId);
    expect(second).toMatchObject({ status: 'pending', exercise: fill });

    provider.setResponses([
      context => {
        expect(getCurrentTools(context.messages).map(tool => tool.name)).not.toContain('present_exercise');
        return fauxAssistantMessage('我们先拆解循环次数。');
      },
    ]);
    const skipped = data<{ exercise: ExerciseRecord; task: Task }>(await app.execute({ type: 'exercise.submit', sessionId, exerciseId: second.id, action: 'skip', note: '想先理解循环次数。' }));
    expect(skipped.exercise).toMatchObject({ status: 'skipped', submission: { action: 'skip', note: '想先理解循环次数。' } });
    await succeeded(app, skipped.task);
    expect(events.filter(e => e.type === 'exercise.updated')).toMatchObject([{ exercise: answer.exercise }, { exercise: skipped.exercise }]);

    const answerText = String(answer.task.command.text);
    const normalizedAnswerQuote = answerText.replace(/\s+/g, ' ');
    const skipText = String(skipped.task.command.text);
    expect((await conversation()).messages.filter(m => m.role === 'user').map(m => m.text))
      .toEqual(expect.arrayContaining([expect.stringContaining('补充理由：0 + 1 + 2 + 3 = 6'), expect.stringContaining('[暂不作答 · 跳过交互题]')]));

    provider.setResponses([
      context => {
        expect(getCurrentTools(context.messages).map(tool => tool.name)).toContain('present_exercise');
        return toolResponse('present_exercise', multi);
      },
      fauxAssistantMessage('有空再试试这题。'),
    ]);
    const thirdRun = data<{ runId: string }>((await send('我还想看一道多选。')).result);
    const [, , third] = await exercises(app, sessionId);
    expect(third).toMatchObject({ status: 'pending', runId: thirdRun.runId, exercise: multi });

    provider.setResponses([
      context => {
        expect(getCurrentTools(context.messages).map(tool => tool.name)).not.toContain('present_exercise');
        return toolResponse('read_observations', {});
      },
      context => {
        const messages = context.messages.findLast(message => message.role === 'toolResult');
        if (messages?.role !== 'toolResult') throw new Error('缺少 read_observations 结果');
        const original = JSON.parse(messages.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('')) as Array<{ entryId: string; text: string }>;
        const ref = (quote: string) => ({ entryId: original.find(message => message.text === quote)!.entryId, quote });
        return toolResponse('submit_report', {
          activityCompleted: true,
          completionSummary: '学生正确完成循环求和，跳过了一项填空。',
          criteria: [{ index: 0, assessment: 'student_answer_meets_standard', reason: '独立算出正确结果。', evidence: [{ ...ref(answerText), quote: normalizedAnswerQuote }] }],
          learningProcess: [{ topic: '循环次数', observation: '学生明确跳过填空，要求先理解循环次数。', evidence: [ref(skipText)] }],
        });
      },
      fauxAssistantMessage('教学观察已经记录。'),
      context => {
        expect(getCurrentTools(context.messages).map(tool => tool.name)).toEqual(['review_report']);
        return toolResponse('review_report', {
          criteria: [{ index: 0, assessment: 'student_answer_meets_standard', reason: '核对原始求和作答。' }],
          processFaithful: true, reason: '原始消息支持报告的两项观察。',
        });
      },
      fauxAssistantMessage('审查完成。'),
    ]);
    await succeeded(app, data<Task>(await app.execute({ type: 'session.finish', sessionId })));
    await vi.waitFor(() => expect(app.store.reports(teacher.courseId)[0]?.status).toBe('merged'));
    const [report] = app.store.reports(teacher.courseId);
    const [answerRef] = report.payload.criteria[0].evidence;
    const [skipRef] = report.payload.learningProcess![0].evidence;
    expect(answerRef.quote).toBe(normalizedAnswerQuote);
    expect(skipRef.quote).toBe(skipText);
    await expect(app.runtime.readOriginal(sessionId, answerRef.entryId)).resolves.toEqual({ role: 'user', text: answerText });
    await expect(app.runtime.readOriginal(sessionId, skipRef.entryId)).resolves.toEqual({ role: 'user', text: skipText });
    expect(await exercises(app, sessionId)).toEqual([answer.exercise, skipped.exercise, third]);

    data(await app.execute({ type: 'session.delete', sessionId, confirm: true }));
    expect(app.store.objects('exercise')).toEqual([]);
    expect(app.store.object('receipt', answerCommand.requestId)).toBeUndefined();
  });

  it('入队失败时回滚状态，重启后可读取题卡，删除教学时清除题卡', async () => {
    const { app, provider, teacher } = await setup();
    const sessionId = teacher.id;
    provider.setResponses([toolResponse('present_exercise', single), fauxAssistantMessage('请作答。')]);
    await succeeded(app, data<Task>(await app.execute({ type: 'message.send', sessionId, text: '请出题。' })));
    const [record] = await exercises(app, sessionId);
    const other = data<{ session: SessionView }>(await app.execute({ type: 'session.open-teacher', courseId: teacher.courseId, nodeId: teacher.nodeId })).session;
    expect(await app.execute({ type: 'exercise.submit', sessionId: other.id, exerciseId: record.id, action: 'skip' }))
      .toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });

    const enqueue = vi.spyOn(app.scheduler, 'enqueue').mockImplementationOnce(() => { throw new Error('Injected queue failure'); });
    try {
      expect(await app.execute({ type: 'exercise.submit', sessionId, exerciseId: record.id, action: 'skip' }))
        .toMatchObject({ ok: false, error: { code: 'RUNTIME_ERROR' } });
    } finally {
      enqueue.mockRestore();
    }
    expect(await exercises(app, sessionId)).toEqual([record]);
    await app.dispose();
    const reopened = new TeachingBackend(app.dataRoot);
    apps.push(reopened);
    expect(await exercises(reopened, sessionId)).toEqual([record]);
    data(await reopened.execute({ type: 'teaching.delete', courseId: teacher.courseId, confirm: true }));
    expect(reopened.store.objects('exercise')).toEqual([]);
  });
});
