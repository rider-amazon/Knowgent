# 概念 Known Set 与 `<eval>` 教学控制规格（第一版 / 方案 1）

日期：2026-12-17。状态：**已实现并通过 T1–T8 验收（分支 `feat/known-set-pedagogy`）**。

## 1. 目标与边界

本轮解决 Knowgent 的两个核心教学原理缺口：
1. **认知对齐（Known Set）**：将“课程小节（轨迹与原始证据）”与“概念进度（Known Set 状态投影）”解耦又互补，支持多节点共享同一概念，并向 `teacher` 提供以当前节点为中心的**局部星型认知投影**（已知锚点 + 未来禁区）。
2. **零额外 API 请求的在线教学控制**：通过单轮回复首行隐藏 `<eval>` 块 + 后端确定性状态机，在不增加 API 请求次数的前提下，实现**认知回退（`solid → regressed`）自主识别**、**前序因果三元组复用**与**讲解动作失败自动切换**。

**本轮明确不做**：
- 不做独立可视化黑板 / 复杂知识图谱画布；
- 不做跨课程全局概念去重与合并（第一版作用域在单门课内，数据结构预留跨课扩展位）；
- 不引入每轮额外的 Observer LLM 请求；
- 不基于用户主观点赞/偏好做“全局最佳讲解模式”排名；
- 不破坏旧课程、旧报告与现有 144 项离线回归测试（所有新增字段严格向后兼容）。

---

## 2. 核心数据模型（`src/domain/`）

新增 `src/domain/concepts.ts`，并向现有 `types.ts`、`planning.ts`、`route-editor.ts`、`reports.ts`、`assessment.ts` 做**纯可选字段扩展**。

### 2.1 概念骨架（随路线草案一起规划、确认、冻结与版本化）

```ts
export type ConceptRelationType = 'requires' | 'extends' | 'contrasts';

export interface ConceptDefinition {
  id: string;          // 课程内唯一，如 "c_alias"
  name: string;        // 简短概念名
  scopeNote: string;   // 一句话边界说明
}

export interface ConceptRelation {
  from: string;        // ConceptDefinition.id（允许同一概念挂多条 requires 表达组合前置）
  to: string;          // ConceptDefinition.id
  type: ConceptRelationType;
}
```

- `RouteView` / `DraftSchema` / `CanvasSchema` 新增可选字段：
  - `concepts?: ConceptDefinition[]`
  - `conceptRelations?: ConceptRelation[]`
- `NodeDefinition` 新增可选字段：
  - `conceptIds?: string[]`（每节点 1~5 个核心概念；**允许同一课程内多个节点引用同一个 `conceptId`**）
- 校验规则：若提供 `conceptIds` 或 `conceptRelations`，所有引用的 `conceptId` 必须在 `concepts` 中存在，禁止自环（`from === to`）。旧路线不带这些字段时完全合法。

### 2.2 报告扩展：概念判定与因果三元组（`reports.ts` & `assessment.ts`）

在 `ReportPayload` 与 `SubmissionSchema` 中新增可选字段（旧报告无此字段时保持兼容）：

```ts
export type TeachingAction = 'direct_rule' | 'trace_state' | 'counterexample' | 'contrast';
export type ConceptOutcome = 'solid' | 'fragile' | 'regressed' | 'not_tested';

export interface ConceptAssessment {
  conceptId: string;
  outcome: ConceptOutcome;
  note: string; // 极简客观结论，不写性格评价
  evidence: Array<{ entryId: string; quote: string }>;
}

export interface CausalTriple {
  conceptId: string;
  beforeWrongRule: string; // 可证伪的具体错误规则
  beforeEvidence: Array<{ entryId: string; quote: string }>;
  effectiveAction: TeachingAction;
  afterVerifiedEvidence: Array<{ entryId: string; quote: string }>; // 无提示换例独立答对的原话
}
```

- **审查规则（`review_report`）**：
  - 所有 `evidence` / `beforeEvidence` / `afterVerifiedEvidence` 均沿用现有原始消息 `entryId + quote` 真伪校验，伪造引文拒绝保存；
  - `main` 审查时核对 `conceptAssessments` 与 `causalTriples` 是否忠实于原始证据（`afterVerifiedEvidence` 必须是无提示独立答对，提示后复读不得记为有效因果三元组）。

### 2.3 Known Set 状态投影（纯确定性函数，不手工维护）

