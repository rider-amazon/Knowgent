import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { ModelSelection } from '../application/planning-ports.ts';
import { ApplicationError } from '../application/errors.ts';

export async function configuredModel(root: string, selection: ModelSelection, apiKey?: string) {
  const runtime = await ModelRuntime.create({ authPath: join(root, 'auth.json'), modelsPath: join(root, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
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
