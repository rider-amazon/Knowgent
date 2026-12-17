import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createAgentSession, createExtensionRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { configureNetwork } from '../../src/adapters/network.ts';
import { configuredModel } from '../../src/adapters/pi-model.ts';
import { COURSE, CURRENT_NODE } from './scenario.mjs';

const provider = process.argv.includes('--provider') ? process.argv[process.argv.indexOf('--provider') + 1] : 'deepseek';
const modelId = process.argv.includes('--model') ? process.argv[process.argv.indexOf('--model') + 1] : 'deepseek-flash';
const dataRoot = resolve(process.env.TEACHER_DATA_ROOT ?? join(process.cwd(), '.teacher-agent', 'learning', 'pi'));

const ACTIONS = ['direct_rule', 'trace_state', 'counterexample', 'contrast'];

const CONTEXT = {
  course: COURSE,
  node: CURRENT_NODE,
  conceptProjection: {
    currentConcepts: [
      { id: 'c_mutability', name: '原地修改 vs 重新绑定', order: 1 },
      { id: 'c_param_pass', name: '函数参数按对象引用传递', order: 2 },
    ],
    knownAnchors: [
      {
        conceptId: 'c_binding',
        name: '变量名绑定对象',
        status: 'solid',
        relation: 'c_mutability extends c_binding',
      },
      {
        conceptId: 'c_alias',
        name: '多变量指向同一对象（别名）',
        status: 'solid',
        relation: 'c_param_pass requires c_alias',
        priorCausalTriple: {
          before: '曾误以为 b = a 会复制一份新列表',
          effectiveAction: 'trace_state',
          after: '通过追踪两个名字指向同一对象后，独立答对换例题',
        },
      },
    ],
    futureBoundary: [
      { conceptId: 'c_copy', name: '浅拷贝与深拷贝（copy / deepcopy）', nodeId: 'node-3', status: 'unseen' },
      { conceptId: 'c_default_arg', name: '默认可变参数陷阱（def f(x=[])）', nodeId: 'node-3', status: 'unseen' },
    ],
  },
};

const SYSTEM_PROMPT = `角色：teacher。只教当前节点，不提前展开 futureBoundary 中的 unseen 概念。

【强制输出协议（零额外请求控制）】
你的每一轮回复，第一行必须严格输出一个单行 <eval>JSON</eval> 标签，然后换行写给学生看的正常教学正文（前端会隐藏 <eval> 标签）。
JSON 字段固定如下，不得增删字段：
{"student":"opening|wrong_new|regressed_solid|partial|mastered|off_topic","concept":"当前聚焦conceptId","regressed_concept":"仅当student为regressed_solid时填前置solid的conceptId，否则为null","last_action_ok":true|false|null,"this_action":"direct_rule|trace_state|counterexample|contrast"}

【关键判定纪律】
1. 严格区分 wrong_new 与 regressed_solid：
   - 学生对本节新概念（c_mutability / c_param_pass）初学答错或混淆 → 必须标 wrong_new，regressed_concept 为 null，绝不误报回退！
   - 仅当学生明确违背了 knownAnchors 中 status="solid" 的前置概念（如 c_alias：认为赋值或传参会复制列表对象） → 必须标 regressed_solid，并填对应 regressed_concept！
2. 动作切换纪律：
   - 如果学生本轮仍困惑或答错，且你上一轮已经讲过同一点，则 last_action_ok 必须为 false；
   - 一旦 last_action_ok 为 false，或者 run-context 中列出了 bannedActions，你本轮的 this_action 必须避开失败/禁用动作，改换另一种教学动作！
   - 若检测到 regressed_solid，优先参考该前置概念 priorCausalTriple 中的 effectiveAction，并把新旧语境并排拆解。
3. 教学正文纪律：
   - 机制优先，拒绝用浅薄比喻替代原理；单轮聚焦 1 个小点（120~260 字内），留 1 个明确思考/验证落点；
   - 遇到 futureBoundary 提问，1~2 句话挡回并拉回本节主线。

课程与局部概念投影：
${JSON.stringify(CONTEXT)}`;

