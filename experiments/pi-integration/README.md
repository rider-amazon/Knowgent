# 顺序 2：Pi 接入离线验证

验证日期：2026-10-16。面向后续接手的 Agent。

## 结论与边界

本次 13 项离线实验全部通过。当前架构所需的独立教学会话、侧聊快照复制、角色工具限制、结构化工具循环、事件输出和进程重启后恢复，均在下述 SDK 和配置下有可复现的运行证据。

这只表示顺序 2 的离线机制验证通过，不表示真实模型兼容性、完整教学系统或业务数据库一致性已经验证。没有自动进入顺序 3。

## 保护其他项目

- 参考源码目录：`D:\CODEX\Pi Prime DSH harness\harness\Pi`，属于其他项目组，仅做只读查阅。
- 参考提交：`3daa20280f6a7c7cbe0935680c9a38fdc3863005`。
- 没有在参考目录安装、构建、运行实验或修改源码。
- 实验前后抽查的六个参考文件 SHA-256 一致；该目录的 `node_modules` 和 `packages/coding-agent/dist` 仍不存在。
- 指纹证据见 [reference-integrity.json](reference-integrity.json)。这是一组抽查证据，不是全目录内容审计。

## 实际验证环境

| 项目 | 实际值 |
|---|---|
| 系统 | Windows，win32 |
| Node.js | v24.14.0 |
| npm | 11.20.0 |
| SDK | npm 发布包 `@earendil-works/pi-coding-agent@1.2.0` |
| 模型库 | `@earendil-works/pi-ai@1.2.0` |
| 工具 Schema | `typebox@1.3.27` |
| 模型 | Pi 自带 Faux 模拟 Provider；无真实模型请求 |
| 测试执行器 | Node 内置 `node:test`，无需再安装测试框架 |
| 安装方式 | `npm install --ignore-scripts --no-audit --no-fund`，依赖由 package-lock.json 锁定 |

安装的是独立 npm 发布包，没有执行参考目录的源码。发布包与参考源码声明的 SDK 版本号一致，但未证明两者逐文件相同。这里使用 Node 内置测试执行器只为缩小实验依赖，不修改已有项目测试框架选型。

## 复现

在本目录执行：

```powershell
npm ci --ignore-scripts --no-audit --no-fund --cache .npm-cache
npm test
```

依赖安装需要联网。测试本身只使用脚本化的模拟响应：模型目录网络刷新关闭，测试进程的全局 fetch 被替换为立即报错的函数；最终主测试进程记录的 fetch 尝试次数为 0。没有使用、打印或发送真实密钥，也没有真实模型费用。

fetch 防护是实验中的误调用检测，不是操作系统网络沙箱。

每次运行使用 `artifacts/run-*` 下的新目录，不覆盖已有会话。运行结果、模型实际接收的上下文、会话 JSONL 和事件记录保存在 artifacts 中。本实验数据都是构造的测试内容。

## 实验清单

| 编号 | 实验 | 通过依据 |
|---|---|---|
| 1 | SDK 工具循环及事件 | 模拟模型读取节点、提交报告、获得工具结果并回复；观察到文本增量、工具开始结束、消息结束、agent_end 与更晚的 agent_settled |
| 2 | 独立 teacher 上下文 | main 中放置无关历史；项目中放置 AGENTS、技能、扩展及其他节点哨兵；teacher 的 Provider 请求和会话没有无关内容；内部元数据可持久化但不进入模型请求 |
| 3—5 | main、teacher、侧聊工具权限 | 有效工具清单符合角色；强制模拟调用文件、命令及跨角色业务工具均产生错误；材料工具拒绝节点范围外引用 |
| 6—8 | main 的三种侧聊复制 | 未压缩、已有摘要、模型与思考等级变化三种场景下，复制的上下文相同；无新增摘要；来源与侧聊独立继续 |
| 9—11 | teacher 的三种侧聊复制 | 同上；侧聊的有效系统规则和工具集更新，强制提交报告被拒绝，不能沿用 teacher 权限 |
| 12 | 报告参数错误反馈 | 缺少必填字段的调用在工具执行前被拒绝；模拟模型收到错误后按脚本补齐，最终只执行一次提交 |
| 13 | 新进程恢复 | 关闭会话，在新 Node 子进程按文件和稳定 ID 恢复 main、teacher、侧聊；继续对话；保留模型和思考等级，未混入其他角色历史 |

最后一次全部通过的记录：