新增纯函数 `projectKnownSet(route, states, mergedReports)`：
- 遍历路线定义的全部 `concepts`，按时间顺序汇总所有已合并报告中针对该 `conceptId` 的 `conceptAssessments` 与 `causalTriples`：
  - 无任何已合并记录：若关联节点已被用户跳过则 `skipped`，否则 `unseen`；
  - 有记录时按最新一次有效观察投影为 `solid` / `fragile` / `regressed`；
  - 保留 `evidenceRefs`（来源 `nodeId`、`reportId`、`routeVersion`）和最近一条经审查通过的 `priorCausalTriple`。

---

## 3. Teacher 局部星型投影（`src/application/teacher-context.ts`）

在 `prepareTeacher` / `selectTeacherContext` 为当前节点构造 `RuntimeSessionSpec` 时，若路线包含 `concepts`，自动切出 `conceptProjection`（并纳入资料指纹 `fingerprint`）：

1. **`currentConcepts`**：当前节点 `conceptIds` 对应的概念定义；
2. **`knownAnchors`**：满足以下任一条件的前序概念（来自 `route.nodes.slice(0, index)`）：
   - 与 `currentConcepts` 存在 `conceptRelations` 连接；或
   - 本节直接复用了前序已出现过的 `conceptId`。
   - 每项包含：`conceptId`、`name`、`status`（`solid | fragile | regressed | skipped`）、`relation`、`sourceNodeId`、简短 `note`，以及最近一条 `priorCausalTriple`（如有）。
3. **`futureBoundary`**：仅出现在后续节点（`route.nodes.slice(index + 1)`）且尚未出现在当前/前序节点中的概念名列表，标明 `status: 'unseen'`，作为**禁止提前展开护栏**。

注：不把所有历史 `learningProcess` 原话塞入默认投影，继续保持 `read_learning_process(nodeId)` 按需深挖边界。

---

## 4. 零额外请求的 `<eval>` 隐藏块与状态机（`src/adapters/pi-learning-runtime.ts`）

仅在**真实模型正式 `teacher` 普通聊天回合**启用（`fixture` 离线脚本、`/finish`、`/review`、`main`、`side` 均不受影响）。

### 4.1 隐藏块协议（已吸收实测排雷修复）

`teacher` 每轮回复首行输出单行 `<eval>JSON</eval>`，换行后输出给学生看的教学正文：

```json
{
  "student": "opening | wrong_new | regressed_solid | partial | mastered",
  "off_topic": false,
  "concept": "当前聚焦 conceptId",
  "regressed_concept": "仅当 student=regressed_solid 时填前置 solid conceptId，否则 null",
  "last_action_ok": true,
  "this_action": "direct_rule | trace_state | counterexample | contrast"
}
```

关键修复点：
- **`off_topic` 独立布尔位**：跑题试探未来禁区时设 `off_topic: true`，不覆写 `student` 且不触发 `last_action_ok: false` 污染禁用列表；
- **严格区分 `wrong_new` 与 `regressed_solid`**：初学本节新概念答错标 `wrong_new`；仅当违背 `knownAnchors` 中 `status="solid"` 的前置概念时标 `regressed_solid` 并填 `regressed_concept`。

### 4.2 后端确定性状态机（按 `conceptId` 作用域隔离）

每个 `teacher` 会话在内存中维护：
```ts
interface PedagogyRuntimeState {
  lastActionByConcept: Record<string, TeachingAction | undefined>;
  bannedActionsByConcept: Record<string, TeachingAction[]>;
  activeConceptId?: string;
  activeRegression?: { conceptId: string; turns: number };
}
```

每轮运行规则：
1. **发消息前（注入 `run-context`）**：把当前概念的 `lastTeacherAction`、`bannedActions`、`allowedActions` 以及是否存在卡死降维指令写入现有 `display: false` 的 `run-context`。
2. **收到回复后（解析 `<eval>`）**：
   - 若 `off_topic === true`：不更新 `bannedActionsByConcept`；
   - 若 `off_topic === false && last_action_ok === false`：把该概念上轮动作加入 `bannedActionsByConcept[concept]`；
   - 若 `student === 'mastered'`：清空 `bannedActionsByConcept[concept]`，若正在修复 `activeRegression` 且已通过则清除回退标记；
   - **4 种动作耗尽兜底（Stuck Fallback）**：一旦 `bannedActionsByConcept[concept].length >= 4`，立即清空该概念禁用列表，并在下一轮 `run-context` 下发**卡点降维指令**（拆成更小前置步骤或直接定位具体卡在哪一行/词），绝不下发空 `allowedActions`；
   - **格式损坏/漏写兜底（展示剥离与 JSON 解析解耦）**：
     - 只要首行以 `<eval>` 开头，无论内部 JSON 是否合法，均剥离 `<eval>...</eval>`（若缺少闭合标签则剥离首行），**绝不把坏 JSON 或标签残渣展示给用户**；
     - 若 JSON 解析失败或完全未写 `<eval>`，不报错、不中断，正文正常展示，本轮静默跳过状态机更新。

