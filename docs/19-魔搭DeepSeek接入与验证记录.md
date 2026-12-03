# 魔搭 DeepSeek 接入与验证记录

日期：2026-12-03。用户授权新增魔搭 API 接入，仅接入 DeepSeek，优先 V4.1／V4，不扩展其他模型系列。

## 配置与模型

- 设置新增供应商“魔搭 ModelScope”，内部 ID 为 `modelscope`。
- 使用 `https://api-inference.modelscope.cn/v1/chat/completions`，鉴权为魔搭 Access Token；不要填到 DeepSeek 官方供应商下。
- 一份供应商 Key 对应多个模型，切换模型不需要重新保存 Key；保留 DeepSeek 官方、Groq、智谱原有配置。
- 当前本地目录来自当日魔搭公开 `GET /v1/models` 的实际列表，不依赖早期社区教程。V3.2 没有出现在该次服务列表中，因此没有加入。

| 模型 ID | 用途 |
|---|---|
| `deepseek-ai/DeepSeek-V4.1-Flash-1017` | 默认，优先新的 V4.1 更新版 |
| `deepseek-ai/DeepSeek-V4.1-Flash` | V4.1 原版，可手动切换 |
| `deepseek-ai/DeepSeek-V4-Pro-0813` | V4 Pro 更新版，可手动切换 |
| `deepseek-ai/DeepSeek-V4-Pro` | V4 Pro，可手动切换 |
| `deepseek-ai/DeepSeek-V4-Flash-0731` | V4 Flash 更新版，可手动切换 |

这些 ID 没有添加 `:DashScope` 等外部供应商后缀。模型存在于公开列表只证明平台列出了服务，不能证明某个账户有权限或赠送积分适用。实际积分扣除和并发上限以账户和平台规则为准；模型循环执行工具可能产生多次 API 请求，并非一条用户消息只调用一次。

