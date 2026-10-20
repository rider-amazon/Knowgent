import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createAgentSession, createExtensionRuntime, ModelRuntime, SessionManager, SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { Type } from 'typebox';

export { fauxAssistantMessage, fauxToolCall, SessionManager };

export const experimentRoot = dirname(dirname(fileURLToPath(import.meta.url)));
mkdirSync(join(experimentRoot, 'artifacts'), { recursive: true });
export const runRoot = mkdtempSync(join(experimentRoot, 'artifacts', 'run-'));
export const roles = {
  main: ['read_current_node', 'read_material', 'request_merge'],
  teacher: ['read_current_node', 'read_material', 'submit_report'],
  side: ['read_current_node', 'read_material'],
};
export const sentinels = {
  main: 'MAIN_HISTORY_NOT_FOR_TEACHER_93b0',
  other: 'UNRELATED_NODE_8ef1',
  agents: 'PROJECT_AGENTS_NOT_FOR_TEACHER_6d3c',
  skill: 'DISCOVERED_SKILL_NOT_FOR_TEACHER_f88a',
  extension: 'DISCOVERED_EXTENSION_NOT_FOR_TEACHER_0b12',
  metadata: 'HOST_METADATA_NOT_FOR_MODEL_03a1',
};

const result = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data) }], details: data });

export function explicitLoader(role) {
  const runtime = createExtensionRuntime();
  return {
    getExtensions: () => ({ extensions: [], errors: [], runtime }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => `ROLE=${role}. ${role === 'side' ? 'Free discussion only; no formal reports or state updates.' : 'Operate only through the allowed teaching tools.'}`,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  };
}

export function createCase(name) {
  const root = join(runRoot, name);
  const cwd = join(root, 'workspace');
  const agentDir = join(root, 'agent');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  return { root, cwd, agentDir };
}

export function writeSentinelResources(config) {
  writeFileSync(join(config.cwd, 'AGENTS.md'), sentinels.agents);
  writeFileSync(join(config.cwd, 'other-node.txt'), sentinels.other);
  const skillDir = join(config.cwd, '.pi', 'skills', 'sentinel');
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, 'SKILL.md'), `---\nname: sentinel\ndescription: ${sentinels.skill}\n---\n${sentinels.skill}`);
  const extensionDir = join(config.cwd, '.pi', 'extensions');
  mkdirSync(extensionDir, { recursive: true });
  // A discovered extension would throw: the explicit loader must never load it.
  writeFileSync(join(extensionDir, 'sentinel.ts'), `throw new Error('${sentinels.extension}');`);
}

export async function makeSession(config, role, options = {}) {
  const requests = [];
  const calls = [];
  const reports = [];
  const faux = fauxProvider({
    provider: `offline-${role}`,
    models: [
      { id: 'offline-a', reasoning: true, contextWindow: 128000, maxTokens: 4096 },
      { id: 'offline-b', reasoning: true, contextWindow: 128000, maxTokens: 4096 },
    ],
  });
  const modelRuntime = await ModelRuntime.create({
    authPath: join(config.agentDir, `auth-${role}.json`),
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  await modelRuntime.refresh({ allowNetwork: false });
  const sessionManager = options.manager ?? SessionManager.create(config.cwd, join(config.root, `sessions-${role}`));
  const toolDefinitions = [
    {
      name: 'read_current_node', label: 'Read current node', description: 'Read the assigned node.',
      parameters: Type.Object({}),
      execute: async () => {
        calls.push('read_current_node');
        return result({ name: '循环', goal: '能独立编写循环', criteria: ['完成一个循环练习'] });
      },
    },
    {
      name: 'read_material', label: 'Read material', description: 'Read an authorized material reference.',
      parameters: Type.Object({ reference: Type.String() }),
      execute: async (_id, params) => {
        if (params.reference !== 'current-node-material') throw new Error('Reference outside assigned node');
        calls.push('read_material');
        return result({ text: '当前节点材料' });
      },
    },
    {
      name: 'submit_report', label: 'Submit report', description: 'Submit observed teaching results, not authoritative state.',
      parameters: Type.Object({ observation: Type.String(), passed: Type.Boolean() }),
      execute: async (_id, params) => {
        assert.equal(role, 'teacher');
        calls.push('submit_report');
        reports.push({ ...params, nodeId: 'host-node', sessionId: sessionManager.getSessionId() });
        return result({ reportId: `report-${reports.length}`, status: 'saved-not-merged' });
      },
    },
    {
      name: 'request_merge', label: 'Request merge', description: 'Request checking a saved report; does not implement a database transaction in this experiment.',
      parameters: Type.Object({ reportId: Type.String() }),
      execute: async (_id, params) => {
        assert.equal(role, 'main');
        calls.push('request_merge');
        return result({ reportId: params.reportId, status: 'request-received' });
      },
    },
  ];
  const { session } = await createAgentSession({
    cwd: config.cwd,
    agentDir: config.agentDir,
    modelRuntime,
    ...(options.restoreSelection ? {} : { model: faux.getModel() }),
    ...(options.restoreSelection ? {} : { thinkingLevel: 'off' }),
    sessionManager,
    settingsManager: SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false }, cacheWarming: 'off' }),
    resourceLoader: explicitLoader(role),
    noTools: 'builtin',
    tools: roles[role],
    customTools: toolDefinitions.filter((tool) => roles[role].includes(tool.name)),
  });
  const events = [];
  const unsubscribe = session.subscribe((event) => events.push(structuredClone(event)));
  return {
    session, manager: sessionManager, modelRuntime, faux, calls, reports, requests, events,
    async prompt(text, responses = ['离线响应']) {
      faux.setResponses(responses.map((response) => (context, options, state, model) => {
        requests.push(structuredClone(context));
        return typeof response === 'function' ? response(context, options, state, model)
          : typeof response === 'string' ? fauxAssistantMessage(response) : response;
      }));
      await session.prompt(text);
      assert.equal(faux.getPendingResponseCount(), 0, 'Scripted model responses must all be consumed');
      const assistant = session.messages.findLast((message) => message.role === 'assistant');
      assert.notEqual(assistant?.stopReason, 'error', assistant?.errorMessage);
      return requests.at(-1);
    },
    dispose() { unsubscribe(); session.dispose(); },
  };
}

export function cloneManager(source) {
  // createBranchedSession changes its manager. Use another manager so the live source stays intact.
  const detached = SessionManager.open(source.manager.getSessionFile());
  const sidePath = detached.createBranchedSession(source.manager.getLeafId());
  assert.ok(sidePath);
  return SessionManager.open(sidePath);
}

export function readTranscript(manager) {
  return readFileSync(manager.getSessionFile(), 'utf8');
}

export function saveArtifact(name, data) {
  writeFileSync(join(runRoot, `${name}.json`), JSON.stringify(data, null, 2));
}
