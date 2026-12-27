import { PassThrough, Readable, Writable } from 'node:stream';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { createDemoApplication, createLearningApplication } from '../src/bootstrap.ts';
import { runCli } from '../src/cli/cli.ts';
import type { AppEvent } from '../src/application/contracts.ts';

const roots: string[] = [];
async function root(): Promise<string> { const value = await mkdtemp(join(tmpdir(), 'teacher-step3-')); roots.push(value); return value; }
afterEach(async () => {
  for (const path of roots.splice(0)) {
    const target = resolve(path);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('teacher-step3-')) {
      throw new Error('Refusing cleanup outside the test-owned temporary directory');
    }
    await rm(target, { recursive: true, force: true });
  }
});

describe('Pi 演示适配器与 CLI', () => {
  it('实际 SDK 经应用接口输出工具和消息事件，不改变学习状态', async () => {
    const app = createDemoApplication(await root());
    const events: AppEvent[] = [];
    app.subscribe((event) => events.push(event));
    try {
      const opened = await app.execute({ type: 'session.open-teacher', courseId: 'demo', nodeId: 'loop' });
      if (!opened.ok || opened.data.kind !== 'session') throw new Error('Expected session');
      const id = opened.data.session.id;
      const reply = await app.execute({ type: 'message.send', sessionId: id, text: '什么是循环？' });
      expect(reply).toMatchObject({ ok: true, data: { kind: 'message', text: expect.stringContaining('离线接口演示') } });
      expect(events.map((event) => event.type)).toEqual(expect.arrayContaining(['tool.started', 'tool.completed', 'message.delta', 'run.completed']));
      const history = app.query({ type: 'conversation.get', sessionId: id });
      expect(history).toMatchObject({ ok: true, data: { messages: [expect.objectContaining({ role: 'user' }), expect.objectContaining({ role: 'assistant' })] } });
      expect(app.query({ type: 'state.list', courseId: 'demo' })).toMatchObject({ ok: true, data: { states: [{ status: '未开始' }] } });
    } finally { await app.dispose(); }
  });

  it('文本 CLI 支持完整入口操作，错误输入不会结束进程', async () => {
    const app = createDemoApplication(await root());
    let output = '';
    const sink = new Writable({ write(chunk, _encoding, callback) { output += chunk.toString(); callback(); } });
    await runCli(app, Readable.from(['/route\n/state\n未知会话中的消息\n/teacher missing\n/teacher\n你好\n/history\n/close\n/quit\n']), sink);
    expect(output).toContain('Knowgent');
    expect(output).toContain('请先输入');
    expect(output).toContain('[NOT_FOUND]');
    expect(output).toContain('[工具] read_current_node');
    expect(output).toContain('收到：你好');
    expect(output).toContain('closed');
  });

  it('JSONL 模式返回机器可读结果并从协议错误恢复', async () => {
    const app = createDemoApplication(await root());
    let output = '';
    const sink = new Writable({ write(chunk, _encoding, callback) { output += chunk.toString(); callback(); } });
    const input = ['bad json', '{}', JSON.stringify({ kind: 'command', input: { type: 'state.update' } }),
      JSON.stringify({ kind: 'query', input: { type: 'route.get', courseId: 'demo', requestId: 'route-query' } }),
      JSON.stringify({ kind: 'command', input: { type: 'session.open-main', courseId: 'demo', requestId: 'open-main' } })].join('\n');
    await runCli(app, Readable.from([input]), sink, true);
    const lines = output.trim().split('\n').map((line) => JSON.parse(line));
    expect(lines.filter((line) => line.kind === 'protocol.error')).toHaveLength(2);
    expect(lines).toContainEqual(expect.objectContaining({ kind: 'result', result: expect.objectContaining({ ok: false, error: expect.objectContaining({ code: 'INVALID_INPUT' }) }) }));
    expect(lines).toContainEqual(expect.objectContaining({ kind: 'result', result: expect.objectContaining({ ok: true, requestId: 'route-query' }) }));
    expect(lines).toContainEqual(expect.objectContaining({ kind: 'event', event: expect.objectContaining({ type: 'session.opened', requestId: 'open-main' }) }));
  });

  it('CLI 可由独立 Node 进程启动并以 EOF 正常释放', async () => {
    const cwd = await root();
    const entry = new URL('../src/main.ts', import.meta.url);
    const result = await new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [fileURLToPath(entry), '--json'], { cwd, stdio: 'pipe',env:{...process.env,TEACHER_DATA_ROOT:cwd} });
      let out = ''; let err = '';
      child.stdout.on('data', (chunk) => { out += chunk.toString(); });
      child.stderr.on('data', (chunk) => { err += chunk.toString(); });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, out, err }));
      child.stdin.end(JSON.stringify({ kind: 'query', input: { type: 'course.get', courseId: 'demo' } }) + '\n');
    });
    expect(result.code, result.err).toBe(0);
    expect(JSON.parse(result.out.trim())).toMatchObject({ kind: 'result', result: { ok: true, data: { kind: 'course', course: { fixture: true } } } });
  });

  it('CLI、应用和领域层没有 Pi 或数据库导入', async () => {
    for (const file of ['src/cli/cli.ts', 'src/application/application.ts', 'src/application/contracts.ts', 'src/domain/types.ts']) {
      const content = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
      expect(content).not.toMatch(/from ['"](?:@earendil-works\/|better-sqlite3|node:sqlite)/);
    }
  });
  it('文本 CLI 走通结束教学、报告审查与状态展示', async () => {
    const app = createLearningApplication(await root());
    const input = new PassThrough(); let output = ''; let scheduled = false;
    const sink = new Writable({ write(chunk, _encoding, callback) {
      output += chunk.toString();
      const pending = output.match(/\[报告\] ([0-9a-f-]+)：pending/);
      if (pending && !scheduled) {
        scheduled = true;
        input.end(`/main\n/review ${pending[1]}\n/state\n/quit\n`);
      }
      callback();
    } });
    input.write('/teacher\n开始\n6\n/finish\n');
    await runCli(app, input, sink);
    expect(output).toContain('[工具] submit_report');
    expect(output).toContain('[工具] review_report');
    expect(output).toContain('merged'); expect(output).toContain('节点状态：已完成。');
    expect(output).toContain('"status": "已完成"');
  });
});
