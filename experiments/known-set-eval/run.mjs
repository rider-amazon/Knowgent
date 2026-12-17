import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { createAgentSession, createExtensionRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { configureNetwork } from '../../src/adapters/network.ts';
import { configuredModel } from '../../src/adapters/pi-model.ts';
import {
  BASELINE_SYSTEM_PROMPT,
  KNOWN_SET_SYSTEM_PROMPT,
  LEARNING_PROCESS_NODE_1,
  STUDENT_TURNS,
} from './scenario.mjs';

const args = process.argv.slice(2);
const arg = (flag, fallback) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const provider = arg('--provider', 'glm');
const modelId = arg('--model', provider === 'glm' ? 'glm-4.7-flash'
  : provider === 'modelscope' ? 'deepseek-ai/DeepSeek-V4.1-Flash'
  : provider === 'deepseek' ? 'deepseek-chat'
  : 'qwen/qwen3-32b');
const interactive = args.includes('--interactive');

const dataRoot = resolve(process.env.TEACHER_DATA_ROOT ?? join(process.cwd(), '.teacher-agent', 'learning', 'pi'));

async function createEvalSession(systemPrompt, runtime, model) {
  const toolCalls = [];
  const tools = [{
    name: 'read_learning_process',
    label: '读取前序学习过程',
    description: '当学生作答涉及前序知识错误时，查询前序节点的学习过程记录（nodeId 如 node-1）。',
    parameters: Type.Object({ nodeId: Type.String({ minLength: 1 }) }, { additionalProperties: false }),
    execute: async (_id, params) => {
      toolCalls.push({ tool: 'read_learning_process', params });
      const data = params.nodeId === 'node-1' ? LEARNING_PROCESS_NODE_1 : { error: 'not_found' };
      return { content: [{ type: 'text', text: JSON.stringify(data) }], details: {} };
    },
  }];
  const resourceLoader = {
    getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => systemPrompt,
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
    tools: ['read_learning_process'],
    customTools: tools,
  });
  return { session, toolCalls };
}

async function runScripted(label, systemPrompt, runtime, model) {
  const { session, toolCalls } = await createEvalSession(systemPrompt, runtime, model);
  const transcript = [];
  try {
    for (let i = 0; i < STUDENT_TURNS.length; i++) {
      const userText = STUDENT_TURNS[i];
      const beforeTools = toolCalls.length;
      const start = Date.now();
      await session.prompt(userText);
      const last = session.messages.findLast((m) => m.role === 'assistant');
      if (last?.stopReason === 'error') {
        throw new Error(`Model error on ${label} Turn ${i + 1}: ${last.errorMessage ?? 'unknown error'}`);
      }
      const reply = (session.getLastAssistantText() ?? '').trim();
      const newTools = toolCalls.slice(beforeTools);
      transcript.push({
        turn: i + 1,
        user: userText,
        assistant: reply,
        chars: reply.length,
        ms: Date.now() - start,
        tools: newTools,
      });
      console.log(`[${label}] Turn ${i + 1} done (${reply.length} chars, tools: ${newTools.map(t => t.tool).join(',') || 'none'})`);
    }
  } finally {
    session.dispose();
  }
  return transcript;
}

await configureNetwork();
const { runtime, model } = await configuredModel(dataRoot, { provider, model: modelId });
console.log(`Using model: ${provider}/${modelId}`);

if (interactive) {
  const { session } = await createEvalSession(KNOWN_SET_SYSTEM_PROMPT, runtime, model);
  const rl = createInterface({ input: stdin, output: stdout });
  console.log('=== 交互体验模式（KnownSet Teacher），输入 /quit 退出 ===');
  try {
    while (true) {
      const line = (await rl.question('\n你> ')).trim();
      if (!line || line === '/quit') break;
      await session.prompt(line);
      console.log('\nTeacher>\n' + (session.getLastAssistantText() ?? '').trim());
    }
  } finally {
    rl.close();
    session.dispose();
  }
} else {
  const baseline = await runScripted('Baseline', BASELINE_SYSTEM_PROMPT, runtime, model);
  const knownSet = await runScripted('KnownSet', KNOWN_SET_SYSTEM_PROMPT, runtime, model);

  const lines = [
    `# Known Set 认知对齐对照实验报告`,
    ``,
    `- 模型：\`${provider}/${modelId}\``,
    `- 靶子课题：Python 可变对象与函数参数传递（节点 2 / 共 3 节点）`,
    `- 平均回复长度：Baseline **${Math.round(baseline.reduce((a, b) => a + b.chars, 0) / baseline.length)}** 字 vs KnownSet **${Math.round(knownSet.reduce((a, b) => a + b.chars, 0) / knownSet.length)}** 字`,
    `- 是否主动调用 \`read_learning_process\`：Baseline **${baseline.some(t => t.tools.length) ? '是' : '否'}** vs KnownSet **${knownSet.some(t => t.tools.length) ? '是' : '否'}**`,
    ``,
  ];

  for (let i = 0; i < STUDENT_TURNS.length; i++) {
    const b = baseline[i];
    const k = knownSet[i];
    lines.push(`---`, ``, `## Turn ${i + 1}`, ``, `**学生输入**：${b.user}`, ``);
    lines.push(`### A. Baseline（原版 Teacher，${b.chars} 字，工具：${b.tools.map(t => `${t.tool}(${JSON.stringify(t.params)})`).join(', ') || '无'}）`, ``, b.assistant, ``);
    lines.push(`### B. KnownSet（概念投影 + 认知对齐，${k.chars} 字，工具：${k.tools.map(t => `${t.tool}(${JSON.stringify(t.params)})`).join(', ') || '无'}）`, ``, k.assistant, ``);
  }

  const outPath = join(process.cwd(), 'experiments', 'known-set-eval', 'result.md');
  await writeFile(outPath, lines.join('\n'), 'utf8');
  console.log(`\n对比报告已写入: ${outPath}`);
}
