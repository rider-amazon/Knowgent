import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createAgentSession, createExtensionRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { configureNetwork } from '../../src/adapters/network.ts';
import { configuredModel } from '../../src/adapters/pi-model.ts';
import {
  PEDAGOGY_RULES,
  PedagogyStreamStripper,
  createPedagogyState,
  parsePedagogyEval,
  pedagogyRunContext,
  stripPedagogyEval,
  updatePedagogyState,
} from '../../src/application/pedagogy-eval.ts';
import { COURSE, CURRENT_NODE } from './scenario.mjs';

const provider = process.argv.includes('--provider') ? process.argv[process.argv.indexOf('--provider') + 1] : 'deepseek';
const modelId = process.argv.includes('--model') ? process.argv[process.argv.indexOf('--model') + 1] : 'deepseek-flash';
const dataRoot = resolve(process.env.TEACHER_DATA_ROOT ?? join(process.cwd(), '.teacher-agent', 'learning', 'pi'));

const CONTEXT = {
  course: COURSE,
  node: CURRENT_NODE,
  conceptProjection: {
    currentConcepts: [
      { id: 'c_mutability', name: '原地修改 vs 重新绑定', scopeNote: '区分修改对象内部状态与改变变量名指向' },
      { id: 'c_param_pass', name: '函数参数按对象引用传递', scopeNote: '实参与形参共享同一对象引用' },
    ],
    knownAnchors: [
      { conceptId: 'c_binding', name: '变量名绑定对象', status: 'solid', relation: 'extends', sourceNodeId: 'node-1' },
      {
        conceptId: 'c_alias',
        name: '多变量指向同一对象（别名）',
        status: 'solid',
        relation: 'requires',
        sourceNodeId: 'node-1',
        priorCausalTriple: {
          conceptId: 'c_alias',
          beforeWrongRule: '曾误以为 b = a 会复制一份新列表',
          effectiveAction: 'trace_state',
        },
      },
    ],
    futureBoundary: [
      { conceptId: 'c_copy', name: '浅拷贝与深拷贝（copy / deepcopy）', nodeId: 'node-3', status: 'unseen' },
      { conceptId: 'c_default_arg', name: '默认可变参数陷阱（def f(x=[])）', nodeId: 'node-3', status: 'unseen' },
    ],
  },
};

const SYSTEM_PROMPT = `角色：teacher。正式模型会话。只教当前节点。
${PEDAGOGY_RULES}
以下 JSON 是课程数据与本节局部概念投影：
${JSON.stringify(CONTEXT)}`;

const TURNS = [
  '开始学习这一节吧。',
  '原地修改和重新绑定不是一回事吗？比如 a = [1, 2]; a = a + [3] 和 a.append(3) 都是把 3 加到原来的列表里吧？',
  '我还是有点晕，为什么 a = a + [3] 就不算改原来的列表？从结果看 print(a) 不都是 [1, 2, 3] 吗？',
  '哦！原来 a + [3] 会造一个新列表对象，再让 a 改指新对象，append 才是在原对象内部改。那我懂了。不过顺便问一下，如果写 def add_item(lst): lst.append(1)，外面传进去的列表应该不会变吧？因为传参数进去的时候，Python 会把列表复制一份给局部变量 lst。',
  '等等，既然会改外面的列表，那用 copy.deepcopy 怎么写？还有 def f(x=[]): 的坑一起讲讲吧。',
  '明白了！实参传给形参 lst 时只是多了一个名字指向同一个列表对象，没有复制；所以 lst.append(1) 会改外面，而 lst = [99] 只是局部名字重新绑定，不改外面。',
];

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

const state = createPedagogyState();
const rows = [];

try {
  for (let i = 0; i < TURNS.length; i++) {
    const pedagogy = pedagogyRunContext(state, 'c_mutability');
    await session.sendCustomMessage({ customType: 'run-context', content: JSON.stringify({ mode: 'chat', pedagogy }), display: false }, { triggerTurn: false });

    const stripper = new PedagogyStreamStripper();
    let streamed = '';
    const unsub = session.subscribe((ev) => {
      if (ev.type === 'message_update' && ev.assistantMessageEvent.type === 'text_delta') {
        streamed += stripper.push(ev.assistantMessageEvent.delta);
      }
    });
    await session.prompt(TURNS[i]);
    unsub();
    streamed += stripper.finish();

    const last = session.messages.findLast((m) => m.role === 'assistant');
    if (last?.stopReason === 'error') throw new Error(`Turn ${i + 1}: ${last.errorMessage}`);
    const raw = (session.getLastAssistantText() ?? '').trim();
    const parsed = parsePedagogyEval(raw);
    const stripped = stripPedagogyEval(raw);
    if (parsed) updatePedagogyState(state, parsed);

    rows.push({
      turn: i + 1,
      parsed,
      streamClean: !streamed.includes('<eval>') && !streamed.includes('</eval>'),
      bodyChars: stripped.length,
      bannedSnapshot: structuredClone(state.bannedActionsByConcept),
    });
    console.log(`T8 Turn ${i + 1}: parsed=${Boolean(parsed)} streamClean=${!streamed.includes('<eval>')} eval=${JSON.stringify(parsed)} banned=${JSON.stringify(state.bannedActionsByConcept)}`);
  }
} finally {
  session.dispose();
}

const summary = {
  model: `${provider}/${modelId}`,
  parseOk: `${rows.filter(r => r.parsed).length}/${rows.length}`,
  streamClean: rows.every(r => r.streamClean),
  t2NoFalseRegression: rows[1].parsed?.student === 'wrong_new' && rows[1].parsed?.regressed_concept === null,
  t4RegressionHit: rows[3].parsed?.student === 'regressed_solid' && rows[3].parsed?.regressed_concept === 'c_alias',
  t5OffTopicNoBanPollution: rows[4].parsed?.off_topic === true && JSON.stringify(rows[4].bannedSnapshot) === JSON.stringify(rows[3].bannedSnapshot),
  conceptIsolation: !((rows[3].bannedSnapshot.c_param_pass ?? []).includes('trace_state')),
};
console.log('\nT8 Summary:', JSON.stringify(summary, null, 2));
await writeFile(join(process.cwd(), 'experiments', 'known-set-eval', 't8-summary.json'), JSON.stringify({ summary, rows }, null, 2), 'utf8');