参考：[魔搭实时模型目录](https://api-inference.modelscope.cn/v1/models)、[魔搭官方接入示例仓库](https://github.com/modelscope/hermes-modelscope-api#provider)、[V4.1 模型页](https://modelscope.cn/models/deepseek-ai/DeepSeek-V4.1-Flash/summary)、[V4 Pro 0813 模型页](https://www.modelscope.cn/models/deepseek-ai/DeepSeek-V4-Pro-0813/summary)、[DeepSeek 思考模式与工具协议](https://api-docs.deepseek.com/guides/thinking_mode/)。

## 实现

| 文件 | 内容 |
|---|---|
| `src/adapters/pi-model.ts` | 用 Pi SDK 注册魔搭供应商、5 个 DeepSeek 模型及兼容参数 |
| `src/application/settings.ts` | 独立 Key 的保存／状态、模型列举、连接完整性校验及错误分类 |
| `src/application/backend-contracts.ts` | 设置、模型查询和未保存 Key 的测试支持魔搭 |
| `web/app.js` | 魔搭供应商、默认 V4.1 Flash 1017、保存后的恢复 |
| `test/modelscope.test.ts` | 真实 SDK 经模拟上游验证密钥隔离、模型切换、工具闭环与错误 |
| `experiments/live-modelscope/smoke.mjs`、`package.json` | `npm run test:modelscope` 独立真实联调入口 |

复用 Pi 的 OpenAI 兼容流式解析，使用 `system`，不发送 `developer`、`store` 或严格工具参数。保持应用现有非思考策略，通过 DeepSeek 格式发送 `thinking.type=disabled`；如果上游仍返回 `reasoning_content`，工具结果后的请求会保留它。没有改动外部 Pi 项目或依赖源码。

模型声明采用 Pi 当前 DeepSeek V4 系列目录的 1,000,000 上下文、384,000 最大输出预算；这是客户端能力／请求预算，魔搭实际服务上限仍需真实请求验证，不等于平台承诺。不额外增加小额正式教学输出上限。连接探测独立使用最多 64 tokens、60 秒，并要求完整非空文本；仅返回思考、空白、截断都不算成功。

Key 保存于应用数据目录的 `pi/auth.json` 中独立的 `modelscope` 项，也支持 `MODELSCOPE_API_KEY`。密钥不回显、不进入课程、设置返回值或业务回执；本地认证文件沿用现有存储方式。SDK 内的金额字段为 0，表示本项目未登记魔搭美元单价，不代表平台不扣积分。

连接测试按 HTTP 状态给出认证、权限、模型不可用、积分／额度、频率／并发、上游异常等提示；不会把 429 一律判成积分耗尽，也不把原始上游报错回传网页。不会自动换模型或循环重试。

## 验证

- 类型检查、网页 JavaScript 和联调脚本语法检查通过。
- 新增 12 项魔搭针对性测试通过：草稿 Key 测试不保存，一份 Key 切换 5 个模型，独立保留 DeepSeek 官方 Key，重建后端恢复，流式工具调用保存学习目标并回传结果／思考内容，空白与截断拒绝，8 种 HTTP 错误提示不泄露原始诊断。
- 完整离线回归：13 个文件、140 项通过。沙箱中的本地 HTTP、目录联接和临时路径规范化受限，完整套件改在获准的沙箱外执行后全部通过。
- 浏览器使用独立临时数据、模拟上游和假 Key：验证魔搭选项、5 个模型、默认选中 1017、未保存测试、单行成功结果、保存后关闭再打开恢复模型与密钥状态；浏览器错误日志为空。测试服务已停止。
- 真实联调脚本在没有魔搭 Key 时安全退出，未发起计费请求；当前没有用户保存的魔搭 Key，因此尚未验证真实流式回复、账户模型权限、积分适用和真实业务工具回合。

## 使用与真实验证

1. 重新运行 `npm run start:backend` 并刷新网页。
2. 设置中选“魔搭 ModelScope”，默认模型为 DeepSeek-V4.1-Flash-1017，填写魔搭 Key。可以先测试再保存。
3. 保存后重启仍会使用已保存的模型与 Key，无需重新配置；后端自身的网页连接令牌仍按原有机制更新。
4. 执行 `npm run test:modelscope`：先验证真实流式连接，再在独立临时数据库验证主教学 `plan_learning` 工具与回复。脚本不修改用户教学数据或已保存模型，日志不输出 Key，结束时清理自己的临时目录。
5. 默认只测试 1017；需要明确验证其他条目时，可设置 `TEACHER_MODELSCOPE_MODEL_ID` 为上表完整 ID 后运行同一脚本。脚本不自动遍历全部模型，以免额外消耗积分。

真实验证通过前，不得把本次离线兼容测试记录成“魔搭已真实连通”。


## 后续补充：Qwen3.8-27B（2026-12-03）

用户先授权真实试用，随后明确要求加入模型列表。本节更新初版“仅接入 DeepSeek”的范围约定：魔搭模型列表增加 `Qwen/Qwen3.8-27B`，显示为 Qwen3.8-27B，复用 `modelscope` 下已保存的 Key。默认模型和用户已保存的选择保持原值；网页模型列表从后端读取，无需增加前端供应商或重复输入 Key。

- 使用 Pi SDK 的 Qwen 兼容参数发送 `enable_thinking=false`，使用 `system`，不发送 DeepSeek 的 `thinking` 字段、developer、store、严格工具参数或 reasoning_effort。
- 客户端上下文和最大输出预算沿用当前 Pi Qwen3.8-27B 目录的 131042／16384 tokens；魔搭实际服务限制独立执行。本轮真实主教学请求接受了该输出预算。
- 先前原生短测完成两次 HTTP 200：模型调用无副作用的探测工具，返回工具结果后正常回复；两次合计 685 tokens。
- 加入列表后，使用真实 Pi SDK 和独立临时数据库再次验证流式连接、`plan_learning` 保存学习目标及后续回复，全部通过。连接探测使用 31 tokens；此数值不包含业务回合。
- 新增回归验证 Qwen 请求字段、魔搭 Key 复用、教学工具闭环、模型选择保存和后端重建恢复。类型检查及完整离线回归通过：13 个文件、141 项测试。
- 联调脚本提示改为通用“魔搭模型”，继续使用 `TEACHER_MODELSCOPE_MODEL_ID` 选择要验证的模型，不自动遍历。

重启 `npm run start:backend`、刷新网页，在设置选择“魔搭 ModelScope”后选择 Qwen3.8-27B 并保存即可。原有 Key 无需重新填写；如果要点击网页连接测试，按现有交互规则需填写用于本次测试的 Key。

本次未修改用户教学数据或当前模型选择，也未修改外部 Pi 项目。GLM-4.7-Flash 先前只做过原生请求，返回上游 1305 繁忙，尚未加入魔搭列表。
