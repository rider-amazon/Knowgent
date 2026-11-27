import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { TeachingBackend } from '../src/application/backend.ts';
import { windowsHttpsProxy } from '../src/adapters/network.ts';

describe('Groq compatibility', () => {
  it('uses system roles for connection tests and teaching, including a completed business tool turn', async () => {
    const root = await mkdtemp(join(tmpdir(), 'teacher-groq-test-'));
    const app = new TeachingBackend(root);
    let calls = 0;
    const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      expect(request.url).toBe('https://api.groq.com/openai/v1/chat/completions');
      const body = await request.json();
      if (body.tools?.length) expect(body.max_completion_tokens).toBeGreaterThan(768);
      else expect(body.max_completion_tokens).toBe(16);
      expect(body.messages.some((m: { role: string }) => m.role === 'developer')).toBe(false);
      expect(body.messages.some((m: { role: string }) => m.role === 'system')).toBe(true);
      const toolCall = calls++ === 1;
      if (toolCall) expect(body.tools.some((t: { function: { name: string } }) => t.function.name === 'plan_learning')).toBe(true);
      if (calls === 3) expect(body.messages.some((m: { role: string }) => m.role === 'tool')).toBe(true);
      const delta = toolCall
        ? { tool_calls: [{ index: 0, id: 'plan-fixture', type: 'function', function: { name: 'plan_learning', arguments: JSON.stringify({ goal: '学习计算机组成' }) } }] }
        : { content: 'OK' };
      const chunk = { id: 'fixture', object: 'chat.completion.chunk', created: 0, model: body.model,
        choices: [{ index: 0, delta, finish_reason: toolCall ? 'tool_calls' : 'stop' }] };
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
    });
    try {
      const model = { provider: 'groq', model: 'qwen/qwen3.8-27b' };
      const saved: any = await app.execute({ type: 'settings.update', expectedRevision: 0, patch: { model }, apiKey: 'fake-groq-key', apiKeyProvider: 'groq' });
      expect(saved.ok).toBe(true);
      expect(await app.settings.test(model)).toMatchObject({ connected: true });
      const created: any = await app.execute({ type: 'teaching.create', workspace: root, title: 'Groq 回归' });
      const session = created.data.session;
      const job: any = await app.execute({ type: 'message.send', sessionId: session.id, text: '学习计算机组成' });
      await app.scheduler.idle();
      expect(app.scheduler.list().find(t => t.id === job.data.id)).toMatchObject({ status: 'succeeded' });
      expect(app.store.planning(session.courseId)?.input.goal).toBe('学习计算机组成');
      expect(calls).toBe(3);
      await app.dispose();
      const restored = new TeachingBackend(root);
      try {
        expect(await restored.settings.view()).toMatchObject({ model, keyConfiguredByProvider: { groq: true } });
        expect(await restored.settings.test(restored.settings.get().model)).toMatchObject({ connected: true });
      } finally { await restored.dispose(); }
    } finally {
      mock.mockRestore();
      await app.dispose();
      if (dirname(resolve(root)) === resolve(tmpdir()) && basename(root).startsWith('teacher-groq-test-')) await rm(root, { recursive: true, force: true });
    }
  });

  it('selects Windows HTTPS proxies without treating SOCKS or HTTP-only entries as HTTPS proxies', () => {
    expect(windowsHttpsProxy('127.0.0.1:7890')).toBe('http://127.0.0.1:7890/');
    expect(windowsHttpsProxy('http=127.0.0.1:7890;https=127.0.0.1:7891;socks=127.0.0.1:7892')).toBe('http://127.0.0.1:7891/');
    expect(windowsHttpsProxy('https=https://proxy.example:443')).toBe('https://proxy.example/');
    expect(windowsHttpsProxy('http=127.0.0.1:7890;socks=127.0.0.1:7892')).toBeUndefined();
    expect(windowsHttpsProxy('socks5://127.0.0.1:7890')).toBeUndefined();
    expect(windowsHttpsProxy('')).toBeUndefined();
  });
});
