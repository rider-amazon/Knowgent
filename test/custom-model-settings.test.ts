import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TeachingBackend } from '../src/application/backend.ts';
import { configuredModel } from '../src/adapters/pi-model.ts';

const dirs: string[] = [];
afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

describe('standard 4-field model settings', () => {
  it('saves protocol, model, baseUrl and apiKey and registers dynamic providers across all 4 protocols', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'knowgent-custom-model-'));
    dirs.push(dir);
    const app = new TeachingBackend(dir);
    try {
      const updated = await app.execute({
        type: 'settings.update',
        expectedRevision: 0,
        patch: {
          model: {
            provider: 'custom',
            api: 'openai-completions',
            baseUrl: 'https://api.example.com/v1/',
            model: 'my-model-1',
          },
        },
        apiKey: 'sk-test-custom-key',
        apiKeyProvider: 'custom',
      }) as { ok: boolean; data?: { model?: unknown; keyConfigured?: boolean; keyConfiguredByProvider?: Record<string, boolean> } };

      expect(updated.ok).toBe(true);
      expect(updated.data?.model).toEqual({
        provider: 'custom',
        api: 'openai-completions',
        baseUrl: 'https://api.example.com/v1',
        model: 'my-model-1',
      });
      expect(updated.data?.keyConfigured).toBe(true);
      expect(updated.data?.keyConfiguredByProvider?.custom).toBe(true);

      for (const api of ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'] as const) {
        const { model } = await configuredModel(join(dir, 'pi'), {
          provider: 'custom',
          api,
          baseUrl: 'https://api.example.com/v1',
          model: `model-${api}`,
        });
        expect(model.api).toBe(api);
        expect(model.id).toBe(`model-${api}`);
        expect(model.baseUrl).toBe('https://api.example.com/v1');
      }
    } finally {
      await app.dispose();
    }
  });

  it('allows keyless auth for localhost endpoints and rejects invalid base URLs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'knowgent-custom-model-'));
    dirs.push(dir);
    const app = new TeachingBackend(dir);
    try {
      const { model } = await configuredModel(join(dir, 'pi'), {
        provider: 'custom',
        api: 'openai-completions',
        baseUrl: 'http://localhost:11434/v1',
        model: 'qwen2.5:14b',
      });
      expect(model.id).toBe('qwen2.5:14b');
      expect(model.baseUrl).toBe('http://localhost:11434/v1');

      const rejected = await app.execute({
        type: 'settings.update',
        expectedRevision: 0,
        patch: {
          model: {
            provider: 'custom',
            api: 'openai-completions',
            baseUrl: 'not-a-url',
            model: 'x',
          },
        },
      }) as { ok: boolean; error?: { message: string } };
      expect(rejected.ok).toBe(false);
      expect(rejected.error?.message).toContain('API Base URL 格式无效');
    } finally {
      await app.dispose();
    }
  });
});
