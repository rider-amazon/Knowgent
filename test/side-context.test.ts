import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModelRuntime, SessionManager, convertToLlm } from '@earendil-works/pi-coding-agent';
import { getCurrentTools, getCurrentSystemPrompt } from '@earendil-works/pi-ai';
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { cloneSessionSnapshot } from '../src/adapters/pi-session-snapshot.ts';
import { PiLearningRuntime } from '../src/adapters/pi-learning-runtime.ts';
import { configuredModel } from '../src/adapters/pi-model.ts';
import type { RuntimeReference, RuntimeBindings } from '../src/application/learning-ports.ts';
import type { RuntimeSessionSpec } from '../src/application/contracts.ts';
import type { ReportPayload } from '../src/domain/reports.ts';

vi.mock('../src/adapters/pi-model.ts', () => ({ configuredModel: vi.fn() }));
const roots: string[] = []; const runtimes: PiLearningRuntime[] = [];
async function root() { const path = await mkdtemp(join(tmpdir(), 'teacher-side-context-')); roots.push(path); return path; }
beforeEach(() => { vi.stubGlobal('fetch', async () => { throw new Error('Offline context tests forbid network'); }); });
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) for (const id of ['source', 'side', 'other']) await runtime.close(id);
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  for (const path of roots.splice(0)) {
    const target = resolve(path); if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('teacher-side-context-')) throw new Error('Unsafe cleanup');
    await rm(target, { recursive: true, force: true });
  }
});
const normalize = (value: unknown) => JSON.parse(JSON.stringify(value));
describe('Pi快照复制不压缩、不改变来源', () => {
  it.each(['plain', 'compacted', 'labelled'])('%s 活动分支保留相同有效上下文与已有摘要', async (mode) => {
    const path = await root(); const directory = join(path, 'sessions');
    const source = SessionManager.create(path, directory);
    source.appendMessage({ role: 'user', content: 'EARLY_SOURCE', timestamp: Date.now() }); source.appendMessage(fauxAssistantMessage('EARLY_REPLY'));
    if (mode !== 'plain') source.appendCompaction('EXISTING_SUMMARY_NO_SECOND_COMPRESSION', null, 5000);
    source.appendMessage({ role: 'user', content: 'RECENT_SOURCE', timestamp: Date.now() }); source.appendMessage(fauxAssistantMessage('RECENT_REPLY'));
    if (mode === 'labelled') source.appendLabelChange(source.getLeafId()!, 'kept-label');
    const context = normalize(source.buildSessionContext()); const bytes = await readFile(source.getSessionFile()!, 'utf8'); const leaf = source.getLeafId();
    const side = await cloneSessionSnapshot(source, path);
    expect(side.getSessionId()).not.toBe(source.getSessionId()); expect(side.getSessionFile()).not.toBe(source.getSessionFile());
    expect(normalize(side.buildSessionContext())).toEqual(context);
    expect(side.getEntries().filter((e) => e.type === 'compaction').map((e) => e.summary)).toEqual(source.getEntries().filter((e) => e.type === 'compaction').map((e) => e.summary));
    expect(await readFile(source.getSessionFile()!, 'utf8')).toBe(bytes); expect(source.getLeafId()).toBe(leaf);
    expect(side.getHeader()?.parentSession).toBe(source.getSessionFile());
    expect((await readdir(directory)).filter((name) => name.startsWith('.clone-'))).toHaveLength(0);
    const again = SessionManager.open(side.getSessionFile()!, directory, path); expect(normalize(again.buildSessionContext())).toEqual(context);
  });
  it('创建中途失败也清理自有暂存快照，来源原文不变', async () => {
    const path = await root(); const source = SessionManager.create(path, join(path, 'sessions'));
    source.appendMessage({ role: 'user', content: 'SOURCE', timestamp: Date.now() });
    const bytes = await readFile(source.getSessionFile()!, 'utf8');
    vi.spyOn(SessionManager.prototype, 'createBranchedSession').mockImplementation(() => { throw new Error('Injected clone error'); });
    await expect(cloneSessionSnapshot(source, path)).rejects.toThrow('Injected clone error');
    expect(await readFile(source.getSessionFile()!, 'utf8')).toBe(bytes);
    expect((await readdir(join(path, 'sessions'))).filter((name) => name.startsWith('.clone-'))).toHaveLength(0);
  });
});

