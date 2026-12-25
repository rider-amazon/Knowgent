<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="web/assets/brand/dark/knowgent-logo.png">
  <source media="(prefers-color-scheme: light)" srcset="web/assets/brand/light/knowgent-logo.png">
  <img alt="Knowgent" src="web/assets/brand/light/knowgent-logo.png" width="88">
</picture>

# Knowgent

**Local-first multi-agent teaching workbench for long-term learning.**

[![License: MIT](https://img.shields.io/badge/License-MIT-black.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24.14.0-339933.svg)](https://nodejs.org/)

**English** | [简体中文](README_CN.md)

</div>

> **Note**: The Web UI is currently in Chinese; English UI localization is on the roadmap (PRs welcome). The agent adapts to the language you converse in.

![Knowgent Workbench](assets/workbench.png)
*Main teaching workspace paired with an isolated split-pane side chat and live concept mastery badges.*

![Known Set Concept Graph](assets/known-set.png)
*Per-course Known Set DAG tracking prerequisite dependencies and mastery states across layers.*

![Personal Knowledge Star Map](assets/known-set-star.png)
*Cross-course Personal Knowledge Star Map (Dark mode) aggregating concept mastery across subjects.*

---

## Why Knowgent

General-purpose chat assistants break down when teaching complex subjects over weeks:

- **Context drift**: Long threads blur curriculum goals, explanations, and off-topic questions into one linear log.
- **Concept dumping**: Models pack multiple prerequisites into a single reply instead of pacing one concept at a time.
- **No mastery state**: Finishing a conversation says nothing about which concepts are actually verified versus merely skimmed.

Knowgent treats learning as a stateful, verifiable multi-agent workflow:

1. **Role separation**: `Main` plans curricula and reviews evidence; `Teacher` focuses strictly on one learning node at a time; `Side` chats let you dig into tangents without polluting authoritative learning state.
2. **Known Set concept graph**: Every course maintains a concept DAG with live mastery states (`unseen` / `fragile` / `verified`), plus a cross-course personal knowledge star map.
3. **Evidence-gated progression**: Completing a teaching session submits a structured report. Progress only advances after `Main` reviews and merges verified evidence—`completed` and `verified` are never conflated.
4. **Local-first & zero-build**: All state, sessions, and SQLite data stay on your machine. Native TypeScript on Node.js with a vanilla JS/CSS web workbench and standard multi-protocol LLM API support.

---

## Quick Start

### Requirements

- **Node.js** `>= 24.14.0` (runs TypeScript natively, no build step required)

### Option 1: One-command run (npm)

```bash
# Run directly without global install
npx knowgent

# Or install globally
npm install -g knowgent
knowgent
```

### Option 2: Run from source

```bash
git clone https://github.com/rider-amazon/Knowgent.git
cd Knowgent
npm install
npm start
```

Open `http://127.0.0.1:4317/` in your browser.

### First-time Model Setup

1. Click the **Settings** (gear) icon in the bottom-left rail.
2. Pick a quick preset (OpenAI, DeepSeek, Anthropic, Google Gemini, GLM, ModelScope, Ollama) or fill in the 4 standard fields directly:
   - **Protocol**: `openai-completions`, `openai-responses`, `anthropic-messages`, or `google-generative-ai`
   - **API Base URL**: e.g. `https://api.openai.com/v1` or `http://localhost:11434/v1`
   - **Model Name**: e.g. `gpt-4.1`, `deepseek-chat`, `claude-sonnet-4-5`, `gemini-2.5-pro`
   - **API Key**: stored locally in `auth.json` (`0600`, never written to course data; optional for `localhost` endpoints like Ollama)
3. Click **Test Connection** and **Save**.

---

## Architecture & Workflow

![Knowgent Architecture](assets/architecture.svg)

1. **Create & clarify**: Start a course with your goal, background, target depth, and optional local study materials (text/PDF).
2. **Review drafts**: Inspect both the **Route Draft** (ordered teaching nodes) and **Concept Graph Draft** before freezing the curriculum.
3. **Learn node-by-node**: `Teacher` guides one small step at a time, probing understanding and updating concept mastery live. Open isolated `Side` chats in the split right pane whenever you want to explore a detour.
4. **Verify & merge**: Finish a node session to generate a teaching report. `Main` reviews the evidence, updates the Known Set, and unlocks the next node—or lets you revise the route as your goals evolve.

---

## Features

- **Multi-agent isolation**: Dedicated `Main`, `Teacher`, and `Side` sessions with independent context boundaries and persistence across restarts.
- **Interactive Known Set**: Per-course DAG layout (component clustering, crossing reduction, smooth zoom/pan/drag) and cross-course personal mastery star map.
- **Dual-queue split-pane tabs**: Drag tabs freely between the main pane and the inverse-themed side pane with smooth FLIP reorder animations.
- **Route editor & revision history**: Edit draft or formal routes visually with undo/redo and explicit impact choices when modifying verified nodes.
- **Local workspace & file authorization**: Attach workspace folders and authorize specific text/PDF files per session.
- **Themes**: Vercel and Caffeine themes with one-click light/dark switching.
- **CLI & JSONL interface**: Run `knowgent --cli` (or `npm run start:cli`) for terminal usage, or `node src/main.ts --json` for machine-readable JSONL automation.

---

## Configuration

### Supported Model Protocols

| Protocol | Compatible Services | Example Base URL |
| :--- | :--- | :--- |
| `openai-completions` | OpenAI, DeepSeek, GLM, ModelScope, Groq, OpenRouter, Ollama, vLLM | `https://api.openai.com/v1` |
| `openai-responses` | OpenAI Responses API | `https://api.openai.com/v1` |
| `anthropic-messages` | Anthropic Claude | `https://api.anthropic.com` |
| `google-generative-ai` | Google Gemini | `https://generativelanguage.googleapis.com/v1beta` |

### CLI Options & Environment Variables

```bash
knowgent --port 4317 --data ~/.knowgent/learning
```

- `TEACHER_DATA_ROOT`: Override the data directory (defaults to `~/.knowgent/learning` when installed via npm, or `.teacher-agent/learning/` when running from source).
- `TEACHER_PORT`: Override the local HTTP port (default `4317`).
- `HTTPS_PROXY` / `HTTP_PROXY`: Proxy configuration (Windows system proxy is also detected automatically).

---

## Development

```text
bin/               CLI entrypoint for npx / global install
src/
  domain/          Pure domain types, route editor, concept & pedagogy models
  application/     Application API, contracts, scheduler, settings, session coordination
  adapters/        SQLite store, Pi SDK model & session adapters, file readers
  web/             Local HTTP/SSE server and static asset policy
  cli/             Terminal CLI adapter
web/               Zero-build vanilla JS/CSS workbench UI & Known Set graph renderer
test/              Vitest test suite (offline, no paid API calls)
```

Run type checking and the full test suite:

```bash
npm run check
npm test
```

---

## License

[MIT](LICENSE) © 2026 rider-amazon
