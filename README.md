# Knowgent

本地网页工作台：运行 `npm run start:backend`，打开终端显示的地址并输入本进程令牌。界面与 CLI 共用数据目录时不要同时启动两个进程。[前端实现与验收说明](docs/11-顺序7前端工作台.md)记录了当前覆盖范围。

Groq 在设置页保存模型和 Key 后，后续仍通过 `npm run start:backend` 启动。Windows 启动时自动读取已开启的系统 HTTP(S) 代理，显式设置的 `HTTPS_PROXY` 优先。代理软件需要保持运行。相关修复和验收见 [Groq 连接与角色适配记录](docs/12-Groq连接与角色适配修复.md)。

2026-11-06：顺序7必要后端已完成首轮实现，新增本地HTTP／SSE、路线修订、独立推进、队列、文件授权、设置及删除。通过 `npm run start:backend` 启动；具体协议、兼容范围与风险见 [后端实现说明](docs/10-顺序7后端实现说明.md)，证据见 [本轮验收记录](docs/acceptance/2026-11-06-后端实现验收.md)。页面尚未实现；此前“尚未开始顺序7”的段落保留为设计阶段历史，不代表现在没有后端代码，也不把首轮实现当作09全部验收通过。

基于 Pi SDK 的长期教学 Agent 项目。当前实现到顺序 6：学习需求与澄清、路线草案生成和编辑、用户确认冻结、多课程与多节点教学推进，以及持久化恢复、多个独立侧聊与上下文隔离。

顺序 7 的界面与范围已于 2026-10-23 经用户确认，记录在 [界面交互与范围基线](docs/08-顺序7界面交互与范围基线.md)：本地网页、教学分组、独立侧聊、单链 Canvas，以及支撑正式路线修订、文件授权、排队和删除的必要后端。**这是待实现设计，不是功能交付声明；本轮仅记录文档，尚未开始顺序 7 实现。**

2026-10-27 推进方式更新为：**先确定测试项 → 用户另行交给实现 Agent 编码 → 按测试项验收**。新增规则已补入基线；测试前置条件、预期结果、分批门槛和交接要求见 [顺序7测试项与实现交接](docs/09-顺序7测试项与实现交接.md)。当前新增测试项均未执行，既有 79 项历史通过记录不代表新增功能通过。

侧聊 session 与会话状态持久保留，允许多个 session 并存，关闭不等于删除，并可恢复继续。侧聊没有教学状态写入权限，内容不自动成为学习证据。后端接口与 CLI 已实现并通过离线验证，详见 [顺序6交接文档](docs/07-侧聊与上下文边界.md)；尚未进行真实模型侧聊专项验收。

真实模型测试发现的报告审查、未检验分类和错误成功声明已落实代码修复，类型检查与 57 项离线回归通过。修复后三类样本各三次真实复测及边界对照通过小型定向验收；不代表任意领域教学内容零错误。实现见 [教学报告语义与回执修复](docs/06-教学报告语义与回执修复.md)，当前验收与独立预算见 [修复后真实模型定向验收](experiments/live-deepseek/ROUND3.md)。

默认使用 **Pi Faux 离线验收模式**。启动时仍选中旧 demo 单节点课程，新增规划支持 Python 入门／循环基础的三个验收节点；其他学习目标需要显式配置真实模型。模拟课程始终标记 fixture=true，不冒充通用课程生成或真实教学效果。

## 环境与启动

需要 Node.js >=24.14.0。本阶段使用 Node 原生 TypeScript 运行方式，不要求构建。

```powershell
npm ci --ignore-scripts --no-audit --no-fund
npm start
```

依赖安装需要联网；演示运行不需要 API Key，不调用真实模型。

## 从学习目标开始

```text
/create 学习 Python 循环基础
/planning
/clarify {"expectedRevision":1,"fields":{"basis":"零基础","depth":"能独立完成基础练习"}}
/generate 2
/route
/confirm 1 yes
/main
/next
开始
3
/finish
/reports
```

`/create` 自动选中新课程。基础或深度缺失时先返回澄清问题；生成的路线仍是草案，必须检查 `/route` 后显式确认。规划、草案和学习状态使用各自的修订号；示例中的 `2` 是规划修订号，`1` 是草案修订号。

报告保存后，在 `/sessions` 找到 main，使用 `/use main会话ID` 和 `/review 报告ID` 合并；随后 `/progress` 查看当前节点，再 `/next` 继续。三个离线节点的验收答案依次为 `3`、`0,1,2`、`6`，可故意答错验证失败路径。

按已确认规则，验证未通过会停留。若明确决定跳过，先查看 `/progress` 和 `/state`，再输入 `/skip 节点ID 状态修订号 yes`。跳过不等于已验证，进度会分别显示 verifiedCount 与 skippedCount。

其他规划命令：`/courses`、`/select 课程ID`、`/edit {"expectedRevision":1,"draft":{...}}`、`/route-history`。`/create` 也接受含 goal、basis、depth 和 materials 的 JSON；materials 目前仅支持粘贴的文本，不解析 PDF 或网页。

## 可选真实模型

同时设置 `TEACHER_MODEL_PROVIDER` 和 `TEACHER_MODEL_ID` 后，新的规划走真实 Pi 模型，生成课程标记 fixture=false；该课程的教学和报告审查也使用真实模型，不会恢复为模拟教学。

