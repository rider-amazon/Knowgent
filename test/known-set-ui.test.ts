import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { TeachingBackend } from '../src/application/backend.ts';
import { startBackendServer } from '../src/web/server.ts';

describe('轻量 Known Set 视图', () => {
  it('现有 HTTP 查询透出只读状态，旧课程省略字段', async () => {
    const root = await mkdtemp(join(tmpdir(), 'known-set-ui-'));
    const backend = new TeachingBackend(root);
    const service = await startBackendServer(backend, { token: 'known-set-ui-test' });
    try {
      backend.store.saveCourse({ id: 'concept-course', title: '概念课', goal: '目标', depth: '基础', fixture: true });
      backend.store.saveRoute({ courseId: 'concept-course', version: 1, status: 'frozen', concepts: [{ id: 'alias', name: '别名', scopeNote: '对象引用' }],
        nodes: [{ id: 'node', title: '节点', goal: '目标', criteria: ['正确计算 1 + 2 的结果'], conceptIds: ['alias'] }] });
      backend.store.setState('concept-course', { nodeId: 'node', progress: '用户跳过', mastery: '未知', revision: 0 });
      const query = async (body: object) => {
        const response = await fetch(`${service.url}/api/query`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer known-set-ui-test', Origin: service.url.replace(/\/$/, '') }, body: JSON.stringify(body) });
        expect(response.status).toBe(200); return response.json();
      };
      const skipped = await query({ type: 'route.get', courseId: 'concept-course' });
      expect(skipped).toMatchObject({ ok: true, data: { knownSet: [{ conceptId: 'alias', name: '别名', scopeNote: '对象引用', status: 'skipped', evidenceRefs: [] }] } });
      const opened = await backend.execute({ type: 'session.open-teacher', courseId: 'concept-course', nodeId: 'node' }) as { ok: true; data: { session: { id: string } } };
      expect(opened.ok).toBe(true);
      const teacherId = opened.data.session.id;
      backend.store.saveReport({ id: 'report', courseId: 'concept-course', nodeId: 'node', teacherId, routeVersion: 1, stateRevision: 0, createdAt: '2026-12-17', status: 'merged',
        payload: { activityCompleted: true, criteria: [{ index: 0, outcome: 'met', reason: '完成', evidence: [] }], conceptAssessments: [{ conceptId: 'alias', outcome: 'solid', note: '独立验证', evidence: [{ entryId: 'student', quote: '原话' }] }] } });
      const conversation = await query({ type: 'conversation.get', sessionId: teacherId });
      expect(conversation).toMatchObject({ ok: true, data: { conceptIds: ['alias'], knownSet: [{ status: 'solid', evidenceRefs: [{ nodeId: 'node', reportId: 'report', routeVersion: 1 }] }] } });
      const legacy = await query({ type: 'route.get', courseId: 'demo' });
      expect(legacy.ok).toBe(true); expect(legacy.data).not.toHaveProperty('knownSet');
    } finally {
      await service.close(); await backend.dispose();
      const target = resolve(root);
      if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('known-set-ui-')) throw new Error('Unsafe cleanup');
      await rm(target, { recursive: true, force: true });
    }
  });

  it('历史及流式消息剥离控制块，普通消息原样保留', async () => {
    const source = await readFile(new URL('../web/content.js', import.meta.url), 'utf8');
    const { stripEval, conceptBadges } = runInNewContext(source.replace(/^import .*$/gm, '').replace(/export /g, '') + '\n;({stripEval,conceptBadges})', {
      el: (tag: string, attrs: object, ...children: unknown[]) => ({ tag, attrs, children }),
    });
    for (const text of ['<eval>{"student":"partial"}</eval>\n正文', '<eval>坏 JSON</eval>\n正文', '<eval>缺闭合\n正文']) {
      expect(stripEval(text)).toBe('正文');
      for (let length = 1; length < text.indexOf('正文'); length++) expect(stripEval(text.slice(0, length), true)).toBe('');
    }
    expect(stripEval('普通正文')).toBe('普通正文');
    expect(stripEval('<eval>缺闭合')).toBe('');
    expect(conceptBadges(undefined)).toBeNull();
    expect(JSON.stringify(conceptBadges(['alias'], [{ conceptId: 'alias', name: '别名', status: 'solid' }]))).toContain('稳固');
    expect(JSON.stringify(conceptBadges(['alias'], [], [{ id: 'alias', name: '别名' }]))).toContain('未学');
  });

  it('全部 web/*.js 通过 node --check', async () => {
    const directory = new URL('../web/', import.meta.url);
    for (const file of (await readdir(directory)).filter(file => file.endsWith('.js'))) {
      await promisify(execFile)(process.execPath, ['--check', fileURLToPath(new URL(file, directory))]);
    }
  });
});
