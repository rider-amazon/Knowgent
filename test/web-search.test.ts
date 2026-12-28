import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TeachingBackend } from '../src/application/backend.ts';
import { TeachingApplication } from '../src/application/application.ts';
import { MemoryCourseReader } from '../src/adapters/memory-course-reader.ts';
import type { AppEvent, SessionRuntime } from '../src/application/contracts.ts';
import { runWebSearch, runWebFetch, validatePublicUrl } from '../src/adapters/web-search.ts';

const dirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

describe('multi-engine web search and safe web_fetch', () => {
  it('saves search provider and key in auth.json without exposing plaintext, and calls Exa', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'knowgent-search-test-'));
    dirs.push(dir);
    const app = new TeachingBackend(dir);
    try {
      const updated = await app.execute({
        type: 'settings.update',
        expectedRevision: 0,
        patch: { search: { provider: 'exa' } },
        searchApiKey: 'exa-secret-test-key',
        searchApiKeyProvider: 'exa',
      }) as { ok: boolean; data?: { search?: { provider: string }; searchKeyConfiguredByProvider?: Record<string, boolean> } };

      expect(updated.ok).toBe(true);
      expect(updated.data?.search?.provider).toBe('exa');
      expect(updated.data?.searchKeyConfiguredByProvider?.exa).toBe(true);
      expect(JSON.stringify(updated)).not.toContain('exa-secret-test-key');

      const mockFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
        results: [{ title: 'Huffman Coding', url: 'https://example.org/huffman', text: 'Greedy optimal prefix codes.' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

      const res = await app.settings.webSearch('Huffman coding', 3);
      expect(res.provider).toBe('exa');
      expect(res.results).toHaveLength(1);
      expect(res.results[0].title).toBe('Huffman Coding');
      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [calledUrl, init] = mockFetch.mock.calls[0];
      expect(String(calledUrl)).toBe('https://api.exa.ai/search');
      expect((init?.headers as Record<string, string>)['x-api-key']).toBe('exa-secret-test-key');
    } finally {
      await app.dispose();
    }
  });

  it('supports Tavily, Bocha, and keyless SearXNG', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ title: 'T1', url: 'https://a.test', content: 'Tavily snippet' }] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { webPages: { value: [{ name: 'B1', url: 'https://b.test', summary: '博查摘要' }] } } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ title: 'S1', url: 'https://s.test', content: 'SearXNG snippet' }] }), { status: 200 }));

    const t = await runWebSearch('tavily', 'q', { apiKey: 'tv-key' });
    expect(t.results[0]).toMatchObject({ title: 'T1', snippet: 'Tavily snippet' });

    const b = await runWebSearch('bocha', '哈夫曼树', { apiKey: 'bc-key' });
    expect(b.results[0]).toMatchObject({ title: 'B1', snippet: '博查摘要' });

    const s = await runWebSearch('searxng', 'q', { baseUrl: 'https://searx.example.org' });
    expect(s.results[0]).toMatchObject({ title: 'S1', snippet: 'SearXNG snippet' });
  });

  it('blocks SSRF to localhost/private IPs and strips scripts/styles in web_fetch', async () => {
    expect(() => validatePublicUrl('http://127.0.0.1:4317/api/query')).toThrow('禁止抓取本机或内网地址');
    expect(() => validatePublicUrl('http://192.168.1.1/admin')).toThrow('禁止抓取本机或内网地址');
    expect(() => validatePublicUrl('http://localhost:11434/v1')).toThrow('禁止抓取本机或内网地址');

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      '<html><head><title>Doc Title</title><style>body{color:red}</style></head><body><script>alert(1)</script><h1>Hello</h1><p>World</p></body></html>',
      { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    ));
    const page = await runWebFetch('https://example.org/doc');
    expect(page.title).toBe('Doc Title');
    expect(page.content).toContain('Hello');
    expect(page.content).toContain('World');
    expect(page.content).not.toContain('alert(1)');
    expect(page.content).not.toContain('color:red');
  });

  it('persists thinking duration, reasoning text, and web search/fetch trace on assistant messages', async () => {
    const runtime: SessionRuntime = {
      async open() { return undefined; },
      async close() {},
      async send(_id, _text, emit) {
        emit({ type: 'thinking', delta: 'Checking official docs...' });
        emit({ type: 'tool-start', toolCallId: 'tc1', toolName: 'web_search', query: 'tavily api' });
        emit({
          type: 'tool-end',
          toolCallId: 'tc1',
          toolName: 'web_search',
          isError: false,
          searched: [
            { title: 'Tavily Docs', url: 'https://www.tavily.com/docs', host: 'www.tavily.com' },
            { title: 'SearXNG', url: 'https://docs.searxng.org/', host: 'docs.searxng.org' },
          ],
        });
        emit({ type: 'tool-start', toolCallId: 'tc2', toolName: 'web_fetch', url: 'https://www.tavily.com/docs' });
        emit({
          type: 'tool-end',
          toolCallId: 'tc2',
          toolName: 'web_fetch',
          isError: false,
          opened: [{ title: 'Tavily Docs', url: 'https://www.tavily.com/docs', host: 'www.tavily.com' }],
        });
        emit({ type: 'text', delta: 'See [Tavily](https://www.tavily.com/docs).' });
        return 'See [Tavily](https://www.tavily.com/docs).';
      },
    };
    const reader = new MemoryCourseReader({
      course: { id: 'c1', title: '测试', goal: '学习基础', depth: '基础', fixture: true },
      route: { courseId: 'c1', version: 1, status: 'frozen', nodes: [{ id: 'n1', title: '节点1', goal: '目标', criteria: ['标准'] }] },
      states: [{ nodeId: 'n1', status: '未开始', revision: 0 }],
    });
    const app = new TeachingApplication(reader, runtime);
    const events: AppEvent[] = [];
    app.subscribe((e) => events.push(e));
    const opened = await app.execute({ type: 'session.open-main', courseId: 'c1' });
    expect(opened.ok).toBe(true);
    if (!opened.ok || opened.data.kind !== 'session') throw new Error('expected session');
    const sent = await app.execute({ type: 'message.send', sessionId: opened.data.session.id, text: '查一下 Tavily' });
    expect(sent.ok).toBe(true);
    expect(events.some((e) => e.type === 'thinking.delta')).toBe(true);
    expect(events.some((e) => e.type === 'tool.completed' && e.searched?.length === 2)).toBe(true);
    const conv = app.query({ type: 'conversation.get', sessionId: opened.data.session.id });
    expect(conv.ok).toBe(true);
    if (!conv.ok || conv.data.kind !== 'conversation') throw new Error('expected conversation');
    const assistant = conv.data.messages.find((m) => m.role === 'assistant');
    expect(assistant?.trace?.thinking).toBe('Checking official docs...');
    expect(assistant?.trace?.searched?.map((s) => s.host)).toEqual(['www.tavily.com', 'docs.searxng.org']);
    expect(assistant?.trace?.opened?.map((s) => s.url)).toEqual(['https://www.tavily.com/docs']);
    expect(typeof assistant?.trace?.durationMs).toBe('number');
    await app.dispose();
  });
});