### 4.3 流式输出与持久化展示边界

- 流式推送（`text_delta`）时，适配器缓冲开头字符：
  - 若开头不可能是 `<eval>` 前缀，立即原样流式推送；
  - 若以 `<eval>` 开头，缓冲至 `</eval>` 后剥离该标签，仅将正文流式推送给前端；
- 原始 Pi JSONL 保留完整模型输出用于排错，但向前端/CLI 展示的历史消息视图统一剥离首行 `<eval>...</eval>`，确保学生全程无感。

---

## 5. 轻量前端展示（方案 1 范围）

只做最小必要展示，不新建重型页面或独立黑板：
1. **节点信息 / 画布卡片详情**：若节点包含 `conceptIds`，以紧凑标签展示本节核心概念名及其当前 Known Set 状态（`未学 / 稳固 / 脆弱 / 回退 / 跳过`）；
2. **教学会话顶栏（可选紧凑提示条）**：展示本节聚焦概念列表，让学生有清晰锚点；
3. **消息渲染兜底**：前端消息渲染对历史文本同样安全剥离首行 `<eval>...</eval>`，绝不把内部控制标签暴露给学生。

---

## 6. 分批实施计划（交接给 Codex `main-executor`）

- **批次 1（Domain + 投影纯逻辑）**：新增 `src/domain/concepts.ts`，扩展 `types.ts / planning.ts / route-editor.ts / reports.ts / assessment.ts` 及对应单元测试。
- **批次 2（Application + Runtime + 状态机）**：接入 `teacher-context.ts` 局部投影与指纹、`pi-course-planner.ts` / `main` 规划产出轻量概念骨架、`pi-learning-runtime.ts` `<eval>` 剥离与按概念隔离状态机、`report-coordinator.ts` 引文核对。
- **批次 3（轻量前端 + 全量回归）**：`web/` 轻量展示节点概念与状态标签，补齐测试并跑通 `npm run check`、`npm test` 及真模型定向验收。

---

## 7. 验收测试项（测试先行门槛）

| 编号 | 验收场景 | 预期结果 |
|---|---|---|
| T1 | 旧课程/旧路线/旧报告无 `concepts` 与 `conceptAssessments` 字段 | 现有 144 项测试全部通过，零破坏性兼容 |
| T2 | 路线校验非法 `conceptIds` 或自环 `conceptRelations` | 被 `INVALID_ROUTE` 拒绝 |
| T3 | 多节点共享同一 `conceptId`（节点 1 `fragile` → 节点 3 `solid`） | `projectKnownSet` 按已合并报告正确演化状态并保留双份 `evidenceRefs` |
| T4 | `prepareTeacher` 生成 `conceptProjection` | `currentConcepts`、`knownAnchors`、`futureBoundary` 划分准确，且变更概念状态会改变 `fingerprint` |
| T5 | `<eval>` 剥离与流式缓冲（正常标签、分片到达、漏写标签、损坏 JSON、缺闭合标签） | 正常标签与坏 JSON / 缺闭合首行均被剥离绝不泄露给前端；解析失败或漏写时无感降级返回正文且不抛错 |
| T6 | 状态机按概念隔离与 4 动作耗尽兜底 | 概念 A 的 `bannedActions` 不污染概念 B；`off_topic: true` 不污染禁用表；4 动作耗尽后自动清空并注入降维指令 |
| T7 | `submit_report` 含伪造 `causalTriples` 引文 | 后端按原始消息校验拒绝保存 |
| T8 | 真实模型定向验证（`deepseek-flash`） | 6 轮测试中负样本不误报回退、正样本精准识别 `regressed_solid`、换概念后禁用表清空、`off_topic` 不粘滞 |

## 8. 验收结果记录

- **离线检查与全量回归**：`npm run check` 0 报错；`npm test` **18 个文件 / 185 项测试全部通过**（含新增 `concepts.test.ts` 10 项、`pedagogy-control.test.ts` 19 项、`known-set-ui.test.ts` 3 项，原有回归零破坏）。
- **T8 真模型定向复测**（`deepseek/deepseek-flash`，0 次额外 Observer API 调用，结果见 `experiments/known-set-eval/t8-summary.json`）：
  - `<eval>` 解析 `6/6`，流式剥离 `100%` 干净零外泄；
  - Turn 2 负样本防误报 `PASS`；Turn 3 失败动作拉黑切换 `PASS`；Turn 4 `regressed_solid + c_alias` 精准命中并复用 `trace_state` `PASS`；Turn 5 `off_topic: true` 零污染黑名单 `PASS`；概念间黑名单隔离 `PASS`。
