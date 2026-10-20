import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createAgentSession, createExtensionRuntime, ModelRuntime, SessionManager, SettingsManager,
} from '@earendil-works/pi-coding-agent';
import type { ResourceLoader } from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { Type } from 'typebox';
import type { RuntimeEvent, RuntimeSessionSpec, SessionRuntime } from '../application/contracts.ts';

type PiSession = Awaited<ReturnType<typeof createAgentSession>>['session'];
type Faux = ReturnType<typeof fauxProvider>;

// Offline interface driver only. Formal model configuration and business tools belong to later steps.
export class PiDemoRuntime implements SessionRuntime {
  private readonly dataRoot: string;
  private readonly sessions = new Map<string, { session: PiSession; faux: Faux; spec: RuntimeSessionSpec }>();
  constructor(dataRoot: string) { this.dataRoot = dataRoot; }

  async open(sessionId: string, spec: RuntimeSessionSpec): Promise<void> {
    await mkdir(this.dataRoot, { recursive: true });
    const faux = fauxProvider({ provider: 'teacher-interface-demo' });
    const modelRuntime = await ModelRuntime.create({
      authPath: join(this.dataRoot, 'demo-auth.json'), modelsPath: null,
      allowModelNetwork: false, refreshOnCreate: false,
    });
    modelRuntime.registerNativeProvider(faux.provider);
    const resourceLoader: ResourceLoader = {
      getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
      getSkills: () => ({ skills: [], diagnostics: [] }),
      getPrompts: () => ({ prompts: [], diagnostics: [] }),
      getThemes: () => ({ themes: [], diagnostics: [] }),
      getAgentsFiles: () => ({ agentsFiles: [] }),
      getSystemPrompt: () => `你是${spec.role}。当前为离线接口演示，不进行真实教学、掌握判断或状态更新。\n${JSON.stringify(spec)}`,
      getSystemPromptSource: () => undefined,
      getAppendSystemPrompt: () => [],
      getAppendSystemPromptSources: () => [],
      extendResources: () => {},
      reload: async () => {},
    };
    const customTools = spec.node ? [{
      name: 'read_current_node', label: '读取当前节点', description: '只读取分配给本会话的节点。',
      parameters: Type.Object({}),
      execute: async () => ({ content: [{ type: 'text' as const, text: JSON.stringify(spec.node) }], details: {} }),
    }] : [];
    const { session } = await createAgentSession({
      cwd: this.dataRoot, agentDir: this.dataRoot, modelRuntime,
      model: faux.getModel(), thinkingLevel: 'off',
      sessionManager: SessionManager.inMemory(this.dataRoot),
      settingsManager: SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false }, cacheWarming: 'off' }),
      resourceLoader, noTools: 'builtin', tools: customTools.map((tool) => tool.name), customTools,
    });
    this.sessions.set(sessionId, { session, faux, spec: structuredClone(spec) });
  }

  async send(sessionId: string, text: string, emit: (event: RuntimeEvent) => void): Promise<string> {
    const entry = this.sessions.get(sessionId);
    if (!entry) throw new Error('Runtime session missing');
    const { session, faux, spec } = entry;
    const reply = `【离线接口演示】${spec.node ? `当前节点：${spec.node.title}。` : '课程主会话。'}收到：${text}\n本轮不更新学习状态。`;
    faux.setResponses([
      ...(spec.node ? [fauxAssistantMessage(fauxToolCall('read_current_node', {}), { stopReason: 'toolUse' })] : []),
      fauxAssistantMessage(reply),
    ]);
    let settled = false;
    const unsubscribe = session.subscribe((event) => {
      if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
        emit({ type: 'text', delta: event.assistantMessageEvent.delta });
      }
      if (event.type === 'tool_execution_start') emit({ type: 'tool-start', toolCallId: event.toolCallId, toolName: event.toolName });
      if (event.type === 'tool_execution_end') emit({ type: 'tool-end', toolCallId: event.toolCallId, toolName: event.toolName, isError: event.isError });
      if (event.type === 'agent_settled') settled = true;
    });
    try {
      // prompt resolves after automatic work; do not equate a low-level agent_end with completion.
      await session.prompt(text);
      const last = session.messages.findLast((message) => message.role === 'assistant');
      if (!settled || !last || last.stopReason === 'error' || last.stopReason === 'aborted') throw new Error('Run did not settle successfully');
      return session.getLastAssistantText() ?? '';
    } finally { unsubscribe(); }
  }

  async close(sessionId: string): Promise<void> {
    const entry = this.sessions.get(sessionId);
    if (!entry) return;
    await entry.session.abort();
    entry.session.dispose();
    this.sessions.delete(sessionId);
  }
}