async function fixture(role: 'main' | 'teacher') {
  const path = await root(); const provider = fauxProvider({ provider: 'side-context-fixture' });
  const models = await ModelRuntime.create({ authPath: join(path, 'fixture-auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  models.registerNativeProvider(provider.provider); vi.mocked(configuredModel).mockResolvedValue({ runtime: models, model: provider.getModel() });
  const references = new Map<string, RuntimeReference>();
  const runtime = new PiLearningRuntime(path, (id) => references.get(id), { provider: 'offline', model: 'test' }); runtimes.push(runtime);
  const spec: RuntimeSessionSpec = { role, fixture: false, course: { goal: 'SOURCE_GOAL', depth: '基础' }, ...(role === 'teacher' ? { node: { title: 'NODE_ONLY', goal: '目标', criteria: ['标准'] } } : {}) };
  const submit = vi.fn(async (payload: unknown) => ({ id: 'report', courseId: 'course', nodeId: 'node', teacherId: 'source', routeVersion: 1, stateRevision: 1, payload: payload as ReportPayload, status: 'pending' as const, createdAt: new Date().toISOString() }));
  const review = vi.fn(async () => { throw new Error('Unexpected review'); });
  const bindings: RuntimeBindings = { submitReport: submit, reviewReport: review };
  const ref = await runtime.open('source', spec, { bindings }); references.set('source', ref);
  return { path, runtime, provider, references, spec, ref, bindings, submit, review };
}
describe('模型实际可见的侧聊上下文与权限', () => {
  it.each(['main', 'teacher'] as const)('从%s复制真实活动上下文，新增侧聊规则后不带入来源写工具', async (role) => {
    const f = await fixture(role);
    f.provider.setResponses([fauxAssistantMessage('SOURCE_REPLY')]); await f.runtime.send('source', 'SOURCE_USER_MARKER', () => {});
    const original = SessionManager.open(f.ref.file, join(f.path, 'sessions'), f.path);
    const expected = normalize(convertToLlm(original.buildSessionContext().messages)).filter((m: { role: string }) => m.role !== 'system');
    const bytes = await readFile(f.ref.file, 'utf8');
    const spec: RuntimeSessionSpec = { ...f.spec, role: 'side', sourceRole: role };
    const side = await f.runtime.open('side', spec, { cloneFrom: 'source', bindings: f.bindings }); f.references.set('side', side);
    f.provider.setResponses([(context) => {
      expect(getCurrentTools(context.messages).map((tool) => tool.name)).toEqual(['read_context']);
      expect(getCurrentSystemPrompt(context.messages)).toContain('角色：side');
      expect(getCurrentSystemPrompt(context.messages)).not.toContain('角色：teacher。');
      const visible = normalize(context.messages).filter((m: { role: string }) => m.role !== 'system');
      expect(visible.slice(0, expected.length)).toEqual(expected);
      return fauxAssistantMessage('SIDE_ONLY_REPLY');
    }]);
    await f.runtime.send('side', 'SIDE_ONLY', () => {});
    expect(await readFile(f.ref.file, 'utf8')).toBe(bytes); expect(f.submit).not.toHaveBeenCalled(); expect(f.review).not.toHaveBeenCalled();
  });
  it('继承曾成功submit的teacher历史，强制调用和恢复后都不能重获写权限', async () => {
    const f = await fixture('teacher');
    f.provider.setResponses([
      fauxAssistantMessage(fauxToolCall('submit_report', { completionSummary:'来源节点完成情况',learningProcess:[],activityCompleted: true, criteria: [{ index: 0, assessment: 'student_answer_meets_standard', reason: '来源正式回合', evidence: [{ entryId: 'x', quote: '6' }] }] }), { stopReason: 'toolUse' }),
      fauxAssistantMessage('SOURCE_SUBMITTED'),
    ]);
    await f.runtime.send('source', '显式结束', () => {}, { mode: 'finish' }); expect(f.submit).toHaveBeenCalledTimes(1);
    const spec: RuntimeSessionSpec = { ...f.spec, role: 'side', sourceRole: 'teacher' };
    const ref = await f.runtime.open('side', spec, { cloneFrom: 'source', bindings: f.bindings }); f.references.set('side', ref);
    for (const restored of [false, true]) {
      if (restored) { await f.runtime.close('side'); await f.runtime.open('side', spec, { reference: ref, bindings: f.bindings, allowEmpty: false }); }
      f.provider.setResponses([
        (context) => { expect(getCurrentTools(context.messages).map((tool) => tool.name)).toEqual(['read_context']); return fauxAssistantMessage(fauxToolCall('submit_report', {}), { stopReason: 'toolUse' }); },
        fauxAssistantMessage(fauxToolCall('review_report', {}), { stopReason: 'toolUse' }),
        fauxAssistantMessage(fauxToolCall('bash', { command: 'not-executed' }), { stopReason: 'toolUse' }),
        fauxAssistantMessage(fauxToolCall('read_context', { courseId: 'OTHER_COURSE' }), { stopReason: 'toolUse' }),
        (context) => {
          const results = context.messages.filter((m) => m.role === 'toolResult').slice(-4);
          expect(results).toHaveLength(4); expect(results.every((m) => m.role === 'toolResult' && m.isError)).toBe(true);
          return fauxAssistantMessage('所有越权尝试都被拒绝。');
        },
      ]);
      await f.runtime.send('side', '历史权限不能复用', () => {});
      await expect(f.runtime.send('side', '伪造finish', () => {}, { mode: 'finish' })).rejects.toThrow('Only teacher');
      expect(f.submit).toHaveBeenCalledTimes(1); expect(f.review).not.toHaveBeenCalled();
    }
  });
});