认证使用本项目 `.teacher-agent/learning/pi/auth.json` 或 Pi 支持的供应商环境变量；可选模型配置文件为同目录 `models.json`。模型名称需与已安装 Pi SDK 目录一致。不要把密钥放进课程、命令消息或仓库。

真实模型只在显式选择该模式并执行规划或教学操作时请求，可能产生供应商费用。DeepSeek 已完成修复前测试及修复后的定向复测，最新结果与限制见 [修复后真实模型定向验收](experiments/live-deepseek/ROUND3.md)，不能视为完整教学质量验证。启动时已有的 demo 和离线验收课程仍保持模拟模式。

进入 CLI 后可依次输入：

```text
/route
/state
/main
/teacher
开始
6
/finish
/reports
/main
/review 替换为报告ID
/state
/evidence
/quit
```

上面的单节点流程适用于启动时选中的 demo。`/help` 查看全部命令；`/finish` 保存报告，此时尚未合并，main 审查后才更新状态。`已完成` 与 `已验证` 分开：错误作答可以已完成但验证未通过。

默认数据保存在 `.teacher-agent/learning/`：SQLite 保存课程、需求、草案修订、路线、状态、报告、证据、变更与会话关联，`pi/sessions/` 保存 Pi 原始会话。退出重启后先用 `/courses`、`/select 课程ID` 选择课程，再通过 `/sessions` 和 `/use 会话ID` 继续；`/use` 也会同步选择会话所属课程。当前节点从保存的权威状态推导，不会因重启重置。`/quit` 保留可恢复会话，`/close` 明确关闭当前会话；关闭的侧聊可通过 `/resume 会话ID` 恢复原记录，正式 main／teacher 的关闭规则不变。

同一数据目录目前按单应用进程使用。正在生成时意外退出会被标记为 interrupted，不自动重发消息。原始 Pi 文件缺失时不会伪造恢复成功。

顺序 3 的纯接口演示仍可通过 `npm start -- --interface-demo` 运行；该模式使用内存数据、不更新学习状态，也不保留跨进程会话。

## 独立侧聊

在 main 或 teacher 中输入 `/side`，或者使用 `/side 来源会话ID`，创建并选中侧聊。同一来源可以保留多个侧聊；复制创建时的有效上下文，不再次压缩，之后独立发展。

`/back` 返回来源但不关闭侧聊；`/sessions` 查看各会话，`/use 会话ID` 切换。`/close` 后记录仍在，先用 `/use ID` 可查看关闭历史，用 `/resume ID` 恢复侧聊继续。已提交报告的 teacher 不能继续正式教学，但可以从其历史创建侧聊讨论。

侧聊不提供报告提交、审查或学习状态写入工具，不自动将讨论保存为正式证据。旧 `--interface-demo` 不支持持久化侧聊。

## 机器可读入口

```powershell
npm start -- --json
```

每行输入一个请求，例如：

```json
{"kind":"query","input":{"type":"route.get","courseId":"demo","requestId":"q1"}}
{"kind":"command","input":{"type":"session.open-teacher","courseId":"demo","nodeId":"loop","requestId":"c1"}}
```

从创建结果获取实际会话 ID，再发送：

```json
{"kind":"command","input":{"type":"message.send","sessionId":"替换为实际会话ID","text":"你好","requestId":"c2"}}
```

stdout 按行输出 `event`、`result` 或 `protocol.error`。`npm start` 自身会先输出 npm 启动信息；程序直接接入时运行 `node src/main.ts --json`，获得纯 JSONL。EOF 结束输入后释放会话。

## 检查

```powershell
npm run check
npm test
```

使用 TypeScript 严格检查和 Vitest。正式项目测试只包含 `test/**/*.test.ts`；顺序 2 实验仍在其目录单独运行。当前 79 项测试覆盖此前闭环、课程规划和恢复，报告语义与权限修复，以及多侧聊持久化、跨进程恢复、有效上下文复制、权限降级和来源隔离。均不请求真实付费模型。

## 结构

```text
src/
  domain/          业务视图类型，不依赖 Pi
  application/     统一契约、课程规划、会话协调、报告校验与合并
  adapters/        SQLite、Pi 规划与教学适配器、离线验收课程
  cli/             CLI 适配器，只调用 ApplicationApi
  bootstrap.ts     两种离线模式的测试数据与依赖组装
  main.ts          进程入口
test/              项目测试
experiments/       独立机制实验
docs/              已确认设计与阶段交接
```

当前阶段交接见 [顺序6交接文档](docs/07-侧聊与上下文边界.md)。此前阶段文档作为历史记录保留。

Pi 参考源码 `D:\CODEX\Pi Prime DSH harness\harness\Pi` 属于其他项目组，保持只读。本项目使用自己安装的 npm SDK，不运行或修改该目录。

内部模型会话引用以 `pi/sessions/…` 相对数据目录保存，支持整体移动项目或数据目录。旧绝对引用会在身份校验和数据库备份后迁移；Web/CLI 可通过 `TEACHER_DATA_ROOT` 指定数据目录。[路径迁移与离线验证说明](docs/25-会话相对路径与目录迁移.md)。
