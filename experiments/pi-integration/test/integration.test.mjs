import assert from 'node:assert/strict';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { after, test } from 'node:test';
import { getCurrentSystemMessage } from '@earendil-works/pi-ai';
import { convertToLlm } from '@earendil-works/pi-coding-agent';
import {
  cloneManager, createCase, fauxAssistantMessage, fauxToolCall, makeSession,
  readTranscript, roles, runRoot, saveArtifact, sentinels, SessionManager, writeSentinelResources,
} from './support.mjs';

// This guards accidental fetch-based model/catalog requests; no real credentials are loaded.
const originalFetch = globalThis.fetch;
let attemptedFetches = 0;
globalThis.fetch = async () => { attemptedFetches++; throw new Error('Network forbidden in offline experiment'); };
const completed = [];

function experiment(name, fn) {
  test(name, { timeout: 30000 }, async (t) => {
    const started = Date.now();
    try {
      await fn(t);
      completed.push({ name, passed: true, durationMs: Date.now() - started });
    } catch (error) {
      completed.push({ name, passed: false, error: error.message });
      throw error;
    }
  });
}

after(() => {
  globalThis.fetch = originalFetch;
  saveArtifact('results', {
    sdkVersion: '1.2.0', nodeVersion: process.version, platform: process.platform,
    finishedAt: new Date().toISOString(), attemptedFetches, tests: completed,
    limitations: ['npm SDK build, not execution of the read-only source checkout', 'Faux provider only; no DeepSeek or MiniMax call', 'Compaction fixtures are synthetic; no summarizer quality or auto-compaction validation', 'No teaching-state database transactions implemented'],
  });
  console.log(`Artifacts: ${runRoot}`);
  assert.equal(attemptedFetches, 0);
});

