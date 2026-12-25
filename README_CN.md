<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="web/assets/brand/dark/knowgent-logo.png">
  <source media="(prefers-color-scheme: light)" srcset="web/assets/brand/light/knowgent-logo.png">
  <img alt="Knowgent" src="web/assets/brand/light/knowgent-logo.png" width="88">
</picture>

# Knowgent

**面向长期学习的本地多 Agent 教学工作台。**

[![License: MIT](https://img.shields.io/badge/License-MIT-black.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24.14.0-339933.svg)](https://nodejs.org/)

[English](README.md) | **简体中文**

</div>

![Knowgent 工作台](assets/workbench.png)
*主教学工作台：左侧教学与节点树、中间苏格拉底式节点教学与概念掌握徽章、右侧反色分屏侧聊。*

![Known Set 概念图谱](assets/known-set.png)
*单课程 Known Set 概念依赖图谱：多层 DAG 拓扑布局与实时掌握状态追踪。*

![个人知识画像星图](assets/known-set-star.png)
*跨课程个人知识画像星图（深色模式）：汇总多门学科的概念掌握沉淀。*

---

## 为什么做 Knowgent

用通用聊天 AI 系统学习一门复杂学科，往往很快会遇到三个瓶颈：

- **上下文漂移**：课程规划、正课讲解、临时发散提问全混在一条线性对话里，越聊越乱。
- **概念打包灌输**：模型习惯一次抛出多个前置概念，而不是按学习者的真实状态一步步推进。
- **没有掌握状态**：聊完一轮并不等于学会，哪些概念真正掌握、哪些还很脆弱，缺乏持久追踪。

Knowgent 将长期学习建模为一个**有状态、可验证的本地多 Agent 教学闭环**：

1. **角色与权限隔离**：`Main` 负责课程规划、路线修订与报告审查；`Teacher` 专注单节点教学推进；`Side` 侧聊用于自由发散和追问，绝不污染正式学习状态。
2. **Known Set 概念图谱**：每门课维护带前置依赖关系的概念 DAG 与实时掌握状态（未学 / 薄弱 / 已掌握），并支持切换跨课程的个人知识星图。
3. **证据驱动的进度推进**：单节点教学结束后生成结构化报告，仅在 `Main` 审查合并后才推进进度，严格区分「已完成」与「已验证」。
4. **本地优先、零构建**：所有课程、会话与 SQLite 数据全部保存在本机；基于 Node.js 原生 TypeScript 与零构建 Vanilla Web UI，支持任意标准大模型 API 接入。

---

## 快速开始

### 环境要求

- **Node.js** `>= 24.14.0`（使用 Node 原生 TypeScript 运行，无需编译构建）

### 方式一：一键运行（npm）

```bash
# 零安装直接运行
npx knowgent

# 或全局安装后随时启动
npm install -g knowgent
knowgent
```

### 方式二：源码启动

```bash
git clone https://github.com/rider-amazon/Knowgent.git
cd Knowgent
npm install
npm start
```

启动后在浏览器打开 `http://127.0.0.1:4317/` 即可。

### 首次配置模型 API

1. 点击左下角 **设置**（齿轮图标）。
2. 可选顶部「快速填入预设」（OpenAI、DeepSeek、Anthropic、Google Gemini、智谱 GLM、魔搭、Ollama），或直接填写标准 4 项：
   - **模型协议**：`openai-completions`、`openai-responses`、`anthropic-messages`、`google-generative-ai`
   - **API Base URL**：如 `https://api.deepseek.com/v1` 或 `http://localhost:11434/v1`
   - **模型名称**：如 `deepseek-chat`、`gpt-4.1`、`claude-sonnet-4-5`、`gemini-2.5-pro`
   - **API Key**：仅保存在本机 `auth.json`（权限 `0600`，不写入课程数据；`localhost` 本地模型如 Ollama 可留空）
3. 点击 **测试模型连接**，确认通过后 **保存设置**。

---

## 架构与核心流程

![Knowgent 架构图](assets/architecture.svg)

1. **创建教学与目标澄清**：说明学习目标、当前基础与期望深度，可选挂载本地学习资料（文本 / PDF）。
2. **预览并确认草案**：冻结课程前可同时检查 **路线草案**（教学节点顺序）与 **概念草图**（概念依赖图谱）。
3. **逐节点教学与侧聊深挖**：`Teacher` 一次只推进一个小点并实时更新概念掌握状态；遇到支线疑问可随时在右侧分屏打开独立 `Side` 侧聊。
4. **报告审查与路线演化**：节点结束提交教学报告，`Main` 审查合并后更新 Known Set 并解锁下一节点，也可按需修订正式路线。

---

## 主要特性

- **多 Agent 上下文隔离**：`Main` / `Teacher` / `Side` 独立持久化，支持中断恢复与多会话并行。
- **交互式 Known Set 图谱**：支持单课程 DAG 布局（连通分量聚类、交叉优化、缩放拖拽）与跨课程个人画像星图。
- **双队列分屏标签页**：主区与反色侧边区双标签队列，支持跨区拖拽与 FLIP 平滑重排。
- **可视化路线编辑**：支持草案与正式路线编辑、撤销/重做，以及修改已验证节点时的影响确认。
- **本地工作区与文件授权**：按会话显式授权读取本地文本与 PDF 资料。
- **双主题与明暗切换**：内置 Vercel / Caffeine 主题风格，顶部一键切换深浅模式。
- **CLI 与 JSONL 接口**：支持 `knowgent --cli`（或 `npm run start:cli`）终端交互，及 `node src/main.ts --json` 机器可读接口。

---

## 配置说明

### 支持的模型协议

| 模型协议 | 适用服务 | Base URL 示例 |
| :--- | :--- | :--- |
| `openai-completions` | OpenAI、DeepSeek、智谱 GLM、魔搭、Groq、OpenRouter、Ollama、vLLM 等 | `https://api.openai.com/v1` |
| `openai-responses` | OpenAI Responses API | `https://api.openai.com/v1` |
| `anthropic-messages` | Anthropic Claude | `https://api.anthropic.com` |
| `google-generative-ai` | Google Gemini | `https://generativelanguage.googleapis.com/v1beta` |

### 启动参数与环境变量

```bash
knowgent --port 4317 --data ~/.knowgent/learning
```

- `TEACHER_DATA_ROOT`：自定义数据目录（npm 全局/npx 安装默认写入 `~/.knowgent/learning`，源码运行默认写入 `.teacher-agent/learning/`）。
- `TEACHER_PORT`：自定义本地服务端口（默认 `4317`）。
- `HTTPS_PROXY` / `HTTP_PROXY`：代理配置（Windows 下也会自动读取系统 HTTP(S) 代理）。

---

## 开发与测试

```text
bin/               npx / 全局安装的 CLI 入口
src/
  domain/          纯领域模型、路线编辑器、概念与教学控制规格
  application/     应用契约、调度队列、设置、会话协调与报告审查
  adapters/        SQLite 存储、Pi SDK 模型与会话适配器、本地文件读取
  web/             本地 HTTP/SSE 服务与静态资源白名单
  cli/             终端 CLI 适配器
web/               零构建 Vanilla JS/CSS 前端工作台与 Known Set 图谱渲染
test/              Vitest 离线测试套件（不发起付费模型调用）
```

运行类型检查与全量测试：

```bash
npm run check
npm test
```

---

## 开源协议

[MIT](LICENSE) © 2026 rider-amazon