describe('联网工具错误诊断和取消', () => {
  it.each([
    [401, /401.*鉴权失败/], [403, /403.*鉴权失败/],
    [429, /429.*建议稍后重试.*Retry-After: 42/],
    [404, /404.*资源或接口不存在/], [503, /503.*建议稍后重试/],
  ] as const)('搜索与抓取分类 HTTP %s', async (status, message) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status, headers: { 'Retry-After': '42' } }));
    await expect(runWebSearch('exa', '课程', { apiKey: 'test-key' })).rejects.toThrow(message);
    await expect(runWebFetch('https://example.org/page')).rejects.toThrow(message);
  });

  it('区分空结果、异常 JSON/响应结构和上游超时', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ results: [] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ url: 0 }] })))
      .mockResolvedValueOnce(new Response('<html>故障</html>'))
      .mockResolvedValueOnce(new Response('invalid JSON', { headers: { 'content-type': 'application/json' } }))
      .mockRejectedValueOnce(new DOMException('deadline', 'TimeoutError'));
    const search = () => runWebSearch('exa', '课程', { apiKey: 'test-key' });
    await expect(search()).resolves.toMatchObject({ results: [] });
    await expect(search()).rejects.toThrow(/响应解析失败/);
    await expect(search()).rejects.toThrow(/响应解析失败/);
    await expect(runWebFetch('https://example.org/data')).rejects.toThrow(/响应解析失败/);
    await expect(search()).rejects.toThrow(/超时.*建议稍后重试/);
  });

  it('外部取消立即到达搜索和抓取的 fetch 信号', async () => {
    const signals: AbortSignal[] = [];
    const mock = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      const signal = init!.signal!;
      signals.push(signal);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const controller = new AbortController();
    const search = runWebSearch('tavily', '课程', { apiKey: 'test-key', signal: controller.signal });
    const page = runWebFetch('https://example.org/data', controller.signal);
    expect(signals).toHaveLength(2);
    const results = Promise.allSettled([search, page]);
    controller.abort();
    expect(signals.every(signal => signal.aborted)).toBe(true);
    for (const result of await results) {
      expect(result).toMatchObject({ status: 'rejected', reason: { code: 'CLOSED', message: expect.stringContaining('已取消') } });
    }
    await expect(runWebFetch('https://example.org/data', controller.signal)).rejects.toMatchObject({ code: 'CLOSED' });
    expect(mock).toHaveBeenCalledTimes(2);
  });
});