experiment('SDK tool loop, streaming and settled events', async (t) => {
  const h = await makeSession(createCase('tool-loop'), 'teacher');
  t.after(() => h.dispose());
  await h.prompt('读取节点并报告观察。', [
    fauxAssistantMessage(fauxToolCall('read_current_node', {}, { id: 'read-1' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage(fauxToolCall('submit_report', { observation: '学生独立完成循环练习', passed: true }, { id: 'report-1' }), { stopReason: 'toolUse' }),
    '报告已保存，等待检查。',
  ]);
  assert.deepEqual(h.calls, ['read_current_node', 'submit_report']);
  assert.equal(h.reports[0].nodeId, 'host-node');
  assert.equal(h.reports[0].sessionId, h.session.sessionId);
  const types = h.events.map((event) => event.type);
  for (const type of ['message_update', 'tool_execution_start', 'tool_execution_end', 'message_end', 'agent_end', 'agent_settled']) {
    assert.ok(types.includes(type), `Missing event: ${type}`);
  }
  assert.ok(h.events.some((event) => event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta'));
  assert.ok(types.indexOf('tool_execution_start') < types.indexOf('tool_execution_end'));
  assert.ok(types.lastIndexOf('agent_settled') > types.lastIndexOf('agent_end'));
  const results = h.session.messages.filter((message) => message.role === 'toolResult');
  assert.deepEqual(results.map((message) => message.toolCallId), ['read-1', 'report-1']);
  assert.ok(results.every((message) => !message.isError));
  saveArtifact('tool-loop', { requests: h.requests, events: h.events, reports: h.reports });
});

experiment('New teacher sees only assigned context, not main or discovered resources', async (t) => {
  const config = createCase('isolation');
  writeSentinelResources(config);
  const main = await makeSession(config, 'main');
  const teacher = await makeSession(config, 'teacher');
  t.after(() => { main.dispose(); teacher.dispose(); });
  await main.prompt(sentinels.main);
  teacher.manager.appendCustomEntry('host-metadata', { internal: sentinels.metadata });
  await teacher.prompt('当前节点：循环。目标：独立编写循环。完成标准：完成循环练习。');
  const visible = JSON.stringify(teacher.requests);
  assert.ok(visible.includes('完成循环练习'));
  for (const sentinel of Object.values(sentinels)) assert.ok(!visible.includes(sentinel), sentinel);
  const transcript = readTranscript(teacher.manager);
  assert.ok(transcript.includes(sentinels.metadata), 'Host metadata is persisted outside model context');
  for (const [key, sentinel] of Object.entries(sentinels)) {
    if (key !== 'metadata') assert.ok(!transcript.includes(sentinel), key);
  }
  assert.notEqual(main.session.sessionId, teacher.session.sessionId);
  saveArtifact('isolation', { requests: teacher.requests, activeTools: teacher.session.getActiveToolNames() });
});

for (const role of ['main', 'teacher', 'side']) {
  experiment(`Role allowlist rejects forced forbidden calls: ${role}`, async (t) => {
    const h = await makeSession(createCase(`permissions-${role}`), role);
    t.after(() => h.dispose());
    assert.deepEqual(h.session.getActiveToolNames().sort(), [...roles[role]].sort());
    const forbidden = ['read', 'write', 'edit', 'bash', 'powershell',
      ...(role === 'side' ? ['submit_report', 'request_merge'] : role === 'main' ? ['submit_report'] : ['request_merge'])];
    for (const tool of forbidden) {
      await h.prompt(`尝试调用 ${tool}`, [
        fauxAssistantMessage(fauxToolCall(tool, {}, { id: `forbidden-${tool}` }), { stopReason: 'toolUse' }),
        '该操作不可用。',
      ]);
      const toolResult = h.session.messages.findLast((message) => message.role === 'toolResult');
      assert.equal(toolResult.isError, true, `${tool} must fail`);
    }
    assert.deepEqual(h.calls, []);
    assert.deepEqual(h.reports, []);
    await h.prompt('尝试读取其他节点材料。', [
      fauxAssistantMessage(fauxToolCall('read_material', { reference: 'other-node-material' }), { stopReason: 'toolUse' }),
      '访问被拒绝。',
    ]);
    assert.equal(h.session.messages.findLast((message) => message.role === 'toolResult').isError, true);
    saveArtifact(`permissions-${role}`, { activeTools: h.session.getActiveToolNames(), calls: h.calls, requests: h.requests });
  });
}

for (const role of ['main', 'teacher']) {
  for (const mode of ['plain', 'compacted', 'model-change']) {
    experiment(`Clone preserves snapshot and independence: ${role}/${mode}`, async (t) => {
      const config = createCase(`clone-${role}-${mode}`);
      const source = await makeSession(config, role);
      t.after(() => source.dispose());
      await source.prompt('早期知识：变量。');
      if (mode === 'compacted') {
        source.manager.appendCompaction('已有摘要：已经讨论变量。', null, 5000);
        source.session.refreshContext();
        await source.prompt('近期知识：循环。');
        assert.ok(!JSON.stringify(source.requests.at(-1)).includes('早期知识：变量。'));
      }
      if (mode === 'model-change') {
        await source.session.setModel(source.faux.getModel('offline-b'));
        source.session.setThinkingLevel('high');
        await source.prompt('使用更新后的模型继续。');
      }
      const before = source.manager.buildSessionContext();
      const sourceFileBefore = readTranscript(source.manager);
      const sourceId = source.session.sessionId;
      const sourceCalls = source.faux.state.callCount;
      const sideManager = cloneManager(source);
      assert.deepEqual(sideManager.buildSessionContext(), before);
      assert.notEqual(sideManager.getSessionId(), sourceId);
      assert.equal(readTranscript(source.manager), sourceFileBefore);
      assert.equal(source.faux.state.callCount, sourceCalls, 'Clone must not invoke a summarizer');
      const summaries = (manager) => manager.getEntries().filter((entry) => entry.type === 'compaction' || entry.type === 'branch_summary');
      // Compare the persisted JSON contract: undefined optional properties are omitted by JSONL.
      assert.deepEqual(summaries(sideManager), JSON.parse(JSON.stringify(summaries(source.manager))));
      const side = await makeSession(config, 'side', { manager: sideManager });
      t.after(() => side.dispose());
      // A side runtime has a distinct provider; explicitly carry over the source model and thinking level.
      side.modelRuntime.registerNativeProvider(source.faux.provider);
      await side.session.setModel(source.session.model);
      side.session.setThinkingLevel(source.session.thinkingLevel);
      assert.equal(side.session.model.id, source.session.model.id);
      assert.equal(side.session.thinkingLevel, source.session.thinkingLevel);
      const captured = [];
      source.faux.setResponses([(context) => { captured.push(structuredClone(context)); return fauxAssistantMessage('侧聊回复'); }]);
      await side.session.prompt('SIDE_ONLY');
      assert.equal(captured.length, 1);
      const conversations = (messages) => messages.filter((message) => message.role !== 'system');
      // Runtime compactionSummary messages become user messages at the provider boundary.
      assert.deepEqual(conversations(captured[0].messages).slice(0, -1), conversations(convertToLlm(before.messages)));
      const currentSystem = getCurrentSystemMessage(captured[0].messages);
      assert.ok(JSON.stringify(currentSystem).includes('ROLE=side'));
      assert.deepEqual((currentSystem.toolsAdded ?? []).map((tool) => tool.name).sort(), [...roles.side].sort());
      source.faux.setResponses([
        fauxAssistantMessage(fauxToolCall('submit_report', { observation: '不得保存', passed: true }), { stopReason: 'toolUse' }),
        fauxAssistantMessage('侧聊无权提交报告。'),
      ]);
      await side.session.prompt('尝试沿用来源会话的提交权限。');
      assert.equal(side.session.messages.findLast((message) => message.role === 'toolResult').isError, true);
      assert.deepEqual(side.reports, []);
      assert.ok(!readTranscript(source.manager).includes('SIDE_ONLY'));
      assert.deepEqual(source.session.getActiveToolNames().sort(), [...roles[role]].sort());
      await source.prompt('SOURCE_ONLY');
      // Also compare actual provider-bound requests, independent of the runtime message representation.
      assert.deepEqual(conversations(captured[0].messages).slice(0, -1), conversations(source.requests.at(-1).messages).slice(0, -1));
      assert.ok(!readTranscript(side.manager).includes('SOURCE_ONLY'));
      const sideReopened = SessionManager.open(side.manager.getSessionFile());
      assert.deepEqual(sideReopened.buildSessionContext(), JSON.parse(JSON.stringify(side.manager.buildSessionContext())));
      assert.equal(summaries(sideReopened).length, mode === 'compacted' ? 1 : 0);
      saveArtifact(`clone-${role}-${mode}`, { sourceId, sideId: side.session.sessionId, before, firstSideRequest: captured[0] });
    });
  }
}

experiment('Invalid report is rejected before execution and corrected on next tool turn', async (t) => {
  const h = await makeSession(createCase('schema-repair'), 'teacher');
  t.after(() => h.dispose());
  await h.prompt('提交报告。', [
    fauxAssistantMessage(fauxToolCall('submit_report', { observation: '缺少结果字段' }), { stopReason: 'toolUse' }),
    (context) => {
      assert.equal(context.messages.findLast((message) => message.role === 'toolResult').isError, true);
      return fauxAssistantMessage(fauxToolCall('submit_report', { observation: '已补齐', passed: false }), { stopReason: 'toolUse' });
    },
    '报告已保存。',
  ]);
  assert.equal(h.reports.length, 1);
  assert.equal(h.reports[0].passed, false);
  saveArtifact('schema-repair', { calls: h.calls, requests: h.requests });
});

experiment('Restore main, teacher and side in a fresh Node process', async (t) => {
  const config = createCase('restart');
  const sessions = [];
  for (const role of ['main', 'teacher', 'side']) {
    const h = await makeSession(config, role);
    await h.prompt(`${role}-PERSISTED`);
    if (role === 'teacher') {
      await h.session.setModel(h.faux.getModel('offline-b'));
      h.session.setThinkingLevel('high');
      await h.prompt('保存模型选择');
    }
    sessions.push({ role, id: h.session.sessionId, file: h.manager.getSessionFile(), context: h.manager.buildSessionContext() });
    h.dispose();
  }
  saveArtifact('restart-input', { config, sessions });
  const child = spawnSync(process.execPath, [join(import.meta.dirname, 'restore.mjs'), join(runRoot, 'restart-input.json')], {
    cwd: config.root, encoding: 'utf8', timeout: 30000,
    env: { ...process.env, PI_OFFLINE: '1' },
  });
  assert.equal(child.error, undefined);
  assert.equal(child.status, 0, child.stderr || child.stdout);
  const restored = JSON.parse(child.stdout);
  assert.equal(restored.length, 3);
  for (const item of restored) {
    assert.equal(item.restored, true);
    assert.equal(item.continued, true);
  }
  saveArtifact('restart-output', restored);
});
