# 顺序 3：统一应用接口与最简 CLI

- 日期：2026-10-16。
- 面向读者：后续设计、实现和检查 Agent。
- 阶段目标：建立 CLI 与未来页面可共同使用的应用入口，覆盖最小流程；单节点正式教学闭环属于顺序 4。
- 依据：[顺序1设计](01-核心数据关系与角色权限.md)、`structure.png`、`session tree.png`，以及顺序 2 离线实验。
- 本阶段由用户“进入顺序3”授权实施；没有自动派生 Agent。

## 1. 已实现范围

应用入口是 `ApplicationApi`，定义于 `src/application/contracts.ts`：

```text
execute(input) → Promise<Result<CommandOutput>>
query(input)   → Result<QueryOutput>
subscribe(listener, { sessionId? }) → unsubscribe
dispose()      → Promise<void>
```

命令、查询在边界接受 unknown，经 TypeBox 运行时校验后执行。TypeScript 静态类型同时导出，后续页面可共享。查询不会修改权威教学状态；命令当前仅管理进程内会话及发送消息。

CLI 不导入 Pi 或数据库。应用层通过 `SessionRuntime` 与 `CourseReader` 接口依赖适配器，领域类型不依赖 Pi。当前未增加 HTTP 服务；这些接口是进程内契约，未来 Web 服务负责传输和认证。

## 2. 命令

| type | 必填参数 | 返回数据 |
|---|---|---|
| session.open-main | courseId | kind=session，返回 main 会话视图 |
| session.open-teacher | courseId、nodeId | kind=session，返回独立 teacher 会话视图 |
| message.send | sessionId、text | kind=message，返回 sessionId、runId 和完成文本 |
| session.close | sessionId | kind=session，返回 closed 会话视图 |

所有命令可带 requestId，用于关联结果和事件。未知命令、额外字段、空白文本等会被拒绝。text 最大 20000 字符，ID 最大 200 字符；这是本阶段接口限制，不是课程或上下文预算。

进入 main 或 teacher 均要求课程路线已冻结，teacher 还要求节点属于该路线。会话角色由命令和应用绑定，不接收客户端自报角色。一个节点可以创建多个独立 teacher 会话。

requestId 仅用于追踪，不是去重键。重复创建命令会创建不同会话。本阶段不提供持久化幂等语义。

## 3. 查询

| type | 必填参数 | 返回数据 |
|---|---|---|
| course.get | courseId | 课程视图，包含 fixture 测试数据标志 |
| route.get | courseId | 路线版本、冻结状态和节点 |
| state.list | courseId | 分开的教学进度与掌握状态 |
| session.list | courseId | 会话角色、节点关联、路线版本及运行状态 |
| conversation.get | sessionId | 会话视图及本进程内收集的用户和完成后的助手文本 |

查询结果返回副本，调用者修改结果不会改变应用内部数据。conversation.get 是交互文本视图，不是 Pi 完整原始记录，不包含完整工具结果、思考内容或失败轮次的部分助手文本。

## 4. 结果与事件

统一结果：

```text
成功：{ ok: true, requestId, data }
失败：{ ok: false, requestId, error: { code, message } }
```

错误码：INVALID_INPUT、NOT_FOUND、ROUTE_NOT_FROZEN、BUSY、CLOSED、RUNTIME_ERROR、DISPOSED。内部异常不原样返回界面。

每个事件包含 version=1、eventId、sequence、timestamp、requestId、sessionId；运行事件另外包含 runId。

| 事件 | 含义 |
|---|---|
| session.opened / session.closed | 会话创建或关闭 |
| run.started | 应用已接受本轮消息并开始运行 |
| message.delta | 助手文本增量 |
| tool.started / tool.completed | 工具调用及是否失败，不暴露原始参数或结果 |
| message.completed | 本轮完成的助手文本 |
| run.completed | 运行成功结束 |
| run.failed | 运行失败，提供脱敏错误码与说明 |

顺序：run.started → 若干增量及工具事件 → message.completed → run.completed。失败时以 run.failed 结束，不发出成功完成事件。完成文本可用于展示校正；不要将全部增量与完成文本重复拼接。