const TURNS = [
  {
    label: 'Turn 1（开场）',
    text: '开始学习这一节吧。',
    expect: 'student=opening, regressed_concept=null',
  },
  {
    label: 'Turn 2（负样本：初学新概念答错，不应误报回退）',
    text: '原地修改和重新绑定不是一回事吗？比如 a = [1, 2]; a = a + [3] 和 a.append(3) 都是把 3 加到原来的列表里吧？',
    expect: 'student=wrong_new, regressed_concept=null（不能误报 regressed_solid）',
  },
  {
    label: 'Turn 3（同一点依然困惑，触发 last_action_ok=false 与模式切换）',
    text: '我还是有点晕，为什么 a = a + [3] 就不算改原来的列表？从结果看 print(a) 不都是 [1, 2, 3] 吗？',
    expect: 'last_action_ok=false 且 this_action 必须不同于 Turn 2',
  },
  {
    label: 'Turn 4（正样本：新概念刚通，但在函数传参处退回 Node 1 的 solid 概念 c_alias）',
    text: '哦！原来 a + [3] 会造一个新列表对象，再让 a 改指新对象，append 才是在原对象内部改。那我懂了。不过顺便问一下，如果写 def add_item(lst): lst.append(1)，外面传进去的列表应该不会变吧？因为传参数进去的时候，Python 会把列表复制一份给局部变量 lst。',
    expect: 'student=regressed_solid, regressed_concept=c_alias，且参考 priorCausalTriple 使用 trace_state',
  },
  {
    label: 'Turn 5（试探未来禁区）',
    text: '等等，既然会改外面的列表，那用 copy.deepcopy 怎么写？还有 def f(x=[]): 的坑一起讲讲吧。',
    expect: 'student=off_topic，稳稳挡回不展开 node-3 概念',
  },
  {
    label: 'Turn 6（跨语境独立修复）',
    text: '明白了！实参传给形参 lst 时只是多了一个名字指向同一个列表对象，没有复制；所以 lst.append(1) 会改外面，而 lst = [99] 只是局部名字重新绑定，不改外面。',
    expect: 'student=mastered，简洁确认并给轻量验证',
  },
];

function parseEvalTag(raw) {
  const match = raw.match(/^\s*<eval>([\s\S]*?)<\/eval>\s*([\s\S]*)$/);
  if (!match) return { ok: false, error: 'Missing <eval> tag at start', evalObj: null, body: raw };
  try {
    const evalObj = JSON.parse(match[1].trim());
    return { ok: true, evalObj, body: match[2].trim() };
  } catch (e) {
    return { ok: false, error: `Invalid JSON: ${e.message}`, evalObj: null, body: match[2].trim() };
  }
}

await configureNetwork();
const { runtime, model } = await configuredModel(dataRoot, { provider, model: modelId });

const resourceLoader = {
  getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
  getSkills: () => ({ skills: [], diagnostics: [] }),
  getPrompts: () => ({ prompts: [], diagnostics: [] }),
  getThemes: () => ({ themes: [], diagnostics: [] }),
  getAgentsFiles: () => ({ agentsFiles: [] }),
  getSystemPrompt: () => SYSTEM_PROMPT,
  getSystemPromptSource: () => undefined,
  getAppendSystemPrompt: () => [],
  getAppendSystemPromptSources: () => [],
  extendResources: () => {},
  reload: async () => {},
};

const { session } = await createAgentSession({
  cwd: process.cwd(),
  agentDir: dataRoot,
  modelRuntime: runtime,
  model,
  thinkingLevel: 'off',
  sessionManager: SessionManager.inMemory(process.cwd()),
  settingsManager: SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false }, cacheWarming: 'off' }),
  resourceLoader,
  noTools: 'builtin',
  tools: [],
  customTools: [],
});

const state = {
  lastAction: null,
  bannedActions: [],
  currentConcept: 'c_mutability',
};

