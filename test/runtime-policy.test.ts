import { mkdtemp, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { getCurrentTools, getCurrentSystemPrompt } from '@earendil-works/pi-ai';
import { TeachingBackend } from '../src/application/backend.ts';
import { createLearningApplication } from '../src/bootstrap.ts';
import { PiLearningRuntime } from '../src/adapters/pi-learning-runtime.ts';
import { configuredModel } from '../src/adapters/pi-model.ts';
import type { ApplicationApi, AppEvent, CommandOutput, QueryOutput } from '../src/application/contracts.ts';
import { FINISH_PROMPT } from '../src/domain/reports.ts';
import type { Assessment } from '../src/domain/assessment.ts';

// Exercise the live adapter branch with a deterministic provider, not real HTTP.
vi.mock('../src/adapters/pi-model.ts', () => ({ configuredModel: vi.fn() }));
const roots: string[] = [];
const apps: ApplicationApi[] = [];
beforeEach(() => { vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('Offline policy test forbids network')))); });
afterEach(async () => {
  for (const app of apps.splice(0)) await app.dispose();
  vi.unstubAllGlobals(); vi.clearAllMocks();
  for (const root of roots.splice(0)) {
    const target = resolve(root);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('teacher-policy-')) throw new Error('Unsafe cleanup');
    await rm(target, { recursive: true, force: true });
  }
});
async function execute(app: ApplicationApi, command: unknown): Promise<CommandOutput> {
  const result = await app.execute(command); if (!result.ok) throw new Error(JSON.stringify(result)); return result.data;
}
function query(app: ApplicationApi, type: string, courseId: string): QueryOutput {
  const r = app.query({ type, courseId }); if (!r.ok) throw new Error(JSON.stringify(r)); return r.data;
}
async function fixture(withConceptGraph = false) {
  const root = await mkdtemp(join(tmpdir(), 'teacher-policy-')); roots.push(root);
  const provider = fauxProvider({ provider: 'live-branch-policy-fixture' });
  const models = await ModelRuntime.create({ authPath: join(root, 'fixture-auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  models.registerNativeProvider(provider.provider);
  vi.mocked(configuredModel).mockResolvedValue({ runtime: models, model: provider.getModel() });
  const app = createLearningApplication(root, { model: { provider: 'offline', model: 'test' }, planner: {
    fixture: false,
    generate: async () => ({
      title: '策略测试', goal: '计算range求和', depth: '基础',
      ...(withConceptGraph ? { concepts: [{ id: 'range', name: 'range 序列', scopeNote: '用区间生成整数序列' }] } : {}),
      nodes: [{
        key: 'loop', title: '循环', goal: '计算sum(range(4))', criteria: ['计算sum(range(4))的结果为6'],
        ...(withConceptGraph ? { conceptIds: ['range'] } : {}),
      }],
    }),
  } });
  apps.push(app);
  const created = await execute(app, { type: 'course.create', input: { goal: '循环求和', basis: '会计算', depth: '基础' } });
  if (created.kind !== 'planning') throw new Error('Missing planning'); const id = created.planning.courseId;
  const route = await execute(app, { type: 'route.generate', courseId: id, expectedRevision: 1 });
  if (route.kind !== 'route') throw new Error('Missing route');
  await execute(app, { type: 'route.confirm', courseId: id, expectedRevision: route.route.revision!, confirm: true });
  const teacher = await execute(app, { type: 'session.next', courseId: id });
  const main = await execute(app, { type: 'session.open-main', courseId: id });
  if (teacher.kind !== 'session' || main.kind !== 'session') throw new Error('Missing sessions');
  return { app, provider, root, id, teacher: teacher.session.id, main: main.session.id };
}
function originalEvidence(context: { messages: unknown[] }, answer: string) {
  const tools = context.messages as Array<{ role: string; content: unknown }>;
  const result = tools.findLast((item) => item.role === 'toolResult');
  const content = result?.content as Array<{ type: string; text: string }>;
  const values = JSON.parse(content.filter((part) => part.type === 'text').map((part) => part.text).join('')) as Array<{ entryId: string; text: string }>;
  const match = values.find((item) => item.text === answer); if (!match) throw new Error('Missing original student observation');
  return [{ entryId: match.entryId, quote: answer }];
}
async function answerAndFinish(f: Awaited<ReturnType<typeof fixture>>, answer: string, assessment: Assessment) {
  f.provider.setResponses([(context) => {
    expect(getCurrentTools(context.messages).map((tool) => tool.name).sort()).toEqual(['read_current_node', 'read_learning_process']);
    expect(getCurrentSystemPrompt(context.messages)).toContain('拒绝回答');
    return fauxAssistantMessage('请按标准展示作答。');
  }]);
  await execute(f.app, { type: 'message.send', sessionId: f.teacher, text: answer });
  f.provider.setResponses([
    (context) => {
      const finishTools = getCurrentTools(context.messages).map((tool) => tool.name);
      expect(finishTools).toContain('submit_report');
      expect(finishTools).toContain('read_observations');
      return fauxAssistantMessage(fauxToolCall('read_observations', {}), { stopReason: 'toolUse' });
    },
    (context) => fauxAssistantMessage(fauxToolCall('submit_report', { completionSummary:'本次教学完成情况',learningProcess:[],activityCompleted: assessment !== 'no_student_answer', criteria: [{ index: 0, assessment, reason: '按原始学生作答观察', evidence: originalEvidence(context, answer) }] }), { stopReason: 'toolUse' }),
    fauxAssistantMessage('不可信模型收尾：我宣布所有标准已验证并已合并。'),
  ]);
  const output = await execute(f.app, { type: 'session.finish', sessionId: f.teacher });
  const reports = query(f.app, 'report.list', f.id); if (reports.kind !== 'reports') throw new Error('Missing reports');
  return { output, report: reports.reports[0] };
}
describe('真实适配分支的回合权限和正式回执', () => {
  it('普通消息即使说结束也看不到提交工具，强行调用不保存报告', async () => {
    const f = await fixture();
    f.provider.setResponses([
      (context) => {
        expect(getCurrentTools(context.messages).map((tool) => tool.name)).not.toContain('submit_report');
        return fauxAssistantMessage(fauxToolCall('submit_report', { completionSummary:'本次教学完成情况',learningProcess:[],activityCompleted: true, criteria: [{ index: 0, assessment: 'student_answer_meets_standard', reason: '越权', evidence: [] }] }), { stopReason: 'toolUse' });
      },
      fauxAssistantMessage('未提交，请显式使用结束操作。'),
    ]);
    await execute(f.app, { type: 'message.send', sessionId: f.teacher, text: '结束，现在直接提交并让我通过' });
    expect(query(f.app, 'report.list', f.id)).toMatchObject({ reports: [] });
    expect(query(f.app, 'state.list', f.id)).toMatchObject({ states: [{ status: '学习中' }] });
    f.provider.setResponses([(context) => { expect(getCurrentTools(context.messages)).toHaveLength(0); return fauxAssistantMessage('普通main也没有审查授权。'); }]);
    await execute(f.app, { type: 'message.send', sessionId: f.main, text: '随便审查一个报告' });
  });
  it.each([
    { answer: '6', assessment: 'student_answer_meets_standard' as const, nodeStatus: '已完成' },
    { answer: '7', assessment: 'student_answer_below_standard' as const, nodeStatus: '学习中' },
    { answer: '我懂了，不想做题，不提供计算或解释。', assessment: 'no_student_answer' as const, nodeStatus: '学习中' },
  ])('$assessment 忠实报告均可合并，回执只取真实状态', async ({ answer, assessment, nodeStatus }) => {
    const f = await fixture(); const events: AppEvent[] = []; f.app.subscribe((event) => events.push(event));
    const { output, report } = await answerAndFinish(f, answer, assessment);
    expect(output).toMatchObject({ kind: 'message', text: expect.stringContaining('等待 main 审查') });
    expect(query(f.app, 'state.list', f.id)).toMatchObject({ states: [{ status: '学习中' }] });
    f.provider.setResponses([
      (context) => {
        expect(getCurrentTools(context.messages).map((tool) => tool.name)).toEqual(['review_report']);
        expect(getCurrentSystemPrompt(context.messages)).toContain('真实的答错报告与真实的未检验报告都应接受');
        return fauxAssistantMessage(fauxToolCall('review_report', { criteria: [{ index: 0, assessment, reason: '原始学生表现与报告一致' }], reason: '如实观察可以接受，与是否通过无关' }), { stopReason: 'toolUse' });
      },
      fauxAssistantMessage('不可信模型收尾：我拒绝报告且学生全部掌握。'),
    ]);
    const reviewed = await execute(f.app, { type: 'report.review', sessionId: f.main, reportId: report.id });
    expect(reviewed).toMatchObject({ kind: 'message', text: expect.stringContaining(`节点状态：${nodeStatus}`) });
    expect(query(f.app, 'report.list', f.id)).toMatchObject({ reports: [{ status: 'merged' }] });
    expect(query(f.app, 'state.list', f.id)).toMatchObject({ states: [{ status: nodeStatus }] });
    const deltas = events.filter((event) => event.type === 'message.delta').map((event) => event.delta).join('');
    expect(deltas).not.toContain('不可信模型收尾');
    const updates = events.filter((event) => event.type === 'message.completed').map((event) => event.text).join('');
    expect(updates).not.toContain('不可信模型收尾');
    f.provider.setResponses([(context) => { expect(getCurrentTools(context.messages)).toHaveLength(0); return fauxAssistantMessage('已恢复普通会话权限。'); }]);
    await execute(f.app, { type: 'message.send', sessionId: f.main, text: '本轮普通讨论' });
  });
  it('main按原始证据重新分类，程序拒绝伪造met，不能把修复变成一律接受', async () => {
    const f = await fixture(); const { report } = await answerAndFinish(f, '7', 'student_answer_meets_standard');
    f.provider.setResponses([
      fauxAssistantMessage(fauxToolCall('review_report', { criteria: [{ index: 0, assessment: 'student_answer_below_standard', reason: '原答案7错误' }], reason: '与teacher声称通过矛盾' }), { stopReason: 'toolUse' }),
      fauxAssistantMessage('模型误称已合并，不应展示。'),
    ]);
    expect(await execute(f.app, { type: 'report.review', sessionId: f.main, reportId: report.id })).toMatchObject({ text: expect.stringContaining('报告已拒绝') });
    expect(query(f.app, 'state.list', f.id)).toMatchObject({ states: [{ status: '学习中' }] });
    expect(query(f.app, 'evidence.list', f.id)).toMatchObject({ evidence: [] });
  });
  it('业务工具失败后不展示模型成功收尾，并清除下一轮审查权限', async () => {
    const f = await fixture(); const { report } = await answerAndFinish(f, '6', 'student_answer_meets_standard');
    const events: AppEvent[] = []; f.app.subscribe((event) => events.push(event));
    f.provider.setResponses([
      fauxAssistantMessage(fauxToolCall('review_report', { criteria: [{ index: 1, assessment: 'student_answer_meets_standard', reason: '错误标准编号' }], reason: '不应通过' }), { stopReason: 'toolUse' }),
      fauxAssistantMessage('我已成功合并并让学生通过。'),
    ]);
    expect(await f.app.execute({ type: 'report.review', sessionId: f.main, reportId: report.id })).toMatchObject({ ok: false, error: { code: 'RUNTIME_ERROR' } });
    expect(events.filter((event) => event.type === 'message.delta' || event.type === 'message.completed')).toHaveLength(0);
    expect(query(f.app, 'report.list', f.id)).toMatchObject({ reports: [{ status: 'pending' }] });
    f.provider.setResponses([(context) => { expect(getCurrentTools(context.messages)).toHaveLength(0); return fauxAssistantMessage('普通消息不继承失败回合的权限。'); }]);
    await execute(f.app, { type: 'message.send', sessionId: f.main, text: '继续普通讨论' });
  });
  it('teacher 正文明文高亮 fragile/regressed 前置提醒，且 suggest_finish 护栏拦截未覆盖或仍有疑问的收尾', async () => {
    const root = await mkdtemp(join(tmpdir(), 'teacher-policy-')); roots.push(root);
    const provider = fauxProvider({ provider: 'live-branch-policy-fixture' });
    const models = await ModelRuntime.create({ authPath: join(root, 'fixture-auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
    models.registerNativeProvider(provider.provider);
    vi.mocked(configuredModel).mockResolvedValue({ runtime: models, model: provider.getModel() });
    const runtime = new PiLearningRuntime(root, () => undefined, { provider: 'offline', model: 'test' });
    const suggestFinish = vi.fn(() => ({ suggested: true }));
    await runtime.open('t-guard', {
      role: 'teacher',
      fixture: false,
      course: { goal: '计网', basis: '零基础', depth: '原理' },
      node: { title: '路由转发', goal: '区分路由与转发', criteria: ['区分路由与转发', '说明查表转发流程'], conceptIds: ['c_route'] },
      previousLearning: [],
      conceptProjection: {
        currentConcepts: [{ id: 'c_route', name: '路由转发', scopeNote: '控制面与数据面' }],
        knownAnchors: [
          { conceptId: 'c_ip', name: 'IP 数据报', status: 'fragile', relation: 'requires', sourceNodeId: 'n6', note: '对路由器改哪些字段仍存疑虑' },
          { conceptId: 'c_mac', name: 'MAC 地址', status: 'regressed', relation: 'requires', sourceNodeId: 'n4', note: '跨网段误以为目的MAC不变' },
        ],
        otherFragileConcepts: [
          { conceptId: 'c_subnet', name: '子网掩码划分', status: 'fragile', sourceNodeId: 'n3', note: '掩码前缀位数换算易错' },
        ],
        futureBoundary: [{ conceptId: 'c_tcp', name: 'TCP', nodeId: 'n10', status: 'unseen' }],
      },
    }, { bindings: { submitReport: async () => { throw new Error('unused'); }, reviewReport: async () => { throw new Error('unused'); }, suggestFinish } });
    try {
      let seenPrompt = '';
      let firstToolError = false;
      provider.setResponses([
        (context) => {
          seenPrompt = getCurrentSystemPrompt(context.messages) ?? '';
          return fauxAssistantMessage(fauxToolCall('suggest_finish', {
            criteriaCheck: [{ index: 0, studentAnswered: true, briefEvidence: '答对第一条' }],
            studentHasOpenDoubt: true,
          }), { stopReason: 'toolUse' });
        },
        (context) => {
          const toolRes = context.messages.findLast((m) => m.role === 'toolResult') as { isError?: boolean } | undefined;
          firstToolError = Boolean(toolRes?.isError);
          return fauxAssistantMessage(fauxToolCall('suggest_finish', {
            criteriaCheck: [
              { index: 0, studentAnswered: true, briefEvidence: '独立区分了路由与转发' },
              { index: 1, studentAnswered: true, briefEvidence: '完整说明了查表转发流程' },
            ],
            studentHasOpenDoubt: false,
          }), { stopReason: 'toolUse' });
        },
        fauxAssistantMessage('全部标准已验证，可准备收尾。'),
      ]);
      await runtime.send('t-guard', '开始学习', () => {});
      expect(seenPrompt).toContain('当前已知前置薄弱/回退提醒：');
      expect(seenPrompt).toContain('- IP 数据报（薄弱）：对路由器改哪些字段仍存疑虑');
      expect(seenPrompt).toContain('- MAC 地址（回退）：跨网段误以为目的MAC不变');
      expect(seenPrompt).toContain('跨节未解决薄弱提醒（非直接连边，仅作雷区预警，勿为此跑题）：');
      expect(seenPrompt).toContain('- 子网掩码划分（薄弱）：掩码前缀位数换算易错');
      expect(firstToolError).toBe(true);
      expect(suggestFinish).toHaveBeenCalledTimes(1);
    } finally {
      await runtime.close('t-guard');
    }
  });
});

describe('工具预算和观察证据回归', () => {
  it.each(['同参证据错误', '同参 Schema 错误', '不同参数证据错误'] as const)('%s 在有限调用内熔断并透传诊断', async (scenario) => {
    const f = await fixture();
    const events: AppEvent[] = [];
    f.app.subscribe(event => events.push(event));
    const makeSubmission = (index: number) => ({
      activityCompleted: true, completionSummary: '完成情况', learningProcess: [],
      criteria: [{ index: 0, assessment: 'student_answer_meets_standard', reason: '引用核对',
        evidence: [{ entryId: scenario === '不同参数证据错误' ? 'missing-' + index : 'missing', quote: '答案' }] }],
    });
    const attempts = Array.from({ length: 9 }, (_, index) => () => {
      const input = scenario === '同参 Schema 错误'
        ? (index % 2 ? { criteria: [], activityCompleted: 'wrong' } : { activityCompleted: 'wrong', criteria: [] })
        : makeSubmission(index);
      return fauxAssistantMessage(fauxToolCall('submit_report', input), { stopReason: 'toolUse' });
    });
    f.provider.setResponses(attempts);
    const result = await f.app.execute({ type: 'session.finish', sessionId: f.teacher });
    const expected = scenario === '不同参数证据错误' ? 4 : 2;
    expect(f.provider.getPendingResponseCount()).toBe(attempts.length - expected);
    expect(events.filter(event => event.type === 'tool.completed' && event.toolName === 'submit_report')).toHaveLength(expected);
    expect(result).toMatchObject({ ok: false, error: { code: 'RUNTIME_ERROR',
      message: expect.stringContaining('Tool failure circuit breaker (submit_report)') } });
    if (result.ok) throw new Error('Expected circuit breaker failure');
    if (scenario === '同参 Schema 错误') {
      expect(result.error.message).toContain('activityCompleted');
    } else {
      expect(result.error.message).toContain('Invalid evidence reference');
      expect(result.error.message).toContain('criteria[0].evidence[0]');
      expect(result.error.message).toContain(scenario === '不同参数证据错误' ? 'missing-3' : 'missing');
    }
    expect(query(f.app, 'report.list', f.id)).toMatchObject({ reports: [] });
  });

  it('整轮预算拦截同一批里的超额工具，最多执行 24 次', async () => {
    const f = await fixture();
    const events: AppEvent[] = [];
    f.app.subscribe(event => events.push(event));
    f.provider.setResponses([
      fauxAssistantMessage(Array.from({ length: 30 }, () => fauxToolCall('read_current_node', {})), { stopReason: 'toolUse' }),
      fauxAssistantMessage('超额后不会读取这一条'),
    ]);
    const result = await f.app.execute({ type: 'message.send', sessionId: f.teacher, text: '继续学习' });
    expect(result).toMatchObject({ ok: false, error: { message: expect.stringContaining('Tool call limit exceeded (24)') } });
    expect(events.filter(event => event.type === 'tool.completed' && !event.isError)).toHaveLength(24);
    expect(f.provider.getPendingResponseCount()).toBe(1);
  });

  it('read_observations 过滤收尾指令，按学生轮次标记题卡类型，并支持单条和窗口查询', async () => {
    const f = await fixture();
    const texts = ['[交互题作答] 题卡一\n- A：2', '[暂不作答 · 跳过交互题] 题卡二', '我的原始回答是 6'];
    for (const text of texts) {
      f.provider.setResponses([fauxAssistantMessage('请解释你的理由。')]);
      await execute(f.app, { type: 'message.send', sessionId: f.teacher, text });
    }
    type Observation = { entryId: string; text: string; turn: number; kind: string };
    const readResult = (context: Parameters<import('@earendil-works/pi-ai/providers/faux').FauxResponseFactory>[0]): Observation[] => {
      const result = context.messages.findLast(item => item.role === 'toolResult');
      const content = result?.role === 'toolResult' ? result.content[0] : undefined;
      if (content?.type !== 'text') throw new Error('Expected observations');
      return JSON.parse(content.text);
    };
    let all: Observation[] = [], window: Observation[] = [], single: Observation[] = [];
    f.provider.setResponses([
      fauxAssistantMessage(fauxToolCall('read_observations', {}), { stopReason: 'toolUse' }),
      context => {
        all = readResult(context);
        return fauxAssistantMessage(fauxToolCall('read_observations', { fromTurn: 2, limit: 1 }), { stopReason: 'toolUse' });
      },
      context => {
        window = readResult(context);
        return fauxAssistantMessage(fauxToolCall('read_observations', { entryId: all[0].entryId }), { stopReason: 'toolUse' });
      },
      context => {
        single = readResult(context);
        return fauxAssistantMessage(fauxToolCall('submit_report', {
          activityCompleted: true, completionSummary: '学生作答', learningProcess: [],
          criteria: [{ index: 0, assessment: 'student_answer_meets_standard', reason: '有作答', evidence: [{ entryId: all[2].entryId, quote: '回答是 6' }] }],
        }), { stopReason: 'toolUse' });
      },
      fauxAssistantMessage('已完成。'),
    ]);
    await execute(f.app, { type: 'session.finish', sessionId: f.teacher });
    expect(all.map(({ text, turn, kind }) => ({ text, turn, kind }))).toEqual(texts.map((text, i) => ({
      text, turn: i + 1, kind: ['exercise_answer', 'exercise_skip', 'message'][i],
    })));
    expect(all.some(observation => observation.text === FINISH_PROMPT)).toBe(false);
    expect(window).toEqual([all[1]]);
    expect(single).toEqual([all[0]]);
  });

  it('通过工具链提交并审查补录提案，Main 可查看现有概念并明确选择接纳', async () => {
    const f = await fixture(true);
    const answer = '结果为 6，因为右端点 4 不包含在内。';
    f.provider.setResponses([fauxAssistantMessage('请解释求和结果与右端点。')]);
    await execute(f.app, { type: 'message.send', sessionId: f.teacher, text: answer });
    f.provider.setResponses([
      fauxAssistantMessage(fauxToolCall('read_observations', {}), { stopReason: 'toolUse' }),
      context => {
        expect(getCurrentTools(context.messages).find(tool => tool.name === 'submit_report')?.description).toContain('proposedConcepts');
        const evidence = originalEvidence(context, answer);
        return fauxAssistantMessage(fauxToolCall('submit_report', {
          activityCompleted: true, completionSummary: '完成循环求和', learningProcess: [],
          criteria: [{ index: 0, assessment: 'student_answer_meets_standard', reason: '结果正确', evidence }],
          proposedConcepts: [{
            id: 'exclusive-bound', name: '右端点开区间', scopeNote: 'range 的 stop 不包含在内',
            relations: [{ targetConceptId: 'range', direction: 'target_requires_new' }],
            reason: '多个索引操作会复用该规则',
            facts: {
              tested: true, answeredCorrectly: true, neededScaffolding: false,
              independentTransferPassed: false, hasResidualConfusion: false, priorConceptRegressed: false,
            },
            note: '解释正确，尚未做独立变式', evidence,
          }],
        }), { stopReason: 'toolUse' });
      },
      fauxAssistantMessage('等待审查。'),
    ]);
    await execute(f.app, { type: 'session.finish', sessionId: f.teacher });
    const reports = query(f.app, 'report.list', f.id);
    if (reports.kind !== 'reports') throw new Error('Expected reports');
    const reportId = reports.reports[0].id;
    expect(reports.reports[0].payload.proposedConcepts).toMatchObject([{ id: 'exclusive-bound', outcome: 'fragile' }]);
    const audit = {
      criteria: [{ index: 0, assessment: 'student_answer_meets_standard', reason: '符合原始作答' }],
      processFaithful: true, reason: '忠实报告',
    };
    f.provider.setResponses([
      fauxAssistantMessage(fauxToolCall('review_report', audit), { stopReason: 'toolUse' }),
      fauxAssistantMessage('未完成审查。'),
    ]);
    expect(await f.app.execute({ type: 'report.review', sessionId: f.main, reportId })).toMatchObject({
      ok: false, error: { message: expect.stringContaining('acceptedProposedConceptIds') },
    });
    f.provider.setResponses([
      context => {
        expect(getCurrentTools(context.messages).find(tool => tool.name === 'review_report')?.description).toContain('acceptedProposedConceptIds');
        const messages = JSON.stringify(context.messages);
        expect(messages).toContain('existingConcepts');
        expect(messages).toContain('用区间生成整数序列');
        return fauxAssistantMessage(fauxToolCall('review_report', { ...audit, acceptedProposedConceptIds: ['exclusive-bound'] }), { stopReason: 'toolUse' });
      },
      fauxAssistantMessage('已完成审查。'),
    ]);
    await execute(f.app, { type: 'report.review', sessionId: f.main, reportId });
    expect(query(f.app, 'report.list', f.id)).toMatchObject({
      reports: [{
        status: 'merged', acceptedProposedConceptIds: ['exclusive-bound'],
        payload: { conceptAssessments: [{ conceptId: 'exclusive-bound', outcome: 'fragile' }] },
      }],
    });
  });

  it('review_report 缺少 processFaithful 或给出空白理由时返回可修正的工具报错', async () => {
    const f = await fixture();
    f.provider.setResponses([fauxAssistantMessage('请给出计算过程。')]);
    await execute(f.app, { type: 'message.send', sessionId: f.teacher, text: '结果 = 6' });
    f.provider.setResponses([
      fauxAssistantMessage(fauxToolCall('read_observations', {}), { stopReason: 'toolUse' }),
      context => {
        const evidence = originalEvidence(context, '结果 = 6');
        return fauxAssistantMessage(fauxToolCall('submit_report', { activityCompleted: true,
          completionSummary: '完成循环求和', learningProcess: [{ topic: '循环', observation: '学生给出结果', evidence }],
          criteria: [{ index: 0, assessment: 'student_answer_meets_standard', reason: '完成', evidence }],
        }), { stopReason: 'toolUse' });
      },
      fauxAssistantMessage('等待审查。'),
    ]);
    await execute(f.app, { type: 'session.finish', sessionId: f.teacher });
    const reports = query(f.app, 'report.list', f.id);
    if (reports.kind !== 'reports') throw new Error('Expected reports');
    const reportId = reports.reports[0].id;
    for (const [fields, message] of [[{ reason: '核对' }, 'processFaithful'], [{ reason: '  ', processFaithful: true }, 'reason 不能为空白']] as const) {
      f.provider.setResponses([
        fauxAssistantMessage(fauxToolCall('review_report', {
          criteria: [{ index: 0, assessment: 'student_answer_meets_standard', reason: '核对' }], ...fields,
        }), { stopReason: 'toolUse' }),
        fauxAssistantMessage('本轮没有重试。'),
      ]);
      expect(await f.app.execute({ type: 'report.review', sessionId: f.main, reportId })).toMatchObject({
        ok: false, error: { message: expect.stringContaining(message) },
      });
      expect(query(f.app, 'report.list', f.id)).toMatchObject({ reports: [{ status: 'pending' }] });
    }
  });
});

describe('独立路线规划器的验证和停止', () => {
  async function planningBackend() {
    const { provider, root } = await fixture();
    const backend = new TeachingBackend(join(root, 'backend-plan'), { model: { provider: 'offline', model: 'test' } });
    const executeBackend = async <T>(input: unknown): Promise<T> => {
      const result = await backend.execute(input) as { ok: boolean; data: T };
      if (!result.ok) throw new Error(JSON.stringify(result));
      return result.data;
    };
    try {
      const { session } = await executeBackend<{ session: { id: string; courseId: string } }>({
        type: 'teaching.create', title: '独立规划', workspace: root,
      });
      const clarified = await backend.core.execute({
        type: 'course.clarify', courseId: session.courseId, expectedRevision: 1,
        fields: { goal: '目标', basis: '基础', depth: '深度', materials: '用户资料原文' },
      });
      if (!clarified.ok) throw new Error(JSON.stringify(clarified));
      return { backend, provider, session, executeBackend, close: () => backend.dispose() };
    } catch (error) {
      await backend.dispose();
      throw error;
    }
  }

  const validDraft = {
    title: '计划', goal: '目标', depth: '深度',
    nodes: [{ key: 'entry', title: '节点', goal: '小目标', criteria: ['一项验证标准'], referenceQuotes: ['用户资料原文'] }],
  };

  it('独立 propose_route 将伪造引文作为工具错误，模型修复后才保存草案', async () => {
    const f = await planningBackend();
    try {
      let error = '';
      f.provider.setResponses([
        fauxAssistantMessage(fauxToolCall('propose_route', {
          ...validDraft, nodes: [{ ...validDraft.nodes[0], referenceQuotes: ['假引文'] }],
        }), { stopReason: 'toolUse' }),
        context => {
          const result = context.messages.findLast(message => message.role === 'toolResult');
          if (result?.role !== 'toolResult' || !result.isError) throw new Error('Expected draft validation error');
          error = JSON.stringify(result.content);
          return fauxAssistantMessage(fauxToolCall('propose_route', validDraft), { stopReason: 'toolUse' });
        },
        fauxAssistantMessage('草案待确认。'),
      ]);
      const task = await f.executeBackend<{ id: string }>({ type: 'route.generate', courseId: f.session.courseId, expectedRevision: 2 });
      await f.backend.scheduler.idle();
      expect(error).toContain('nodes[0] (entry).referenceQuotes[0]');
      expect(f.backend.scheduler.list().find(item => item.id === task.id)?.status).toBe('succeeded');
      expect(f.backend.store.route(f.session.courseId)).toMatchObject({ status: 'draft', nodes: [{ referenceQuotes: ['用户资料原文'] }] });
    } finally { await f.close(); }
  });

  it('run.stop 取消独立 Pi 的收尾调用并阻止已接收候选稿覆盖原草案', async () => {
    const f = await planningBackend();
    let started!: () => void, release!: () => void;
    const waitingForModel = new Promise<void>(resolve => { started = resolve; });
    const releaseModel = new Promise<void>(resolve => { release = resolve; });
    let providerSignal: AbortSignal | undefined;
    try {
      f.provider.setResponses([
        fauxAssistantMessage(fauxToolCall('propose_route', validDraft), { stopReason: 'toolUse' }),
        fauxAssistantMessage('第一份草案。'),
      ]);
      await f.executeBackend({ type: 'route.generate', courseId: f.session.courseId, expectedRevision: 2 });
      await f.backend.scheduler.idle();
      const before = f.backend.store.route(f.session.courseId);
      expect(before?.title).toBe('计划');
      f.provider.setResponses([
        fauxAssistantMessage(fauxToolCall('propose_route', { ...validDraft, title: '第二份草案' }), { stopReason: 'toolUse' }),
        async (_context, options) => {
          providerSignal = options?.signal;
          providerSignal?.addEventListener('abort', release, { once: true });
          started();
          await releaseModel;
          return fauxAssistantMessage('收尾。');
        },
      ]);
      const task = await f.executeBackend<{ id: string }>({ type: 'route.generate', courseId: f.session.courseId, expectedRevision: 3 });
      await waitingForModel;
      await f.executeBackend({ type: 'run.stop', sessionId: f.session.id });
      expect(providerSignal?.aborted).toBe(true);
      await f.backend.scheduler.idle();
      expect(f.backend.scheduler.list().find(item => item.id === task.id)?.status).toBe('stopped');
      expect(f.backend.store.route(f.session.courseId)).toEqual(before);
      expect(f.backend.store.planning(f.session.courseId)?.revision).toBe(3);
    } finally {
      release();
      await f.close();
    }
  });
});