sequence 在一个应用实例内递增，重启后重置。事件订阅为实时内存通知，不提供历史回放、持久化游标或断线补发。订阅者异常被隔离，无法反过来阻断工具循环；订阅者应自行处理其显示或传输错误。

同会话运行期间拒绝重复发送和关闭，返回 BUSY；不同会话可独立操作。应用释放会等待已接受的操作完成，再释放运行时。当前不提供运行中取消命令，外部强制退出也不代表具备恢复能力。

## 5. Pi 演示适配器

`src/adapters/pi-demo-runtime.ts` 使用 npm SDK 1.2.0 和 Faux Provider，显式配置 ResourceLoader、工具白名单、内存 SessionManager 和内存设置；不加载项目 AGENTS、技能、扩展或默认文件工具。

teacher 唯一业务工具为只读 read_current_node，由应用提供的节点语义数据闭包绑定。main 不注册工具。本阶段没有提交正式报告或合并状态工具。

应用关联课程、节点、路线版本及会话 ID。运行时初始 spec 只传角色、总目标与深度，以及 teacher 当前节点的名称、目标和完成标准；不传课程 ID、节点 ID、状态修订号或其他节点。完整前置掌握情况和证据披露属于顺序 4 的后续实现。

Pi 事件映射只发生在适配器内。适配器等待 prompt 返回并检查 agent_settled 与末条助手消息，不能仅根据 agent_end 宣告应用运行成功。自动压缩、自动重试暂时关闭。

模拟响应只说明“离线接口演示”，接收用户消息并读取当前节点，不执行真实教学或掌握判断。所有会话和演示业务数据都是内存数据，重启重置；Pi 配置使用项目内独立目录 `.teacher-agent/demo`。

## 6. CLI

文本命令：/help、/course、/route、/state、/sessions、/main、/teacher [节点ID]、/use 会话ID、/history、/close、/quit。普通文本发往当前会话。

JSONL 模式通过 `node src/main.ts --json` 启动：每行 `{kind:"command"|"query",input:...}`，输出 event、result 或 protocol.error。两种交互都调用相同 ApplicationApi，未在 CLI 中复制教学规则。

CLI 只固定使用演示 courseId=demo、默认 nodeId=loop。未来真实课程选择属于交互扩展；应用接口已使用显式 courseId 和 nodeId。

## 7. 验证

2026-10-16 运行 `npm run check` 通过；Vitest 13 项测试通过。测试覆盖应用边界、并发、失败、数据和事件隔离、释放，以及实际 Pi SDK 到 CLI 的演示路径。单独 Node 进程启动和 EOF 退出也已覆盖。

首次在受限沙箱运行 Vitest 时，测试尚未加载便因临时缓存 rename 的 EPERM 失败；随后通过审批在常规环境重跑成功。该失败不是业务测试失败，也没有为其更改 SDK。

测试不会调用真实模型。单元测试使用可控 SessionRuntime；适配器和 CLI 测试使用真实 npm Pi SDK 加 Faux 模型。顺序 2 的实验及原有文档保持独立。

## 8. 未完成与后续约束

以下内容未在顺序 3 实现，不应据此宣称教学系统完成：

- 用户目标或资料生成课程路线、用户确认路线的正式交互。
- 正式教学上下文、报告持久化、main 审查、证据校验与状态合并。
- SQLite、会话关联持久化、重启恢复和业务事务。
- main／teacher 侧聊、路线局部补丁、用户修改删除学习数据。
- DeepSeek／MiniMax 真实调用、费用和真实错误恢复。
- HTTP／WebSocket／SSE 服务、自制页面及跨进程事件恢复。

顺序 4 应沿现有应用接口接入教学闭环，不让 CLI 直接调用 Pi 或存储，也不能把本阶段测试路线作为真实用户已确认的课程。演示 fixture 的 frozen 仅表示测试前提。

Pi 参考源码 `D:\CODEX\Pi Prime DSH harness\harness\Pi` 继续保持只读。本阶段依赖均安装在 Teacher-agent，未触碰其他项目。
