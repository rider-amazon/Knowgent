import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { ModelSelection } from '../application/planning-ports.ts';
import { ApplicationError } from '../application/errors.ts';

export async function createModelRuntime(root: string) {
  const runtime = await ModelRuntime.create({ authPath: join(root, 'auth.json'), modelsPath: join(root, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
  // The bundled catalog has GLM through resellers/Coding Plan, not this standard mainland API.
  runtime.registerProvider('glm', {
    name: 'GLM（智谱开放平台）', api: 'openai-completions',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: '${ZHIPU_API_KEY}', authHeader: true,
    models: [{
      id: 'glm-4.7-flash', name: 'GLM-4.7-Flash', reasoning: true, input: ['text'],
      contextWindow: 204800, maxTokens: 131072,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: false,
        maxTokensField: 'max_tokens', thinkingFormat: 'zai', zaiToolStream: true,
        supportsStrictMode: false, supportsLongCacheRetention: false },
    }],
  });
  runtime.registerProvider('modelscope', {
    name: '魔搭 ModelScope', api: 'openai-completions',
    baseUrl: 'https://api-inference.modelscope.cn/v1', apiKey: '${MODELSCOPE_API_KEY}', authHeader: true,
    // IDs checked against ModelScope's public /v1/models; no paid provider suffixes.
    models: [...['DeepSeek-V4.1-Flash-1017', 'DeepSeek-V4.1-Flash', 'DeepSeek-V4-Pro-0813', 'DeepSeek-V4-Pro', 'DeepSeek-V4-Flash-0731'].map(name => ({
      id: `deepseek-ai/${name}`, name, reasoning: true, input: ['text'] as ['text'],
      contextWindow: 1000000, maxTokens: 384000,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: false,
        maxTokensField: 'max_tokens' as const, thinkingFormat: 'deepseek' as const,
        requiresReasoningContentOnAssistantMessages: true, supportsStrictMode: false,
        supportsLongCacheRetention: false },
    })), {
      id: 'Qwen/Qwen3.8-27B', name: 'Qwen3.8-27B', reasoning: true, input: ['text'],
      contextWindow: 131042, maxTokens: 16384,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: false,
        maxTokensField: 'max_tokens', thinkingFormat: 'qwen', supportsStrictMode: false,
        supportsLongCacheRetention: false },
    }],
  });
  return runtime;
}

export async function configuredModel(root: string, selection: ModelSelection, apiKey?: string) {
  const runtime = await createModelRuntime(root);
  const catalogModel = runtime.getModel(selection.provider, selection.model);
  if (!catalogModel) throw new ApplicationError('MODEL_NOT_CONFIGURED', '所选 provider/model 不在当前 Pi 模型目录中，请检查配置。');
  let model = catalogModel;
  if (selection.provider === 'groq' && selection.model.startsWith('qwen/')) {
    const outputBudget = Number(process.env.TEACHER_GROQ_MAX_OUTPUT_TOKENS ?? catalogModel.maxTokens);
    if (!Number.isInteger(outputBudget) || outputBudget < 1) {
      throw new ApplicationError('INVALID_INPUT', 'TEACHER_GROQ_MAX_OUTPUT_TOKENS 必须为正整数。');
    }
    // Groq Qwen accepts system instructions. Default to the model's advertised output limit.
    model = { ...catalogModel, maxTokens: Math.min(catalogModel.maxTokens, outputBudget),
      compat: { ...catalogModel.compat, supportsDeveloperRole: false } };
  }
  if (!await runtime.getAuth(model, {apiKey})) throw new ApplicationError('MODEL_NOT_CONFIGURED', '所选模型没有可用认证，请配置 Pi auth.json 或供应商环境变量；不要将密钥写入课程。');
  return { runtime, model };
}
