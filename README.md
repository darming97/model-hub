# 模型坞 · claude-desktop-gateway


<img src="brand/mark.svg" width="68" height="68" alt="模型坞标识" align="right" />

[![CI](https://github.com/luckeyfaraday/claude-desktop-gateway/actions/workflows/ci.yml/badge.svg)](https://github.com/luckeyfaraday/claude-desktop-gateway/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Node.js >=18.17](https://img.shields.io/badge/node-%3E%3D18.17-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey)](#requirements)

> ## 模型坞（新桌面应用，v0.2 开发中）
>
> 本分支正在把旧的「Electron 设置窗 + Tkinter 切换器 + launchd」收拢成一个模型坞桌面应用：
> 在界面里接入任意 OpenAI / Anthropic 兼容平台（API Key + Base URL），自动读取模型，再把模型分配到
> Claude Desktop 的 Opus / Sonnet / Haiku 三个位置并应用。设计见
> [架构与产品设计](./docs/superpowers/specs/2026-12-22-model-hub-architecture-design.md)，
> 进度见 [实施计划](./docs/superpowers/plans/2026-12-22-model-hub.md)。
>
> ### 怎么用（新应用）
>
> 1. 左侧 **平台 → 接入新平台**：选模板或自定义兼容平台，填 API Key 与 Base URL，点「验证并读取模型」，
>    勾选要加入模型库的模型并保存。不需要 Key 的平台（如 Ollama）或没有模型列表接口的平台也能手动填模型 ID。
> 2. 左侧 **模型**：选 Opus / Sonnet / Haiku 档位 → 从模型库选模型 → 「应用并重启 Claude」。
> 3. 回到 **概览** 点「打开 Claude Desktop」，在 Claude Desktop 自己的模型选择器里选择刚刚分配的显示名。
> 4. 官方模式恢复：概览页底部点「恢复官方模式」，确认后切回官方 Anthropic 模式并重启 Claude；模型坞保存的平台、模型库和位置不会被删除。
>
> ### 安全试用（不碰当前正在用的 8787 网关与 Claude 配置）
>
> ```bash
> npm run build
> TMP=$(mktemp -d)
> MODEL_HUB_USER_DATA="$TMP/userData" \
> MODEL_HUB_PORT=8799 \
> CLAUDE_3P_DIR="$TMP/Claude-3p" \
> MODEL_HUB_DISABLE_CLAUDE_CONTROL=1 \
> npm start
> ```
>
> 这会在 8799、临时用户目录和临时 Claude 配置里启动新界面；不会触碰 `~/Library/Application Support/Claude-3p`、
> 旧 `channels.json` 或正在运行的 launchd 服务。`MODEL_HUB_DISABLE_CLAUDE_CONTROL=1` 只跳过对真实 Claude 应用的退出/重开，
> 配置写入仍发生在 `CLAUDE_3P_DIR` 指向的临时目录。**不要在当前 launchd 还占用 8787 时直接运行不带变量的 `npm run app`**：
> 新应用的网关会因端口被占用而启动失败（旧服务不会被破坏）。
>
> ### 开发与验证
>
> ```bash
> npm run typecheck     # Node + Web TypeScript
> npm test              # Vitest：单元 + 网关集成 + RTL 组件测试
> npm run build         # electron-vite 构建主进程、preload、网关与 React 渲染层
> npm run test:e2e      # 需先 build；Playwright 启动真实 Electron，用临时目录+本地假平台跑完整流程
> npm run dev           # electron-vite 开发模式；需 MODEL_HUB_PORT 与临时目录，见上
> ```
>
> 当前实现：通用 Provider（Anthropic / OpenAI 兼容）注册与验证、模型库、三槽位应用事务与回滚、safeStorage 加密存储、
> 菜单栏托盘与窗口、四屏 React UI、通用网关（Anthropic 透传 / OpenAI 转换、SSE、usage、错误脱敏）。
> 旧配置导入规划器（`src/main/services/legacy-import.ts`）已有单测，但**尚未接到 UI/命令**，旧 launchd 与
> `Claude Switcher.app` 也还没有自动停用；OpenRouter/Codex OAuth 的特殊登录适配器、登录自启开关与打包签名仍在后续任务。
>
> 以下为上游项目原有 CLI / 网关文档（旧路径，迁移完成前仍是当前 8787 正在使用的版本）。


**claude-desktop-gateway runs Claude Desktop on OpenRouter models, a ChatGPT
Codex OAuth backend, or Command Code models**, using Claude Desktop's own
supported third-party ("3P") inference mode. It's a small local HTTP gateway
plus setup scripts — no patching, no reverse-engineered protocol, no Anthropic
API key required.

```
Claude Desktop -> local gateway -> OpenRouter Anthropic-compatible /v1/messages
Claude Desktop -> local gateway -> ChatGPT Codex OAuth Responses API
Claude Desktop -> local gateway -> Command Code (Anthropic + OpenAI compatible)
```

The gateway keeps your OpenRouter API key, Codex/Hermes OAuth token, or
Command Code API key out of Claude Desktop's own config, and maps the model
route Claude Desktop expects (`claude-sonnet-4-5`) to whichever upstream model
you actually want — any [OpenRouter](https://openrouter.ai) model (GPT, Gemini,
Llama, DeepSeek, Grok, and more), GPT-5.5 models via a Codex OAuth backend, or
one of the 94 models in Command Code's catalog.

## Table of contents

- [Why this exists](#why-this-exists)
- [Features](#features)
- [Requirements](#requirements)
- [Quickstart (CLI)](#quickstart-cli)
- [Switching back to official Claude Desktop](#switching-back-to-official-claude-desktop)
- [Desktop app](#desktop-app-recommended-for-non-technical-users)
- [Codex OAuth / GPT models](#codex-oauth--gpt-models)
- [Command Code](#command-code)
- [Using a different OpenRouter model](#using-a-different-openrouter-model)
- [Native wrappers](#native-wrappers)
- [Platform paths](#platform-paths)
- [Layout](#layout)
- [FAQ](#faq)
- [Security notes](#security-notes)
- [Contributing](#contributing)
- [License](#license)

## Why this exists

Claude Desktop's official inference path only talks to Anthropic's hosted
API under an Anthropic subscription or API key. Current Claude Desktop
builds also ship a supported third-party inference mode (`deploymentMode:
"3p"`) that lets the app point at any OpenAI/Anthropic-compatible HTTP
endpoint instead. claude-desktop-gateway is that endpoint: a local server
that speaks the shape Claude Desktop expects and forwards real requests to
OpenRouter or a Codex OAuth backend.

## Features

- **OpenRouter gateway** (`src/openrouter-gateway.mjs`) — exposes
  `/v1/messages`, `/v1/models`, and `/health`, and rewrites Claude Desktop's
  requests to any OpenRouter model.
- **Codex OAuth gateway** (`src/codex-oauth-gateway.mjs`) — same
  Anthropic-shaped local API, forwarded to the ChatGPT Codex backend using
  local Codex CLI / Hermes OAuth tokens, with automatic token refresh.
- **Command Code gateway** (`src/commandcode-gateway.mjs`) — the same local
  API again, routed per model: Claude models go straight to Command Code's
  Anthropic-compatible endpoint, everything else is translated to
  `/chat/completions` and back. Ships a cached 94-model catalog with a
  built-in snapshot fallback.
- **One-command Claude Desktop configuration**
  (`scripts/configure-openrouter.mjs`) — writes Claude Desktop's 3P config to
  the correct per-OS location.
- **One-command restore** (`scripts/restore-claude.mjs`) — switches Claude
  Desktop back to its official, Anthropic-hosted mode, for whenever the
  gateway isn't running and you still want Claude Desktop to work.
- **Cross-platform launchers** — `npm run ...` commands plus native `.sh`
  and `.cmd` wrappers for macOS, Linux, and Windows.
- **Optional Electron tray app** — sign-in, start/stop, and configuration
  from a GUI, for users who don't want a terminal. The settings window shows
  session token usage for completed gateway requests.
- **No required dependencies for the CLI path** — the gateways and scripts
  are plain Node.js; only the desktop app needs `npm install` (for
  Electron).

## Requirements

- Claude Desktop with third-party gateway mode.
- Node.js 18.17 or newer.
- The CLI workflow needs no npm dependencies. The optional desktop app
  (`app/`) needs `npm install` to pull in Electron.

## Quickstart (CLI)

The `npm run ...` commands work on macOS, Windows, and Linux.

Configure Claude Desktop 3P mode:

```bash
npm run configure
```

Log in to OpenRouter once with OAuth:

```bash
npm run login
```

This opens a browser, completes OpenRouter PKCE login, and stores the
generated OpenRouter key locally outside Claude Desktop's config.

Start the gateway before launching Claude Desktop:

```bash
npm run gateway
```

By default, Claude Desktop sees `claude-sonnet-4-5` and the gateway forwards
to `anthropic/claude-sonnet-4.5` on OpenRouter.

The gateway logs token usage for completed requests and exposes the current
session totals from `GET /health` under `usage`. The Electron app reads that
same health payload for its token usage panel.

## Switching back to official Claude Desktop

Claude Desktop reads its deployment mode from the same config file
`npm run configure` writes — it checks that file on every launch, regardless
of how it's started. If the gateway isn't running, Claude Desktop will fail
inference rather than silently falling back to Anthropic. To switch back to
official, Anthropic-hosted mode:

```bash
npm run restore
```

Then quit Claude Desktop completely (including the tray icon) and relaunch
it. Run `npm run configure` again whenever you want gateway mode back.

## Desktop app (recommended for non-technical users)

A small Electron tray app wraps the same gateway, OAuth, and configure logic
behind a GUI — no terminal required. It does not reimplement anything; it
spawns the existing `src/` and `scripts/` modules as child processes.

**Download a prebuilt installer** from the
[Releases page](https://github.com/luckeyfaraday/claude-desktop-gateway/releases)
(AppImage for Linux, dmg for macOS, exe for Windows) — no Node.js or
terminal required. The build isn't code-signed, so macOS will show an
"unidentified developer" warning and Windows SmartScreen may warn on first
run; both are expected for an unsigned open-source build.

Or run it from source:

```bash
npm install      # one-time, pulls in Electron + electron-builder
npm run app      # launch the tray app
```

From the tray menu (or the **Settings…** window) you can:

- **Pick a source** — switch between OpenRouter, Codex OAuth, and Command
  Code; the gateway restarts automatically.
- **Sign in to OpenRouter** — runs the PKCE OAuth flow in your browser.
- **Start / Stop gateway** — supervises the gateway process; the tray icon
  turns green when `/health` is live.
- **Configure Claude Desktop** — writes the `Claude-3p` config. Relaunch
  Claude Desktop afterward.
- **Restore official Claude Desktop** — switches Claude Desktop back to its
  normal, Anthropic-hosted mode. Use this when the gateway isn't running and
  you still want Claude Desktop to work.
- **Pick the model, host, and port** — changing them restarts the gateway.
- **Launch at login / start gateway on launch** — so the gateway is up
  before Claude Desktop needs it.

Build a distributable installer (AppImage / dmg / nsis) with:

```bash
npm run dist
```

> Linux "launch at login" writes `~/.config/autostart/*.desktop`. On macOS
> and Windows it uses the OS login-item API. Shipping to other machines
> means code-signing the installer to avoid "unidentified developer"
> warnings.

## Codex OAuth / GPT models

This path uses the same local OAuth token shape as Codex CLI and Hermes'
`openai-codex` provider. It is not the public OpenAI API-key path; it talks
to the ChatGPT Codex backend and may break if that private backend changes.

Log in with Codex CLI or Hermes first:

```bash
codex login
# or:
hermes auth add openai-codex
```

Then start the Codex gateway:

```bash
npm run codex
```

The Codex gateway also logs completed-request token usage and includes session
totals in `GET /health` under `usage`.

By default it forwards Claude Desktop requests to `gpt-5.5`. Override it
with:

```bash
CODEX_MODEL=your-codex-model-id npm run codex
```

The local route model still defaults to `claude-sonnet-4-5` because Claude
Desktop's 3P mode expects a Claude-looking model label. That label is only
the route Claude Desktop sees; the gateway logs `Codex upstream model: ...`
for the real model sent upstream.

## Command Code

[Command Code](https://commandcode.ai) exposes two inference protocols under
one provider base URL:

- `POST /provider/v1/messages` — Anthropic-compatible, Claude models only
  (requires `anthropic-version: 2023-06-01`).
- `POST /provider/v1/chat/completions` — OpenAI-compatible, for every other
  model. Some models also support `/provider/v1/responses`.

The gateway picks the endpoint per model from the catalog's
`supported_endpoints` field instead of guessing. Claude models are proxied
almost transparently; everything else is translated both ways (tools, tool
results, images, reasoning traces, usage, and SSE).

One-minute setup:

```bash
npm run configure-commandcode     # point Claude Desktop at the local gateway
export COMMANDCODE_API_KEY=...    # or save the key in the desktop app
npm run commandcode               # start the gateway
```

Relaunch Claude Desktop afterwards. The desktop app does the same from
**Settings → Inference source → Command Code**: paste the key, pick a model,
click **Save key**, then **Configure Claude Desktop**.

By default Claude Desktop sees `claude-sonnet-4-5` and the gateway forwards to
`claude-sonnet-5-5`. Pin a different upstream model with
`COMMANDCODE_MODEL=<model-id>`. When the upstream model is a real catalog id,
the route name may be that id too (for example `claude-sonnet-5-5`), so the
model picker shows the real name.

### Model catalog

`GET /v1/models` proxies Command Code's public model list (no auth required)
and caches it for 10 minutes (`COMMANDCODE_MODELS_TTL_MS`). If the catalog is
unreachable, the gateway serves the last cached copy, or the built-in snapshot
in `src/commandcode-model-catalog.mjs`; it never returns a 500 just because the
catalog is down.

Catalog verified against `GET https://api.commandcode.ai/provider/v1/models`
on **2026-10-28**: 94 models — 11 Claude (1M context, except
`claude-haiku-4-5-20251001` at 200K) and 83 OpenAI-compatible chat models,
72 of which also advertise `/responses`. Treat the live endpoint as
authoritative if these numbers drift; `supported_endpoints` is the routing
source of truth.

Vision is per model, not global. The live catalog does not expose image
capability, so the snapshot carries `vision`/`reasoning` flags derived from
[models.dev](https://models.dev). For a model without a known vision flag, the
gateway replaces image blocks with a text placeholder and logs one warning
instead of failing the request. Claude models accept images natively.

### Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `COMMANDCODE_API_KEY` | — | API key; wins over the credential file |
| `COMMANDCODE_AUTH_FILE` | platform path (below) | JSON file containing `{ "key": "..." }` |
| `COMMANDCODE_MODEL` | `claude-sonnet-5-5` | Upstream model for every request |
| `COMMANDCODE_BASE_URL` | `https://api.commandcode.ai/provider` | Upstream provider base URL |
| `COMMANDCODE_GATEWAY_HOST` | `127.0.0.1` | Local listen host |
| `COMMANDCODE_GATEWAY_PORT` | `8787` | Local listen port |
| `COMMANDCODE_CONNECT_TIMEOUT_MS` | `30000` | Time allowed to receive upstream headers |
| `COMMANDCODE_TIMEOUT_MS` | `300000` | Whole-request timeout |
| `COMMANDCODE_MODELS_TTL_MS` | `600000` | Catalog cache lifetime |
| `CLAUDE_ROUTE_MODEL` | `claude-sonnet-4-5` | Route name Claude Desktop sees |

### What the translation covers

- `system` (string or text blocks) → a `system` message.
- `tools` / `tool_choice` → OpenAI function definitions; `tool_use` ↔
  `tool_calls` and `tool_result` ↔ `role: "tool"`, with `tool_use_id` aligned
  to `tool_calls[].id`.
- Anthropic images (base64 or URL) → OpenAI `image_url` data URLs, subject to
  the per-model vision flag described above.
- Upstream `reasoning_content` → an Anthropic `thinking` block; it never leaks
  into the answer text.
- Stop reasons: `tool_calls` → `tool_use`, `length` → `max_tokens`,
  `stop` → `end_turn`, content filtering → `refusal`.
- Usage: `prompt_tokens` → `input_tokens`, `completion_tokens` →
  `output_tokens`, `prompt_tokens_details.cached_tokens` →
  `cache_read_input_tokens`.
- Streaming in both directions, including `[DONE]`, keep-alive frames, and
  client aborts (pressing Stop in Claude Desktop closes the upstream request).

### Troubleshooting

- **401 `authentication_error`** — no key or a wrong key. Save it in the
  desktop app or export `COMMANDCODE_API_KEY`.
- **429 `rate_limit_error`** — the upstream `retry-after` header is forwarded;
  wait and retry.
- **400 `invalid_request_error`** — the upstream body is passed through
  verbatim. A common cause is sending a non-Claude model to the `/messages`
  endpoint; the gateway normally prevents this through catalog routing.
- **Claude Desktop rejects the model** — the route name must keep looking like
  a Claude model. Leave `CLAUDE_ROUTE_MODEL` at its default.
- **Images ignored on a chat model** — the model is not in the vision snapshot;
  check the warning in the gateway log.

## Using a different OpenRouter model

macOS/Linux:

```bash
OPENROUTER_MODEL=your/openrouter-model-id \
npm run gateway
```

Windows PowerShell:

```powershell
$env:OPENROUTER_MODEL = "your/openrouter-model-id"
npm run gateway
```

You can still override OAuth storage with an environment key:

macOS/Linux:

```bash
OPENROUTER_API_KEY=... npm run gateway
```

Windows PowerShell:

```powershell
$env:OPENROUTER_API_KEY = "..."
npm run gateway
```

Then relaunch Claude Desktop.

## Native wrappers

macOS/Linux:

```bash
./scripts/configure-openrouter.sh
./scripts/configure-commandcode.sh
./scripts/restore-claude.sh
./scripts/login-openrouter.sh
./scripts/run-openrouter-gateway.sh
./scripts/run-codex-gateway.sh
./scripts/run-commandcode-gateway.sh
```

Windows:

```bat
.\scripts\configure-openrouter.cmd
.\scripts\configure-commandcode.cmd
.\scripts\restore-claude.cmd
.\scripts\login-openrouter.cmd
.\scripts\run-openrouter-gateway.cmd
.\scripts\run-codex-gateway.cmd
.\scripts\run-commandcode-gateway.cmd
```

## Platform paths

Claude Desktop 3P config:

| OS | Path |
| --- | --- |
| macOS | `~/Library/Application Support/Claude-3p/` |
| Windows | `%LOCALAPPDATA%\Claude-3p\` |
| Linux | `${XDG_CONFIG_HOME:-~/.config}/Claude-3p/` |

OpenRouter OAuth credential:

| OS | Path |
| --- | --- |
| macOS | `~/Library/Application Support/claude-openrouter-gateway/openrouter.json` |
| Windows | `%LOCALAPPDATA%\claude-openrouter-gateway\openrouter.json` |
| Linux | `${XDG_CONFIG_HOME:-~/.config}/claude-openrouter-gateway/openrouter.json` |

Command Code credential:

| OS | Path |
| --- | --- |
| macOS | `~/Library/Application Support/claude-commandcode-gateway/commandcode.json` |
| Windows | `%LOCALAPPDATA%\claude-commandcode-gateway\commandcode.json` |
| Linux | `${XDG_CONFIG_HOME:-~/.config}/claude-commandcode-gateway/commandcode.json` |

Set `CLAUDE_3P_DIR` to override the Claude Desktop config root,
`OPENROUTER_AUTH_FILE` to override the OpenRouter credential file, or
`COMMANDCODE_AUTH_FILE` to override the Command Code credential file.

Codex OAuth credential lookup:

1. `CODEX_ACCESS_TOKEN` / `OPENAI_CODEX_ACCESS_TOKEN`
2. `CODEX_AUTH_FILE`, or `${CODEX_HOME:-~/.codex}/auth.json`
3. `HERMES_AUTH_FILE`, or `${HERMES_HOME:-~/.hermes}/auth.json`

If an access token is expiring, the gateway refreshes it with the local
refresh token and writes the rotated token pair back to the same file.

## Layout

```
src/          # local OpenRouter, Codex OAuth, and Command Code gateways
src/commandcode-model-catalog.mjs  # built-in 94-model snapshot
scripts/      # config + gateway launch helpers
test/         # node:test suites (fetch stubs, no network)
app/          # optional Electron tray app
package.json
```

## FAQ

**Do I need an Anthropic API key or Claude subscription to use this?**
No. claude-desktop-gateway routes Claude Desktop's requests to OpenRouter or
a Codex OAuth backend instead of Anthropic. You authenticate to OpenRouter
(or Codex CLI/Hermes), not to Anthropic.

**Can I use GPT-5.5, Gemini, Llama, or other non-Claude models inside Claude
Desktop?**
Yes. Set `OPENROUTER_MODEL` to any model ID OpenRouter serves, or use the
Codex OAuth gateway for GPT-5.5 models through the ChatGPT Codex
backend.

**Is this an official Anthropic, OpenRouter, or OpenAI project?**
No. It's an independent, unofficial local gateway that uses Claude
Desktop's documented third-party inference mode plus OpenRouter's and Codex
CLI's existing OAuth flows.

**Why does Claude Desktop still show `claude-sonnet-4-5` as the model?**
Claude Desktop's 3P mode validates that the route name looks like a
Claude/Anthropic model. The gateway exposes that route name locally while
rewriting the actual upstream model (`OPENROUTER_MODEL` or `CODEX_MODEL`)
behind it — check `/health` or the gateway logs to see what's really being
called.

**Where are my API keys and OAuth tokens stored?**
Locally, outside Claude Desktop's own config — see [Platform
paths](#platform-paths). They're never sent anywhere except the configured
upstream (OpenRouter, the Codex backend, or Command Code).

**What happens if the gateway isn't running?**
Claude Desktop will fail inference against `http://127.0.0.1:8787` (or
whatever host/port you configured). Start the gateway (`npm run gateway`,
`npm run codex`, or `npm run commandcode`) before launching Claude Desktop, or
run `npm run restore` (or click **Restore official Claude Desktop** in the
tray app) to switch Claude Desktop back to official, Anthropic-hosted mode
instead.

**Does this work on Windows and Linux, not just macOS?**
Yes — the CLI, scripts, and Electron app are all cross-platform; see
[Platform paths](#platform-paths) for per-OS config locations.

## Security notes

- Claude Desktop's gateway model validation expects Claude/Anthropic-looking
  route names. The local gateway handles this by exposing
  `claude-sonnet-4-5` while rewriting the upstream OpenRouter or Codex
  `model`.
- OpenRouter OAuth creates a user-controlled OpenRouter API key and stores
  it locally with best-effort restricted file permissions. The gateway
  reads that file, or `OPENROUTER_API_KEY` if set.
- Codex OAuth uses existing local Codex/Hermes OAuth tokens. The gateway
  does not print tokens and sends them only to the configured Codex
  backend.
- The Command Code API key is stored in a `0600` JSON file outside Claude
  Desktop's config (or read from `COMMANDCODE_API_KEY`). It is never written
  into Claude Desktop's 3P config, never logged, and never included in
  `/health` — only a boolean `hasAuth` is exposed.
- If the gateway is not running, Claude Desktop will fail inference against
  `http://127.0.0.1:8787`. Run `npm run restore` to switch Claude Desktop
  back to official, Anthropic-hosted mode.

See [SECURITY.md](./SECURITY.md) for the full threat model and how to
report vulnerabilities.

## Contributing

Bug reports, feature requests, and pull requests are welcome — see
[CONTRIBUTING.md](./CONTRIBUTING.md). This project follows the
[Code of Conduct](./CODE_OF_CONDUCT.md).

## License

[MIT](./LICENSE)

产品标识「三轨入坞」的构成、颜色与使用规范见 [brand/README.md](./brand/README.md)。