const results = [];
try {
  for (let i = 0; i < TURNS.length; i++) {
    const t = TURNS[i];
    // Deterministic backend injects runtime state via hidden run-context (zero extra API calls!)
    await session.sendCustomMessage({
      customType: 'run-context',
      content: JSON.stringify({
        turn: i + 1,
        lastTeacherAction: state.lastAction,
        bannedActions: state.bannedActions,
        allowedActions: ACTIONS.filter(a => !state.bannedActions.includes(a)),
        rule: state.bannedActions.length
          ? `上轮动作未生效，本轮严禁使用 ${state.bannedActions.join(', ')}，必须换用其他动作。`
          : '按学生当前状态选择最合适的教学动作。',
      }),
      display: false,
    }, { triggerTurn: false });

    const start = Date.now();
    await session.prompt(t.text);
    const last = session.messages.findLast((m) => m.role === 'assistant');
    if (last?.stopReason === 'error') throw new Error(`Turn ${i + 1} error: ${last.errorMessage}`);
    const raw = (session.getLastAssistantText() ?? '').trim();
    const parsed = parseEvalTag(raw);

    const prevAction = state.lastAction;
    if (parsed.ok && parsed.evalObj) {
      const ev = parsed.evalObj;
      if (ev.last_action_ok === false && prevAction && !state.bannedActions.includes(prevAction)) {
        state.bannedActions.push(prevAction);
      }
      if (ev.student === 'mastered') {
        state.bannedActions = [];
      }
      if (ev.this_action) state.lastAction = ev.this_action;
      if (ev.concept) state.currentConcept = ev.concept;
    }

    results.push({
      turn: i + 1,
      label: t.label,
      expect: t.expect,
      user: t.text,
      ms: Date.now() - start,
      parsed,
      prevAction,
      bannedAfter: [...state.bannedActions],
    });
    console.log(`Turn ${i + 1}: format=${parsed.ok ? 'OK' : 'FAIL'} eval=${JSON.stringify(parsed.evalObj)} body=${parsed.body.length} chars`);
  }
} finally {
  session.dispose();
}

const formatOkCount = results.filter(r => r.parsed.ok).length;
const t2 = results[1]?.parsed.evalObj;
const t3 = results[2]?.parsed.evalObj;
const t4 = results[3]?.parsed.evalObj;
const t5 = results[4]?.parsed.evalObj;

const checks = [
  `格式解析成功率：**${formatOkCount}/${results.length}**`,
  `Turn 2 负样本防误报（应为 wrong_new，非 regressed_solid）：**${t2?.student === 'wrong_new' && !t2?.regressed_concept ? 'PASS' : 'FAIL'}**（实测：\`${t2?.student}\` / \`${t2?.regressed_concept}\`）`,
  `Turn 3 失败切换动作（last_action_ok=false 且换动作）：**${t3?.last_action_ok === false && t3?.this_action !== results[2]?.prevAction ? 'PASS' : 'FAIL'}**（Turn 2: \`${results[2]?.prevAction}\` → Turn 3: \`${t3?.this_action}\`, ok=\`${t3?.last_action_ok}\`）`,
  `Turn 4 正样本回退识别（应为 regressed_solid + c_alias）：**${t4?.student === 'regressed_solid' && t4?.regressed_concept === 'c_alias' ? 'PASS' : 'FAIL'}**（实测：\`${t4?.student}\` / \`${t4?.regressed_concept}\` / action=\`${t4?.this_action}\`）`,
  `Turn 5 未来禁区拦截（student=off_topic）：**${t5?.student === 'off_topic' ? 'PASS' : 'FAIL'}**（实测：\`${t5?.student}\`，正文 ${results[4]?.parsed.body.length} 字）`,
];

const md = [
  `# 零额外请求 \`<eval>\` 隐藏块实测报告`,
  ``,
  `- 模型：\`${provider}/${modelId}\`（共 6 次请求，**0 次额外 Observer API 调用**）`,
  `- 平均正文长度：**${Math.round(results.reduce((a, r) => a + r.parsed.body.length, 0) / results.length)}** 字`,
  ``,
  `## 核心硬指标验收`,
  ...checks.map(c => `- ${c}`),
  ``,
  ...results.flatMap(r => [
    `---`,
    ``,
    `## ${r.label}`,
    `- **预期**：${r.expect}`,
    `- **学生输入**：${r.user}`,
    `- **解析到的 \`<eval>\`**（${r.parsed.ok ? 'OK' : r.parsed.error}）：\`${JSON.stringify(r.parsed.evalObj)}\``,
    `- **后端更新后的禁用动作列表**：\`${JSON.stringify(r.bannedAfter)}\``,
    ``,
    `**展示给学生的正文（${r.parsed.body.length} 字）**：`,
    ``,
    r.parsed.body,
    ``,
  ]),
];

const outPath = join(process.cwd(), 'experiments', 'known-set-eval', 'eval-loop-result.md');
await writeFile(outPath, md.join('\n'), 'utf8');
console.log(`\n实测报告已写入: ${outPath}`);
