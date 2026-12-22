<a id="top"></a>

<img src="brand/mark.svg" width="76" height="76" alt="模型坞标识" align="right" />

# 模型坞 · Model Hub

**把任意 OpenAI / Anthropic 兼容平台的模型，接进 Claude Desktop 自己的模型选择器。**

模型坞是一个本地优先的 macOS 菜单栏应用（Electron + React + TypeScript）。你填入平台的 API Key 和 Base URL，它负责验证连接、读取模型库，再把模型分配到 Claude Desktop 的 Opus / Sonnet / Haiku 三个位置并自动应用。模型调用经过本机 `127.0.0.1` 网关，密钥不写入 Claude Desktop 配置、不进日志、不上传云端。

[![CI](https://github.com/darming97/model-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/darming97/model-hub/actions/workflows/ci.yml)
![MIT](https://img.shields.io/badge/License-MIT-0E674E.svg)
![Node >= 22](https://img.shields.io/badge/Node.js-%E2%89%A522-339933.svg?logo=node.js&logoColor=white)
![macOS](https://img.shields.io/badge/macOS-arm64-1e2922.svg)

![模型坞概览](docs/screenshots/overview.jpg)

## 功能

- **任意兼容平台**：支持 API Key 的 OpenAI 兼容与 Anthropic 兼容接口；内置 OpenRouter、DeepSeek、OpenAI、Anthropic、OpenCode Go、Ollama、Command Code 模板，也可完全自定义 Base URL。
- **自动读取模型**：验证连接后读取 `/models`，同步上下文、视觉、推理能力字段；平台不提供模型列表时可手动填模型 ID，也可以使用无需 API Key 的本地服务（如 Ollama）。
- **OpenCode Go 订阅**：内置模板指向 `https://opencode.ai/inference/go/openai/v1`，自动为每个会话发送稳定的 `x-opencode-session` 与 `ModelHub/0.2.0` User-Agent。
- **本地模型库**：模型按平台分组，支持搜索与筛选。
- **三个 Claude 位置**：从模型库为 Opus / Sonnet / Haiku 档选择模型，变更摘要确认后再点「应用并重启 Claude」。只有「应用」会改写 Claude Desktop 的 3P 配置。
- **通用本地网关**：Anthropic 消息透传、OpenAI Chat Completions 双向转换、工具调用、SSE 流式、图片与用量统计、错误脱敏。
- **安全默认**：API Key 仅存在于主进程，使用 Electron `safeStorage` 加密后保存在本机；渲染层、快照、状态文件、日志中都没有明文 Key。
- **操作安全**：应用配置前自动备份 Claude 文件；写失败回滚网关与配置；重启失败、配置漂移、状态文件损坏都会在界面明确提示，不静默假成功。
- **统一体验**：中文界面、原生菜单栏单色标识、应用图标与产品标识「三轨入坞」。

| 模型分配 | 接入平台 |
| --- | --- |
| ![模型页](docs/screenshots/models.jpg) | ![接入平台页](docs/screenshots/connect-platform.jpg) |

更多界面与设计过程见 [design/model-hub](design/model-hub/) 与 [brand/preview.png](brand/preview.png)。

## 当前状态

`v0.2.0` 是可运行的开源开发版，核心闭环已经打通：

```
安装平台并验证连接 → 模型入库 → 分配到三个位置 → 应用并重启 Claude → Claude Desktop 使用模型
```

**已经验证**：Vitest 单元/集成/React 测试（18 个文件、112 个测试）、TypeScript 检查、electron-vite 构建、Playwright Electron 端到端流程（临时目录 + 本地假平台 + 真实本地网关）、electron-builder 打包与打包应用启动冒烟。

**尚在路线图里**（欢迎贡献）：

- 旧配置迁移的可视化向导（当前已有命令行入口 `--import-legacy`，见下）；
- 从旧 Electron 设置窗 + Tkinter 切换器 + launchd 的完整迁移向导（本仓库仍保留旧 CLI 路径）；
- OpenRouter PKCE / Codex OAuth 特殊适配器；
- Windows / Linux 登录自启开关与图形化服务管理（macOS 已提供 launchd 后台网关）；
- Developer ID 签名与公证的 macOS 安装包；
- Windows / Linux 实机验证与发布流水线。

> 这是一个本地工具，不是 Anthropic 官方产品。Claude Desktop 的第三方推理模式由其自身版本行为决定，使用时请遵守各模型平台的服务条款。

## 安全试用（推荐先这样跑）

当前仓库还带着旧版 launchd 网关脚本；如果这台 Mac 上旧网关正占用 `127.0.0.1:8787`，直接启动新应用会因端口冲突失败（不会破坏旧服务）。用隔离端口和临时数据目录试用：

```bash
npm install
npm run build

TMP=$(mktemp -d)
MODEL_HUB_USER_DATA="$TMP/userData" \
MODEL_HUB_PORT=8799 \
CLAUDE_3P_DIR="$TMP/Claude-3p" \
MODEL_HUB_DISABLE_CLAUDE_CONTROL=1 \
npm start
```

- 新应用在 `8799` 端口启动，状态、Claude 配置文件全部写在临时目录；
- `MODEL_HUB_DISABLE_CLAUDE_CONTROL=1` 只跳过对真实 Claude Desktop 进程的退出/重开，不会改动真实环境；
- 不设置这些环境变量时，默认端口为 `8787`，数据目录为 Electron 的 `userData`（macOS 通常是 `~/Library/Application Support/模型坞`）。

使用步骤：左侧 **平台 → 接入新平台** 填 Key 与 Base URL → **验证并读取模型** → 勾选模型保存 → 左侧 **模型** 分配 Opus / Sonnet / Haiku → **应用并重启 Claude** → 回到 **概览** 打开 Claude Desktop。回官方模式：概览页底部 **恢复官方模式**（带确认并会重启 Claude）。

### 从旧版迁移已有 Key 与位置

先退出旧版网关，再以 `--import-legacy` 启动新应用一次；它只读取旧 Claude 3P 配置、`channels.json` 和旧 Key 文件，不会覆盖已配置的目标状态：

```bash
# 先确保旧 launchd 网关已停用并备份旧配置
/Applications/模型坞.app/Contents/MacOS/模型坞 --import-legacy
```

导入后：已识别的平台与 Key 写入新应用（Key 加密），当前生效位置保留；缺失凭据、缺少 channels 或标签冲突会记入日志而不瞎猜。之后正常打开应用即可，不需要再带 `--import-legacy`。
### macOS 后台网关常驻（推荐正式使用）

把应用装到 `/Applications/模型坞.app` 后，在仓库里执行一次：

```bash
npm run service:install        # 或 node scripts/install-macos-service.mjs /Applications/模型坞.app
```

它会写入并加载 `~/Library/LaunchAgents/dev.claudedesktop.modelhub.service.plist`（`RunAtLoad` + `KeepAlive`，常驻进程参数为 `--service --background`）：

- 后台网关独立于界面窗口：**关闭窗口不退出进程；即使按 `Cmd+Q` 退出，launchd 也会立刻以无窗口方式重新拉起后台网关**；macOS 登录时由 launchd 自动启动并守护；
- 打开 `模型坞.app` 时，Finder/Spotlight 会把同一常驻进程的窗口唤出；
- 退出登录/关机时 launchd 正常停止服务；若需手动停止后台网关，使用菜单栏「停止后台网关并退出…」或 `npm run service:uninstall` 后再启动界面；
- 历史 Electron 登录项会被自动移除，避免和 launchd 服务重复启动。

## 开发

```bash
npm install
npm run dev          # electron-vite 开发模式
npm run typecheck    # Node + Web TypeScript
npm test             # Vitest 单元 + 网关集成 + RTL 组件测试
npm run build        # 主进程 / preload / 本地网关 / React 渲染层
npm run test:e2e     # Playwright 启动真实 Electron 的完整端到端流程
npm run dist         # 生成当前平台安装包（未签名）
```

`npm run test:e2e` 使用临时 userData、临时 `CLAUDE_3P_DIR`、随机空闲端口和本地假平台；不会修改真实 Claude 配置或占用真实网关端口。图标由 `npm run icons` 从 [brand](brand/) 的 SVG 生成。

## 架构

```
┌─────────────── Electron 主进程 (Node 22 / TS) ───────────────┐
│ ProviderService → 验证连接 / 读取模型 / 模型库                 │
│ AppService      → 唯一状态源 + 应用事务(网关 → Claude → 状态) │
│ SecretStore     → safeStorage 加密 Key，渲染层不可见           │
│ ClaudeService   → 备份 / 写 3P 配置 / 重启与恢复官方模式       │
│ GatewaySupervisor → utilityProcess 子进程 + 健康检查           │
└───────────────┬───────────────────────────┬──────────────────┘
                │ typed IPC + contextBridge │ 路由表（仅内存）
      React 渲染层 (四屏 UI)          本地网关 127.0.0.1:8787
                                         │ Anthropic 透传 / OpenAI 转换
                                         ▼
                              用户接入的模型平台
```

关键设计：状态文件只保存已应用的槽位；平台保存/刷新不会偷偷改槽位。应用事务在网关确认后才写 Claude，再写状态，最后重启 Claude；任何失败点都按设计回滚或明确报告。完整设计见 [架构文档](docs/superpowers/specs/2026-12-22-model-hub-architecture-design.md)，实施记录见 [计划](docs/superpowers/plans/2026-12-22-model-hub.md)。

### 目录

```
src/main/        Electron 主进程、Provider/Claude/状态服务、IPC
src/preload/     contextBridge 窄接口
src/gateway/     通用本地推理网关、Anthropic/OpenAI 适配与翻译
src/renderer/    React 19 + TypeScript 四屏界面、设计 tokens
src/shared/      contracts / Zod schemas / 平台模板
brand/           标识 SVG 源文件、品牌规范、预览
tests/           单元、集成、UI、Electron E2E
docs/            架构设计、实施计划、截图、上游旧文档
app/             图标生成脚本、旧 Electron 设置窗（迁移期兼容）
scripts/         旧 CLI 与启动脚本（上游文档保留）
```

旧版 CLI / 网关说明已归档到 [docs/legacy-upstream.md](docs/legacy-upstream.md)。

## 安全与隐私

- 网关只监听 `127.0.0.1`；非 loopback 的 Base URL 必须使用 https（本地服务可用 http），拒绝 URL 内嵌凭据、查询参数和片段。
- Key 在渲染层只作为用户输入短暂存在；磁盘上仅有 OS 加密后的密文，抓取日志与错误消息会脱敏 `Authorization`、`x-api-key`、`sk-…` 和具体 Key。
- 没有云端后端、遥测或账号系统。
- 更细的威胁模型见 [SECURITY.md](SECURITY.md)，标识规范见 [brand/README.md](brand/README.md)。

## 来源、致谢与许可

本项目源自 [luckeyfaraday/claude-desktop-gateway](https://github.com/luckeyfaraday/claude-desktop-gateway)（MIT），在其已验证的 Claude Desktop 第三方网关思路上重构并扩展了通用平台接入、模型库与统一桌面应用。原项目及其贡献者的版权与许可继续保留。

本项目以 [MIT License](LICENSE) 开源。欢迎提交 Issue 与 Pull Request。