- [results.json](artifacts/run-K44XhY/results.json)：13 通过、0 失败，完成时间为北京时间 2026-10-16 21:03:44。
- [restart-output.json](artifacts/run-K44XhY/restart-output.json)：新进程恢复结果。
- 同目录的 `clone-*.json`、`permissions-*.json`、`isolation.json`、`tool-loop.json` 和 `schema-repair.json` 为具体观察结果。

最初两轮未全通过的 artifacts 也予以保留，它们不是最终结论。失败来自测试比较层次不一致：JSON 序列化省略 undefined，以及运行时 compactionSummary 在 Provider 边界转为普通消息。修正测试后，既比较持久化上下文，也比较来源与侧聊实际发往模拟 Provider 的消息，未通过修改 SDK 绕过失败。

## 后续实现必须保留的接入方式

### 独立教学会话

显式传入工作目录、应用配置目录、SessionManager、SettingsManager 和 ResourceLoader。当前实验使用自定义 ResourceLoader，返回空的扩展、技能、模板、项目上下文等资源集合，只提供明确的角色规则。

本实验验证的是这一显式配置，不是 Pi 默认创建方式。不要因此推断默认资源发现天然满足受控披露。

### 角色工具

按角色只注册必要的 customTools，再用明确的 tools 名称白名单和 `noTools: 'builtin'` 控制有效工具。工具实现还要检查数据范围。

| 角色 | 实验工具 |
|---|---|
| main | read_current_node、read_material、request_merge |
| teacher | read_current_node、read_material、submit_report |
| side | read_current_node、read_material |

这些是最小实验工具，不是最终业务 API 名称或完整权限方案。角色由应用绑定；不能接受模型自报角色后授予权限。

### 侧聊复制

1. 从已持久化的来源会话创建单独的 SessionManager，调用 `createBranchedSession` 复制当前活动分支，再打开复制文件。
2. `createBranchedSession` 会改变接收该调用的 manager，因此不要直接在正在服务来源会话的 manager 上调用。
3. 创建独立的侧聊 AgentSession，显式配置侧聊规则和受限工具。
4. 确保使用来源的模型与思考等级；不要让新会话默认配置覆盖它们。实验为隔离角色配置，先创建独立 runtime，再显式注册来源模拟 Provider 并设置模型与思考等级；这不是最终生产适配器方案。
5. 比较基础对话快照时允许角色规则、当前工具集发生预期变化；它们必须切换为侧聊权限。

复制期间没有调用模型。压缩场景使用 SessionManager 注入的固定摘要，验证的是“已有压缩状态的复制与恢复”，没有验证自动压缩触发或摘要质量。暂未验证空会话、正在生成或工具执行中创建侧聊。

### 结构化报告与结束事件

TypeBox 参数校验可以拒绝不完整的工具调用，并将错误返回工具循环。实验中的修正响应是预先写好的，不能用来计算真实模型修正成功率。

报告里的节点与会话身份由工具闭包绑定，模型只提交观察内容。实验 submit_report 在内存中收集报告并返回 saved-not-merged，不实现正式报告持久化、main 审查或数据库合并。

需要判断 Pi 不会再自动继续时，使用 agent_settled；agent_end 只是低层一次运行结束。本实验关闭自动重试和自动压缩，复杂重试场景仍未测试。

## 尚未验证

- DeepSeek、MiniMax 的真实认证、工具调用、连续调用与错误修正表现。
- 真实流式接口、自动重试、主动中止及生成过程中复制会话。
- 自动压缩触发及真实模型摘要质量。
- 空会话复制、复杂会话树、带上下文编辑等更多分支组合。
- 教学报告可靠持久化、通知恢复、数据库事务、过期报告拒绝、幂等合并。
- 正式学习状态机、课程规划质量、资料解析、CLI 和 Web 服务。
- 任意第三方扩展或内置命令工具运行时的沙箱安全性；本实验不加载它们。

## 文件说明

- `test/support.mjs`：隔离工作目录、显式资源加载器、最小角色工具及模拟模型配置。
- `test/integration.test.mjs`：13 项离线实验与结果记录。
- `test/restore.mjs`：新进程恢复并继续对话。
- `package.json`、`package-lock.json`：独立依赖配置与锁定版本。
- `.gitignore`：忽略依赖、缓存和运行产物，不删除本地实验记录。

授权范围是本目录内的最小验证；未修改 docs 中的已确认设计，没有编写正式教学业务代码，也没有派生其他 Agent。
