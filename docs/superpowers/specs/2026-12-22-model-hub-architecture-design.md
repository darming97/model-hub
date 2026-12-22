# 模型坞 · 技术架构与产品使用设计

- 状态：**待确认（本文件只是设计，不含实现代码）**
- 日期：2026-12-22
- 输入：上一轮四屏设计稿 [`design/model-hub/`](../../../design/model-hub/README.md)
- 现有工程：Node 22.23、Electron 33.4（上游版本偏旧）、纯 HTML/JS 设置窗、Node 网关、Python Tkinter 切换器、macOS launchd 服务

## 1. 先用一句话讲清楚

**模型坞是一个常驻 macOS 菜单栏的小工具：把任意 OpenAI 兼容 / Anthropic 兼容平台的 API Key 和 Base URL 接进来，自动读出模型，再从中挑三个分配给 Claude Desktop 的模型选择器。**

它不是聊天客户端，不是云端服务，也不是模型市场。

### 1.1 目标形态下，用户具体怎么用

1. 打开安装在「应用程序」里的**模型坞**。窗口消失后它继续留在菜单栏，不占 Dock。
2. 第一次使用，左侧 **平台 → 接入新平台**：
   - 选一个模板（OpenRouter / DeepSeek / OpenAI / Anthropic / 自定义），或直接选协议；
   - 填 API Key；挂平台的地址时改一下 Base URL；
   - 点**验证并读取模型**，下面列出从该平台读到的模型；
   - 勾选要加入模型库的模型 → **保存并加入模型库**。
   - 平台不提供模型列表时，手动填写模型 ID。
3. 左侧 **模型**：
   - 点 Opus / Sonnet / Haiku 三个位置之一；
   - 从模型库里挑一个模型；
   - 底部显示 `Sonnet 档：旧模型 → 新模型`，点 **应用并重启 Claude**。
4. 回到 **概览**，看到「已同步到 Claude Desktop」→ 点 **打开 Claude Desktop**；
   - 在 Claude Desktop 自己的模型选择器里选 DeepSeek / Claude / GPT 等你在模型坞里用的显示名；
   - 开始对话。**每天使用发生在 Claude Desktop，不需要每天打开模型坞。**
5. 以后要加一个平台、换 Key、刷新模型、换位置，才回到模型坞。
6. 要回 Claude 官方模式：模型坞里的次级操作「恢复官方模式」，有确认，不自动做。

关键边界：**保存一个平台或模型不会改现在的三个位置，也不会写 Claude 配置；只有「应用并重启 Claude」才会改槽位、写 Claude 配置并重启它。** 对已应用的平台原地修改 Key、地址或协议并保存时，新设置立即用于该平台当前已生效的路由（无需重启 Claude，因为这正是更新凭据/连接）；刷新模型只更新模型库，不自动动位置。

当前真正能用的版本仍是旧的 `Claude Switcher.app` + launchd + `Claude Desktop`。新使用体验要等这套架构实现并迁移完毕；**本文件不把设计稿说成已可操作的功能。**

---

## 2. 技术选型

### 2.1 结论

| 层 | 选择 | 说明 |
| --- | --- | --- |
| 应用壳 | **Electron 45.x**（目标稳定版；从现有 33.4 升级） | 已有 Electron、菜单栏托盘、Claude 启停代码；同时能承载 React 和本地 Node 网关 |
| 渲染层（前端） | **React 19.3 + TypeScript 7.1 + Vite 8 / electron-vite 6** | 多个状态流（平台校验、模型勾选、槽位应用、toast/错误），React 够用且可测试；不引 UI 框架 |
| 样式 | **原生 CSS + CSS Modules + 现有 design tokens** | 保留四屏设计稿的手工质感与一致性，不改成 Tailwind 或现成组件库 |
| UI 基础件 | 原生 `button / input / select / dialog`，少量 React 组件 | 无状态库不必要；对话框用原生 `<dialog>`，不引入整套组件库 |
| 图标 | `@tabler/icons-react` | 与设计稿同源 Tabler 图标，按需导入 |
| 客户端状态 | 轻量 store（Zustand）或 `useReducer`，按一个快照渲染 | 不引 Redux；主进程是唯一事实源，渲染层只缓存快照和表单草稿 |
| 本地后端 | **Node 22 + TypeScript**，Electron 主进程 + 本地 HTTP 网关 | 复用现有网关与映射逻辑；不需要 Express/Next/Nest |
| 校验 | **Zod 4** 共享 schema | IPC 输入、持久化 JSON、profile 数据都用同一套约束 |
| 本地存储 | **JSON 状态文件 + Electron `safeStorage` 加密的密钥文件** | 单用户、数据量小，不需要数据库；原子写入（临时文件 + rename） |
| 网关进程 | Electron `utilityProcess.fork` 启动的独立 Node 子进程 | 与 UI 解耦、流式响应不阻塞窗口；由应用托管生命周期，**取消 launchd** |
| 测试 | **Vitest 5 + React Testing Library；Playwright 1.66 Electron** | 单元、集成、真 Electron E2E；用本地假平台做端到端 |
| 打包 | electron-builder（升到与 Electron 45 兼容的稳定版） | 继续产出 macOS dmg，之后 Windows NSIS / Linux AppImage 沿用 |
| 包管理 / 运行时 | npm + Node 22.23（本机现成），仓库现有 package-lock | 保持单包（single package），不做 monorepo |

版本是 2026-12-22 的 npm 最新稳定值；开工第一天按 lockfile 固定并跑通 electron-vite 兼容性测试，不为追新单独升级。

### 2.2 考虑过、但不选的方向

- **Tauri 2 + Rust + React**：安装包更小、内存更低，但现有网关、翻译、流式处理都是 Node；要重写成 Rust 才能享受 Rust 后端的收益，否则还要拖一个 Node 子进程，复杂度更高、风险更大。当前瓶颈是产品/状态混乱，不是安装包大小。
- **Electron 继续用纯 HTML/JS + Python FastAPI 后端**：多一个 Python 运行时打包、多一个语言和工具链；Tkinter 切换器已经是这个分裂的产物。
- **Next.js / Electron 内建 Web 后端 / 云端账号后端**：全部是本机单用户状态，没有多端同步、搜索、协作需求；云端后端反而带来密钥上传和隐私负担。
- **SQLite / ORM**：平台、模型、槽位合计几十条记录；JSON + Zod + 原子写足够，等将来有长期调用历史/查询再考虑 SQLite。
- **Redux / Tailwind / shadcn**：对四屏设置型工具过重，且会稀释设计稿已有的视觉系统和手工组件。

### 2.3 为什么前后端仍值得分开

这里的「前端」是 Electron 渲染进程（React），「后端」是 Electron 主进程里的服务层 + 独立的本地 Node 网关。**没有远端后端。**

```
┌──────────────────────────── Electron 主进程 (Node 22 / TypeScript) ───────────────────────────┐
│  IPC Router (Zod)                                                                             │
│    ├─ ProviderService   验证接口、调用 /models、模型清单、增删改                               │
│    ├─ SlotService       三个位置（Opus/Sonnet/Haiku）的模型引用                               │
│    ├─ ClaudeDesktopSvc  读写 Claude-3p 配置、备份、重启 Claude、恢复官方模式                   │
│    ├─ SecretStore       safeStorage 加解密；密钥不离开主进程                                   │
│    ├─ StateStore        state.json、settings.json 原子读写                                     │
│    └─ GatewaySupervisor utilityProcess.fork 网关、发配置、健康检查                             │
└───────────────┬───────────────────────────────────────────────┬──────────────────────────────┘
                │ contextBridge / typed IPC                     │ utilityProcess IPC（含解密后的 Key）
┌───────────────▼──────────────────┐                ┌────────────▼─────────────────────────────┐
│  渲染进程：React + TS + CSS       │                │  本地网关进程（Node/TS，无窗口）           │
│  概览 / 模型 / 平台 / 接入平台     │                │  127.0.0.1:8787                          │
│  只显示快照，拿不到 Node 与密钥    │                │  RouteTable: 路由名 → provider + model    │
└──────────────────────────────────┘                │  Anthropic 适配 / OpenAI 适配 / 翻译       │
                                                    └────────────┬─────────────────────────────┘
                                                                 │ HTTPS / fetch
                                                    ┌────────────▼─────────────┐
                                                    │ 用户接入的模型平台         │
                                                    └──────────────────────────┘

Claude Desktop ──HTTP /v1/messages──▶ 本地网关 ──▶ 上游平台
```

---

## 3. 进程与生命周期决策

### 3.1 网关由应用托管，不再用 launchd（本版建议）

- 主进程用 `utilityProcess.fork()` 启动编译后的网关脚本，随应用启动。渲染进程不直接碰网关。
- 密钥只在主进程中用 `safeStorage.decryptString` 解出，再经内部 IPC 把当前路由表交给网关子进程；网关只把密钥放内存。
- 应用是菜单栏 App：关闭窗口 = 隐藏窗口，网关继续工作；设置登录自启（`app.setLoginItemSettings`）。
- 点「真正退出模型坞」= 网关停止，Claude Desktop 的 3P 模式将无法推理；退出前明确提示。这是本设计选择的取舍。
- **迁移时停用并删除** `~/Library/LaunchAgents/dev.claudedesktop.commandcode-gateway.plist`、卸载旧服务，不能新旧同时占 8787。开发期间用独立测试端口，不能动用户当前 8787 的服务，直到切换完成。

为什么不保留 launchd + 独立守护进程：那样主进程和网关需要各自解密 Key、各有一份状态更新通道，还要考虑网关先于 App 启动的临时配置格式，等于把今天「Tkinter 和各写一份配置」的分裂再做成系统服务。一个菜单栏 App 托管子进程更简单，也能确保同一时刻只有一个网关。若以后需要「不登录图形界面也常驻」，再增加一个独立守护模式，接口另行设计，v1 不做。

### 3.2 启动 / 应用 / 关闭的时序

**启动**：主进程读 `state.json` → 解密 `secrets.json` → 启动网关子进程 → 发送 `{ providers, slots, settings }` 路由表 → 开始健康检查 → 窗口显示快照。若没有平台/槽位，网关仍可监听 `/health`，但不暴露有效推理路由。

**验证平台**：`Renderer.testProvider(draft)` → Zod → 主进程用 `fetch` 请求模型列表（或允许手动 ID）→ 返回 `DiscoveredModel[]` 与验证结果 → 渲染层勾选。**验证阶段不落盘。**

**保存平台**：`Renderer.saveProvider(draft, selectedModels)` → 主进程再次验证（防 key 填错后保存）→ 加密 Key → 原子写 state/secrets → 更新网关配置（不改槽位）→ 快照推回。若该平台是编辑已有 key，空着的 key 字段表示复用旧密钥。

**应用槽位**：`Renderer.applySlots()` → 主进程校验三个槽位引用 → 网关确认新路由表 → 备份 Claude 配置 → 原子写 Claude 的 `configLibrary/<appliedId>.json` 和 `_meta.json` → 重启 Claude（如果它正在运行）→ 返回 `ApplyReport`。任何步骤失败都不静默，旧配置保留且可从备份恢复。

**健康检查**：主进程每 2 秒探 `GET /health`（超时 1.5 秒），把状态（starting / running / unhealthy / stopped + usage）写进快照；不是渲染层各自轮询。

**恢复官方模式**：次级入口 + 确认对话框 → 备份并移除 3P 网关配置 → 重启/提示重启 Claude → 网关仍在但不再被 Claude 使用。绝不自动执行。

---

## 4. 领域模型与数据

### 4.1 三个对象

```
Provider (平台)
  id, name, protocol, baseUrl, auth, models[], note?
        │
        ├── Model (模型)
        │     id, displayName?, origin: discovered | manual
        │
        └── Slot (位置)
              slotId: opus | sonnet | haiku
              routeName: claude-opus-5 / claude-sonnet-5-5 / claude-haiku-5-5
              modelRef?: { providerId, modelId }
```

**唯一业务事实源是主进程的 `AppState`；网关路由、Claude 配置、界面快照都从它派生。** 不再由 Tkinter、Electron 设置页或 `channels.json` 各自维护一份。

### 4.2 Provider

```ts
type ProviderProtocol = "anthropic" | "openai";
type AuthStyle = "bearer" | "x-api-key";
type ProviderAuth =
  | { kind: "none" }                                    // 本地 Ollama / 免鉴权兼容服务
  | { kind: "apiKey"; style: AuthStyle };

interface Provider {
  id: string;                 // uuid，生成后不变
  name: string;               // 用户可见，如 "DeepSeek" / "OpenRouter"
  protocol: ProviderProtocol; // 该平台的默认协议；单个模型可覆写（见 Model.protocol）
  baseUrl: string;            // 规范化后无尾斜杠
  auth: ProviderAuth;         // 平台鉴权方式；密钥本体只在 SecretStore
  modelListUrl?: string;      // 高级覆盖；默认按协议 /models
  note?: string;              // 仅展示，可空；例如「按量计费」「5 小时额度」，不参与任何逻辑
  models: StoredModel[];      // 已勾选加入模型库的模型（discovered + manual）
  lastValidation?: { ok: boolean; checkedAt: string; code?: ProviderErrorCode; message?: string };
  createdAt: string;
  updatedAt: string;
}
```

- `auth.style` 是技术必需项：`bearer` 发 `Authorization: Bearer`，`x-api-key` 发 `x-api-key`；`auth.kind: "none"` 不发鉴权头。模板只是预填值（名称、默认 protocol、默认 auth、Base URL 提示）；例如 OpenRouter = `openai/bearer`、Anthropic 官方 = `anthropic/x-api-key`、DeepSeek 的 Anthropic 兼容入口 = `anthropic/bearer`、Ollama = `openai/none`。高级里可改 auth。
- **模板不是路由特例**，任意自定义平台走同一条 `ProviderService` 路径；唯一允许模板附带的是可选的 `discoveryParser`（解析该平台非标准的模型列表，如 Command Code 的 `supported_endpoints`），它只产出模型描述，不进入推理路由的 if/else。
- 平台有默认 `protocol`，但发现结果**可以为单个模型给出 `protocol` 覆写**：普通平台继承默认协议；Command Code 这类一个目录中 Claude 走 Anthropic、其他模型走 OpenAI 的平台，由 `discoveryParser` 为每个模型写入 `protocol: "openai"` 覆写（Claude 模型继承默认 `anthropic`）。不需要为同一平台建两个 Provider。
- Base URL 规则写进 `ProviderService` 并测试：OpenAI 协议在其后接 `/chat/completions`、`/models`；Anthropic 协议接 `/v1/messages`、`/v1/models`。具体平台文档的 Base URL 不一致时，用户填其 API 根路径；高级里的 `modelListUrl` 可覆盖列表地址。
- **编辑已应用的平台**：`saveProvider` 验证成功后持久化，并在该平台被当前已应用槽位引用时立刻把新路由表发给网关（Key 轮换、换 Base URL、协议更改都不需要重启 Claude）。模型 `protocol` 是覆写、不是快照；改 Provider 默认协议时，继承默认协议的模型跟着变，有覆写的模型仍按覆写。
- 删除平台或移除模型：若被**已应用**的任何 Slot 引用，禁止删除/移除并告诉先改位置并应用；否则删除 state 条目、相关密钥，并刷新网关。渲染层未应用的草稿位置不构成引用，不会阻止清理。

### 4.3 Model

```ts
interface ModelCapabilities {
  vision?: boolean;           // 未知 = undefined，不假装
  reasoning?: boolean;
  contextLength?: number;
}

interface StoredModel {
  id: string;                 // 上游模型 ID，如 "deepseek-v4-pro" / "anthropic/claude-sonnet-4.5"
  displayName?: string;       // 可选；界面默认显示 id
  origin: "discovered" | "manual";
  protocol?: ProviderProtocol; // 可选覆写；省略继承 Provider.protocol
  capabilities?: ModelCapabilities;
}
```

- `DiscoveredModel = Omit<StoredModel, "origin">`；发现结果可带协议覆写与能力提示，普通平台通常都不带。
- 没有全局唯一的 `modelId` 假设；引用永远是 `ModelRef = { providerId, modelId }`，字符串键可用 `${providerId}\u0000${modelId}`。
- 模型库是所有 `Provider.models` 的并集；「模型」页可按平台筛选。
- 刷新平台模型列表时：**只更新可选的 discovered 列表**，不自动删除已加入模型库的模型；用户显式移除。新的发现结果在接入/刷新面板里勾选后追加。手动模型 ID 不受刷新影响；手动模型默认继承 Provider 协议，高级里可选覆写。
- 平台模型目录给出的协议信息是权威的：`supported_endpoints` 含 `/messages` 的模型才能走 Anthropic；只有 `/chat/completions` 的模型由 discovery 标成 `openai` 覆写。没有目录信息的手动/通用平台不预判可用性，允许选择；若上游不兼容，网关透传错误，不假装支持。目录明确标为两种协议都不支持的模型在发现结果中标 `incompatible`，不进入勾选列表（模板专属 parser 才产出该标记）。
- 平台能力（图片、推理）**不统一猜测**：`capabilities` 只能来自平台目录/已知快照（例如迁移 Command Code 的旧快照）或高级里的用户设置，未知就是 `undefined`。网关转换时：`vision === false` 才把图片替换成占位文字并警告；`true` 或 `undefined` 透传图片，让上游决定，失败就透传错误。`reasoning` 只在响应实际带 reasoning 字段时转成 thinking，不凭标记伪造。UI 不对未知能力打“支持视觉”的徽章。
- 计费/额度不猜测。`Provider.note` 是纯展示字段，不参与筛选、路由或任何判断。这是为了纠正上一版把「计费方式」当筛选字段的问题。

### 4.4 Slot 与 Claude 配置

```ts
interface SlotState {
  routeName: string;          // Claude Desktop 选择器用的模型名，保持无空格 Claude 风格
  modelRef: ModelRef | null;
}
type Slots = Record<"opus" | "sonnet" | "haiku", SlotState>;
```

- 三个 `routeName` 是稳定常量，用于 Claude `inferenceModels[].name` 与网关 `/v1/messages` 的 `model` 字段相互匹配；显示名由 `labelOverride` 单独给，不拿 `modelId` 冒充 Claude 路由名。值为空时，这个位置不会出现在 Claude 选择器中。
- **`state.slots` 只存最后一次成功应用到 Claude 的位置配置。** 模型页上的「已选但未应用」只存在于渲染层的 `draftSlots`；离开页面、刷新或重启应用不会保留未应用的草稿（界面显式标示“尚未应用”）。`applySlots(nextSlots)` 成功提交后才替换 `state.slots`；概览只展示 `state.slots` 和 Claude 的实际模式。这样不存在「已分配但没应用」的持久状态。
- 三个位置是否存在取决于用户保存的配置；当前旧版 DeepSeek 预设只启用两个位置，不要求凑满三个。
- 当前 `channels.json` 的 `name → {label, model}` 在内存中升级成 `routeName → { providerId, modelId, protocol, capabilities }` 后只下发给网关；不再作为外部配置文件被别的脚本改。
- 兼容迁移：旧 `inferenceModels`/`channels.json`/`presets` 只作为**一次性导入来源**（导入优先级见 §9.1），读入后转换成新 `providers + slots`，随后旧文件不再写。
- 运行时 `claude.mode` 由检查 Claude-3p 配置得出：`"gateway"`（指向本地网关且 `inferenceModels` 由我们写入）/`"official"`/`"unknown"`；另有 `drifted: boolean` 表示 Claude 配置里的启用槽位与 `state.slots` 不一致。Restore 官方模式只用它切 Claude 配置，不清空已保存的 `slots`；用户再次 Apply 即可恢复。

### 4.5 状态类型与运行时快照

```ts
interface AppSettings {
  host: "127.0.0.1";
  port: number;                 // 默认 8787
  launchAtLogin: boolean;
}

interface AppState {
  schemaVersion: 1;
  providers: Provider[];        // 包含已选模型、验证元数据；不含 Key
  slots: Slots;
  settings: AppSettings;
}

interface AppSnapshot {
  state: AppState;
  runtime: {
    gateway: {
      state: "starting" | "running" | "unhealthy" | "failed" | "stopped";
      revision: number;
      error?: AppError;
    };
    claude: {
      running: boolean;
      mode: "gateway" | "official" | "unknown";
      drifted: boolean;             // Claude 实际启用槽位 != state.slots
      appliedAt?: string;
    };
    usage?: UsageSummary;
  };
}
```

快照**不含密钥**；`state` 落盘（`settings` 也可单独成文件，但对渲染层是同一快照形状）。

### 4.6 持久化位置与格式

存放目录：Electron `app.getPath("userData")`（macOS 为 `~/Library/Application Support/<productName>/`）。开发可通过环境变量覆盖 userData，测试使用临时目录。

```
model-hub/
  state.json          # schemaVersion, providers, slots, settings；不含 Key
  secrets.json        # { version: 1, items: { [providerId]: base64(safeStorage ciphertext) } }；0600
  backups/claude-3p/  # 每次 apply 前的 Claude 配置备份（保留最近 N 份）
  logs/               # 轮转后的本地日志；不含 Key，正文已脱敏
```

- 所有写入：`mkdir(0700)` → 写同目录临时文件 → `chmod(0600)` → `rename`。Schema 用 Zod 校验；读到坏 JSON 不覆盖，备份坏文件并报错给 UI。
- 启动时如果 `schemaVersion` 较旧，只做显式、可回滚的迁移；不静默丢掉识别的字段。
- Key 存在 `secrets.json`，由 `safeStorage.encryptString` 加密（macOS 由 Keychain 托管主密钥）。若 `safeStorage.isEncryptionAvailable()` 为 false，**拒绝保存 Key**并显示原因，不降级写明文。任何明文 Key 不写盘、不进日志、不进 renderer 快照。
- 多平台同名 Key 引用互不覆盖；更新 Key 只需替换该 `providerId` 的密文对象。
- 未来成本历史/请求明细需要查询时，再迁 SQLite；v1 不预埋数据库。

---

## 5. 后端模块与接口

### 5.1 主进程服务

| 模块 | 责任 | 不做 |
| --- | --- | --- |
| `StateStore` | 载入/校验/迁移/原子保存 state 与 settings | 不存明文密钥 |
| `SecretStore` | `encrypt/decrypt/delete`，以 providerId 索引；可用性检查 | 不暴露给 IPC 原始返回值 |
| `ProviderService` | 模板、URL 规范化、验证连接、发现模型、保存/更新/删除、刷新 | 不直接改 Claude 或槽位 |
| `SlotService` | 三个槽位的赋值/清空；构造待应用的路由表 | 不直接调用 osascript |
| `ClaudeDesktopService` | 定位 Claude-3p 配置、备份、写 `configLibrary` 与 `_meta.json`、重启 Claude、恢复官方 | 不存 Key |
| `GatewaySupervisor` | `utilityProcess.fork`、发送路由表、接收 ack、健康轮询、异常重启 | 不在主进程里转发推理流量 |
| `AppStateService / IpcRouter` | 合并快照、Zod 校验入参、向窗口推送 `snapshot` 事件 | 不做业务判断 |
| `Logger` | 滚动日志、脱敏 Authorization/x-api-key/query secrets | 不把密钥写错误上报 |

### 5.2 ProviderService：验证和发现

`testProvider(draft)` 与 `saveProvider(draft, selected)` 共用一个纯核心 `discoverProvider(draft, deps)`：

```ts
type CredentialInput =
  | { action: "keep" }
  | { action: "set"; apiKey: string }
  | { action: "clear" };

interface ProviderDraft {
  providerId?: string;          // 编辑已有平台时必填（test/save 都需要据此使用已存 Key）
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  auth: ProviderAuth;           // none 或 apiKey + style
  modelListUrl?: string;
  credential?: CredentialInput; // 新建时：apiKey 必须 set；编辑时缺省 = keep
}

// DiscoveredModel：见 4.3，可带 protocol / capabilities
type ProviderTestResult =
  | { ok: true; models: DiscoveredModel[]; warnings: string[]; authUnsaved?: boolean }
  | { ok: false; code: ProviderErrorCode; message: string };
```

行为：

1. 校验 `name` 非空、Base URL 是 http(s)；**除 loopback（localhost/127.0.0.1/::1）外，不允许 http，只用 https**；规范化尾斜杠、拒绝带凭据的 URL。
2. 拼模型列表 URL：
   - `openai`: `{baseUrl}/models`（baseUrl 通常已含 `/v1`）
   - `anthropic`: `{baseUrl}/v1/models`（baseUrl 通常不含 `/v1`）
   - 有 `modelListUrl` 则用它，仍需通过 URL 校验。
3. 鉴权头：`auth.kind === "none"` **不发任何鉴权头**（无 Key 的本地服务合法）；`apiKey + bearer` 发 `Authorization: Bearer`；`apiKey + x-api-key` 发 `x-api-key` 加 Anthropic 版本头。`credential.action === "set"` 用新 Key；`keep` 由主进程按 `providerId` 从 SecretStore 取；`clear` 等于切到无 Key。**输入框空字符串永远不等同于 clear**；clear 只能由显式「移除 Key（改为无需鉴权）」操作提交。新建 apiKey 平台但未 set → 校验错误 `api_key_required`。
4. 发送 `GET`，超时 15s，AbortController 由请求结束/页面取消释放。永远不在返回值、日志、错误消息中包含 Key。
5. 解析结果容错：OpenAI `{ data: [{id,...}] }` / Anthropic `{ data: [{id, display_name,...}] }`；没有 id 的条目丢弃。对不认识的 JSON 返回 `invalid_response`，不崩溃。
6. 错误细分：
   - `401/403` → `auth_failed` → UI「这个 Key 没有通过平台验证」
   - `404/405` → `model_list_unsupported` → UI「平台没有提供模型列表，可以手动填模型 ID」
   - 无 Key 平台若上游 401/403 → `auth_required`，提示该平台实际上需要鉴权
   - 网络/超时/DNS → `unreachable`
   - 429 → `rate_limited`（不自动重试，直接按失败处理）
7. 保存时再调用一次 `discoverProvider`（复用同一校验核心与已存 Key）成功后才写盘；如果 `model_list_unsupported` 但至少有一个有效手动模型 id，则允许保存并标 `未验证模型列表`，不假装已连上。`ProviderTestResult.authUnsaved` 只用于提醒“保存后 Key 才会持久化”。
8. 刷新（已有平台无新 Key）复用存储的 Key，永远不让 Key 回渲染层。
9. 编辑后保存：`ProviderService` 更新 state → 通知 `GatewaySupervisor` 重新下发**使用当前 `providers + state.slots` 派生的路由表** → 返回快照。若该平台未被任何已应用槽位引用，网关路由集不变；若被引用，新凭据/地址立即生效。保存本身不写 Claude 配置文件、不重启 Claude。

平台「模板」是 `templates.ts` 的常量数据；带 `discoveryParser` 的模板（如 Command Code）额外解析每模型协议/能力，不改变通用校验/保存路径。

### 5.3 密钥与 IPC 边界

- 渲染层只能发送用户刚输入的 key 作为 draft；保存成功后快照只暴露 `hasKey: true`、`lastValidation`，不返回原始 key 或密文。
- IPC 通道都有 Zod schema；主进程 `ipcMain.handle` 捕获错误并转成稳定的 `{ ok:false, error:{code,message} }`，不把 Node 堆栈或上游响应头原样丢给 UI。
- preload 只暴露一个窄的 `window.modelDock` API（`contextIsolation: true`, `nodeIntegration: false`）。
- 开发可直接验证：

```ts
interface DesktopBridge {
  getSnapshot(): Promise<AppSnapshot>;
  testProvider(draft: ProviderDraft): Promise<ProviderTestResult>;
  saveProvider(draft: ProviderDraft, selectedModels: StoredModel[]): Promise<Result<{ providerId: string }>>;
  refreshProvider(id: string): Promise<ProviderTestResult>;
  removeProvider(id: string): Promise<Result<void>>;
  removeModel(providerId: string, modelId: string): Promise<Result<void>>;
  applySlots(nextSlots: Slots): Promise<Result<ApplyReport>>;
  openClaude(): Promise<Result<void>>;
  restoreOfficial(): Promise<Result<void>>;
  onSnapshot(listener: (snapshot: AppSnapshot) => void): () => void;
  onToast(listener: (toast: AppToast) => void): () => void;
}
```

- `testProvider` 无副作用；`saveProvider` 才持久化（并可热更新已应用路由的凭据，见 5.2-9）；**没有持久化 `assignSlot`**：位置草稿保存在渲染层 `draftSlots`，`applySlots(nextSlots)` 是唯一改槽位、写 Claude 配置并重启的入口。**「应用」不会隐身在输入框失焦时发生。**
- `selectedModels` 是用户从本次发现结果勾选的模型 + 手动模型，主进程重新规范化并校验 `origin`；不接受渲染层伪造的 `apiKey`/密文字段。

```ts
type ApplyReport = {
  status: "applied" | "applied_restart_pending" | "applied_claude_not_running" | "failed";
  slots?: Slots;                // 成功提交后的快照
  appliedAt?: string;
  warnings?: AppError[];
  error?: AppError;
};
```

`status === "failed"` 时 `state.slots`、Claude 配置都没变；后两种 `applied_*` 已经提交，只是 Claude 需要手动重开或没在运行。

### 5.4 本地推理网关

网关是独立可单测的 Node 模块，入口与主进程分开编译；主进程用 utilityProcess.fork 启动，二者通过 MessagePort 通信。

```
Gateway → 主进程 IPC
  { type: "configure", revision, routeTable: GatewayRoute[], host, port }
  { type: "configured", revision }
  { type: "log", level, message }
  { type: "fatal", message }

GatewayRoute = {
  routeName: string,
  modelId: string,
  protocol: ProviderProtocol,        // 已解析：model.protocol 覆写 ?? provider.protocol
  capabilities?: ModelCapabilities,
  upstream: {
    baseUrl: string,
    auth: ProviderAuth,
    apiKey?: string                  // 仅内存；auth.kind === "none" 时没有
  }
}
```

- 路由表只来自主进程。网关不读磁盘配置、不读 `channels.json`、不读环境变量里的旧 key；开发集成测试可以直接注入路由表。
- 监听 `127.0.0.1` 的配置端口（默认 8787）；仅 loopback，不提供 LAN 模式。
- **`POST /v1/messages`**（Claude Desktop 的入口）：
  1. 解析 JSON body；若 `stream` 则响应 SSE。
  2. 用 `body.model` 在 RouteTable 中查到 `route`；未知路由返回 Anthropic 风格 `404`（不发上游、不猜默认模型）。
  3. 按已解析的 `route.protocol` 调适配器：
     - `anthropic`: 把路径 `/v1/messages` 拼到 `route.upstream.baseUrl`，原样转发支持的字段；`auth.kind === "none"` 不加鉴权头，`bearer` 加 `Authorization: Bearer`，`x-api-key` 加 `x-api-key` 和 Anthropic 版本头；转发响应、SSE、错误状态。
     - `openai`: 复用并从现有的 `anthropicToChatRequest`、`chatResponseToAnthropic`、`streamChatAsAnthropic` 提取的纯函数，把 Anthropic 请求转成 `/chat/completions`，再转回 Anthropic 消息/流；支持工具调用、tool result、图片按模型能力提示（见 4.3）、思考字段、usage 计量。
  4. **流式**：逐块解析上游 SSE 并即时写回；客户端断连时 abort 上游请求；不得整包缓冲。
  5. **错误**：把上游状态和 JSON 错误体翻译为 Anthropic 错误形状；保留 `retry-after`；**透传前剔除或脱敏任何可能回显 key 的字段/头**。
  6. **用量**：网关内记录本次进程内请求/tokens，`GET /health` 返回汇总（沿用现有 `token-usage.mjs` 数据形状）；不做账本、不落盘敏感内容。
- **`GET /health`**：`{ ok, gatewayRevision, routeCount, health? }`；不返回 key、不返回完整 baseUrl＋凭据。
- 不做额外公开 `/v1/chat/completions` 供外部使用；Claude Desktop 只需要 Messages 入口和一个本地状态。`/v1/models` 仅诊断用途，可返回 routeName 列表，不暴露密钥。
- 网关监听端口由 `settings.port` 决定；端口被占用 → 网关启动失败 → 快照 `gateway.state = "failed"` + 错误说明，不自动选随机端口（Claude 配置里指向固定端口）。

### 5.5 协议适配器接口

```ts
interface UpstreamAdapter {
  listModels(ctx: ProviderHttpContext, signal: AbortSignal): Promise<DiscoveredModel[]>;
  // 推理在网关侧：接收已解析 Anthropic 请求、路由、响应 writer，而不是把 fetch 明细散在各处
  invoke(ctx: GatewayInvocation): Promise<void>;
}
```

- 两个实现 `AnthropicCompatibleAdapter`、`OpenAICompatibleAdapter`；公共 HTTP/超时/脱敏/流读取放 `http.ts`。`listModels` 按协议解析标准返回；`templates.ts` 的 `discoveryParser` 只增强解析（例如 Command Code 的 `supported_endpoints` 映射为每模型 `protocol`，`vision/reasoning` 作为可选提示）。
- 把现有 `src/commandcode-gateway.mjs` 里的转换函数抽成无 IO 的纯模块并保留其现有测试向量；`token-usage.mjs` 复用。`providers` 的特例只通过模板/发现解析器表达，不在协议层写 if provider.id === ...；网关路由只看 `route.protocol` 与 `route.modelId`。

### 5.6 ClaudeDesktopService

沿用现在已验证的 Claude-3p 路径，但变成唯一写入者：

- 使用 `src/platform-paths.mjs` 中 `defaultClaude3pDir()` 的平台路径；macOS 为 `~/Library/Application Support/Claude-3p`。
- 读取 `configLibrary/_meta.json` 找 `appliedId`；写回前把目标配置和 `_meta.json` 复制到 backups，然后原子更新 `inferenceProvider: "gateway"`、`inferenceGatewayBaseUrl`、`inferenceGatewayAuthScheme`、`inferenceGatewayApiKey`、`inferenceModels` 等已验证字段。**不发明未验证过的 Claude 配置字段。**
- `inferenceModels` 由 Slots 生成：每个已分配槽位一条 `{ name: routeName, labelOverride: provider/scoped displayName, anthropicFamilyTier: slot, isFamilyDefault: true }`（最终形状以现有能工作的 `switcher.py`/`configure-commandcode.mjs` 产物为准做兼容性验证）。
- 无已分配槽位时不允许 apply，并给明确空态，不把空数组写进 Claude 配置。
- 重启 Claude：仅在 Claude 正在运行时 `AppleScript quit → 等待进程退出（超时 20s）→ open -a Claude`；没运行则「打开 Claude Desktop」按钮负责。尽量沿用现有 switcher 的稳健等待逻辑，期间 UI 显示进度。不要用 `kill -9`。
- 恢复官方：把 `Claude-3p/claude_desktop_config.json` 的 `deploymentMode`/3p 相关键恢复到官方模式，清除指向本地网关的配置；沿用 `restore-claude.mjs` 已实现的逻辑并抽成函数。需要确认。

### 5.7 应用事务、并发与恢复

`applySlots(nextSlots)` 是唯一改槽位的入口；所有会改 state / Claude 文件的操作在主进程经同一个异步互斥锁串行，界面在 `applying` 时禁用再次点击和平台删除/保存，避免交错写入。

**正常提交步骤**

1. 校验 `nextSlots`：非空、每个非空位置的 `providerId/modelId` 必须存在；从 Provider 解析 model 是否存在并构造新的 `GatewayRoute[]`（协议与能力已在此时解析）。校验失败：不进入后续步骤，返回 `failed`，什么都不改。
2. 向网关发新路由表并等待 `configured(revision)`（2s 超时 + 可取消）；失败则把旧路由表重新下发并返回 `failed`。**此时还没写任何 Claude 文件。**
3. 读当前 Claude 配置与 `_meta.json`，完整复制到带时间戳的备份目录；备份失败 → 下发旧路由表并返回 `failed`。
4. 生成新的配置 JSON 到临时文件，`fsync` 后 rename 成新 `configLibrary/<newId>.json`；随后把 `_meta.json` 原子替换为 `{ appliedId: newId }`。`_meta.json` 的替换是 **Claude 配置侧的提交点**。
5. 原子写 `state.json`（`slots = nextSlots`）并递增本地快照的 `appliedAt`。**这是应用状态的提交点。**
6. 如果 Claude 正在运行：`AppleScript quit` → 等 `pgrep Claude` 退出（最多 20s）→ `open -a Claude`；不在运行则跳过，交给用户在概览点「打开 Claude Desktop」。

**部分失败与报告**

| 失败点 | 已发生 | 处理 | 返回 / UI |
| --- | --- | --- | --- |
| 校验 / 网关确认失败 | 仅内存尝试 | 旧路由表保持/重下；无文件改动 | `failed`，状态不变 |
| 备份失败 | 无 Claude 改动 | 重下旧路由表 | `failed` |
| 写新配置或替换 `_meta.json` 失败 | 新配置文件可能是孤儿 | 用备份恢复旧 `_meta.json`、删新文件、重下旧路由表；写失败多半是磁盘/权限错误，不覆盖旧文件 | `failed`，状态不变；旧配置仍可用 |
| `state.json` 写失败（meta 已换） | Claude 指向新、state 仍旧 | 尝试用备份恢复旧 `_meta.json`、重下旧路由表；恢复也失败则标记 `needs_reconciliation`，概览给「重新应用 / 恢复官方」 | `failed`；绝不静默留下不一致 |
| Claude 重启超时/失败 | 配置已提交，state 已提交 | **不回滚已提交的配置**；记录警告；概览显示「已应用，请手动退出并重开 Claude Desktop」 | `applied_restart_pending` |
| Claude 当时没运行 | 配置已提交 | 正常结果 | `applied_claude_not_running` |
| 全部成功 | — | — | `applied` |

- 进程在步骤 4/5 之间崩溃：重启后网关只会加载 `state.json` 中的旧 slots；`ClaudeDesktopService.inspect()` 比对 Claude 配置与 `state.slots`，设置 `claude.drifted = true`、`mode` 仍为实际模式；概览给「重新应用」/「恢复官方模式」，绝不自动再写 Claude 配置。步骤 2/3 崩溃时丢失的只是未提交尝试，旧状态完好。
- 不需要 WAL 日志：单个文件用原子 rename，跨文件的短暂窗口在下次启动被显式检测为 drift。备份保留最近 N 份（例如 10），仅用于恢复与排错。
- Restore 官方也走同一把锁，步骤：备份 → 原子改回官方配置 → 更新 runtime 的 `claude.mode="official"`；不清 `state.slots`，不清 providers。失败返回 `failed` 并保留备份路径。它不是「应用」的一部分。
- 对已应用平台保存新 Key/地址成功时：只做步骤 2 的网关配置（无 Claude 写、无重启）；如果网关确认失败，state 也不应更新——因此 Provider 保存事务顺序 = 校验 → 原子写新 state/secrets → 网关下发（失败则回滚旧 state/secrets 并恢复旧路由）→ 返回成功；实现用同一个 mutex。若回滚失败，快照标 `gateway.revision` 落后并按 drift/health 显示，不能称已生效。

---

## 6. 前端架构（渲染进程）

### 6.1 目录

```
src/
  shared/
    contracts.ts          # Provider, ModelRef, Slot, AppSnapshot, ApplyReport, AppError
    schemas.ts            # 同一套 Zod schema，主进程/渲染层共用
    templates.ts          # 平台模板（UI 与 ProviderService 共用）
  main/
    index.ts              # app, tray, BrowserWindow, login item, quit
    ipc.ts                # DesktopBridge 的 ipcMain handlers（薄）
    services/             # ProviderService, SlotService, ClaudeDesktopService,
                          # SecretStore, StateStore, GatewaySupervisor
    providers/            # discoverProvider, url rules, adapters 列表
  preload/index.ts        # contextBridge.exposeInMainWorld("modelDock", ...)
  gateway/
    index.ts              # utilityProcess 入口
    server.ts             # http server, /v1/messages, /health
    route-table.ts
    adapters/anthropic.ts
    adapters/openai.ts
    translate/anthropic-to-openai.ts
    translate/openai-to-anthropic.ts
    translate/stream.ts
    usage.ts
  renderer/
    index.html
    main.tsx
    app/App.tsx, routes.tsx
    pages/OverviewPage.tsx, ModelsPage.tsx, PlatformsPage.tsx, ConnectPlatformPage.tsx
    components/...         # Button, StatusDot, SourceRow, SlotTabs, ModelOption, ApplyBar,
                           # Dialog, Toast, Field
    stores/app-store.ts
    styles/tokens.css, base.css
```

旧 `app/*.mjs|html|js`、旧的各网关与脚本在新实现验收后归档/删除；在迁移过程中可以保留 `legacy/` 作参考，不和新入口同时运行。

### 6.2 渲染原则

- **一个快照来源**：主进程推送 `AppSnapshot`（gateway 状态、providers、state.slots、settings、usage、claude.mode/drifted）；页面只订阅和渲染 snapshot，自己仅保留表单草稿（如正在编辑的 API key、勾选中的模型、`draftSlots`）。
- 接入页草稿状态机：`idle → testing → discovered | manual_only | error → saving → saved`。`testing` 时主按钮禁用并显示 spinner（遵循 reduced-motion 时无旋转动画），`error` 显示靠近相关字段的可读错误与「重试」。`manual_only` 表示列表不可用，用户能填模型 ID；没有至少一个有效模型不允许保存。
- 接入页的 Key 输入框为空 = 编辑时保持旧 Key（不提交任何 `credential`）；输入新值 = `credential:{action:"set"}`；单独的「移除 Key（改为无需鉴权）」动作 = `credential:{action:"clear"}` 且 `auth:{kind:"none"}`，需确认。新建平台时 Key 为空且 auth 是 apiKey 时直接提示必填。属于 `auth.kind:"none"` 的模板不显示 Key 必填。
- 模型页：`draftSlots` 是本地 UI 状态，初始为 `state.slots`；选择位置/模型只改草稿并在底部显示变更摘要；未变更时主按钮自动禁用显示「已是当前模型」。点击主按钮调用 `applySlots(draftSlots)`；成功后以返回的 slots 更新基线，`applied_restart_pending`/`not_running` 用黄色/中性提示并给“手动重开”/“打开 Claude”下一步。离开页面丢弃未应用草稿；有草稿时侧栏/离开提示可确认放弃。
- 概览是只读结果：空状态（没有平台 → 引导去「平台」；平台但无位置 → 引导去「模型」）、就绪（`mode=gateway && !drifted && gateway running`）、官方模式（`mode=official` → 主按钮改为「使用模型坞配置」重新 Apply）、网关失败、配置漂移（提示重新应用）、平台已被外部移除导致的无效槽位，各有明确下一步。概览只展示 `state.slots`，不展示未应用草稿。
- 平台列表的管理操作：编辑（同接入表单，key 留空=保持不变，不会清 Key）、刷新、移除 Key（只允许改成 no-auth，显式确认）、删除（被已应用槽位引用时禁止并解释：先到模型页换位置并应用）；移除被引用的单个模型同理禁止。
- 无障碍：真按钮/表单标签、焦点可见、`aria-live` 用于 toast/测试结果、对话框焦点陷阱与返回；点击区 ≥ 24px（触屏目标建议 44px，但目前是桌面鼠标工具）。保留 `prefers-reduced-motion`。
- 视觉：直接把 `design/model-hub/tokens.css` 与本版四屏结构作为基线和验收对照；不用组件库默认皮肤。

### 6.3 页面 ↔ 数据映射

| 页面 | 读 | 写/动作 |
| --- | --- | --- |
| 概览 | `claude.mode/drifted`、`state.slots`、usage、gateway 状态 | `openClaude()`、`restoreOfficial()`、官方/漂移态时 `applySlots(state.slots)` |
| 模型 | 模型库（按 provider 分组）、`state.slots` 基线、本地 `draftSlots` | 本地改草稿；`applySlots(draftSlots)` |
| 平台 | providers（name/protocol/auth/baseUrl/status/models count/hasKey） | `refreshProvider()`、`removeProvider()`、`removeModel()`、进入编辑 |
| 接入平台 | 模板、draft 表单、`ProviderTestResult` | `testProvider()`、`saveProvider()`、手动模型 ID（本地草稿） |

---

## 7. 安全与隐私

- API Key 只存在主进程的 `safeStorage` 密文与网关子进程内存中；渲染层、日志、错误、遥测、Claude 配置里都没有平台 Key。
- URL 白名单协议 http(s)；非 loopback 禁 http。模型请求在网关；模型发现请求在主进程，均为直接出站，不经第三方中转。
- 日志脱敏：`authorization`、`x-api-key`、疑似 `sk-...`/`Bearer ...` 一律替换为 `[redacted]`；错误响应体在展示前裁剪。
- 网关只监听 loopback；若验证可行，使用每安装随机本地 token 放进 Claude 的 3P 配置（当前旧配置有 `inferenceGatewayApiKey` 字段可承载）并要求请求携带；若 Claude 的实际行为无法验证，回退到仅 loopback 并记录为限制，不假设它发送 token。
- 删除 provider 时同时删除其密文；备份中不包含 Key。Claude 配置备份也不包含 Key（只有本地网关占位值）。卸载是否清数据由用户控制，文档说明目录位置。
- Electron 安全基线：`contextIsolation:true`、`nodeIntegration:false`、`sandbox:true`（preload 仅用白名单 API）、禁止渲染层加载远端内容、CSP、`setWindowOpenHandler` 拒绝外部窗口、导航白名单。

---

## 8. 测试与验收

### 8.1 测试金字塔

- **纯函数/单元（Vitest）**：URL 规范化与协议拼接、auth 头构造（bearer / x-api-key / none）、discoverProvider 解析/错误分类、模型去重、同一目录混协议的解析（Command Code `supported_endpoints` → 每模型 `protocol` 覆写与能力字段）、Slot → routeTable 派生、Anthropic ↔ OpenAI 转换（把现有 `test/commandcode-gateway.test.mjs` 迁移成 Vitest 并共享 fixture）、Claude 配置生成。
- **服务集成（Vitest + 临时目录 + 本地假 HTTP 平台）**：
  - 假平台提供 `/models`、`/chat/completions`、`/v1/messages`、SSE；
  - ProviderService 验证成功→保存→刷新→删除；401/404/超时分支；无 Key 平台不发送鉴权头；空输入+`keep` 沿用旧 Key、显式 `clear` 才移除，切换 auth 必须给 set；被已应用槽位引用的 provider/model 删除被拒，清除引用并应用后可删；
  - StateStore 原子写/坏 JSON/迁移；SecretStore 用 mock safeStorage 验证不含明文；
  - 应用事务（用故障注入的假文件/假重启器/假网关）：网关确认失败、备份失败、写配置失败、`state.json` 写入失败、Claude 重启超时、Claude 未运行分别得到 5.7 表中的结果；任一失败点后 state 与已落盘 Claude 配置不出现未标记的不一致；模拟“meta 已写但 state 未写”后重启 → 检测 `drifted=true`，概览给重新应用；
  - 网关：真实监听随机端口，主进程/测试发配置，客户端发 `/v1/messages` 流式/非流式，核对上游收到路径、鉴权、模型 id 与回包 JSON；同一 Provider 内 Anthropic 模型与 OpenAI 覆写模型各走各自路径；unknown/false/true 视觉标记三种行为。
- **Electron E2E（Playwright `_electron.launch`，temp userData + temp Claude-3p 目录 + 假平台 + 假重启器）**：
  1. 启动 → 空态 → 接入假平台（填 key/baseUrl）→ 读取模型 → 勾选保存 → 平台列表出现；无 Key 本地假平台能接入；
  2. 模型页分配 Opus/Sonnet → 变更摘要 → 应用 → 检查临时 Claude 配置内容、备份、网关路由得到更新；**选择后未点应用就刷新/离开再回来，`draftSlots` 不生效且 `state.slots` 仍是旧值**；
  3. 真流式请求走通假平台的 `/v1/messages` 与 OpenAI `/chat/completions` 两条路径；同一假平台内混合协议也走通；
  4. 编辑已应用平台的 Key/Base URL 保存后网关热更新且 Claude 配置不变；空 Key 输入保留旧 Key，只有显式“移除 Key”才清；
  5. 错误 key、断开连接、删除被槽位引用的平台、Restore 确认取消/确认、Claude 重启失败后 UI 提示手动重开、漂移检测；
  6. 关闭窗口隐藏但网关仍可用；退出应用网关停止；
  7. Key 从不出现在 renderer 的 visible text/state dump、日志和 `state.json`；草稿 Key 只在提交瞬间经 IPC。
- **真实兼容性冒烟（人工，不能在 CI 代替）**：开发者自己的 DeepSeek/Command Code 账户、一个 OpenAI 兼容平台；重开 Claude Desktop 确认三个位置出现在其选择器、真实对话流式可用。不要用真实 Key 写进自动化测试或日志。
- **旧功能回归**：现有网关翻译测试全过；对 OpenRouter、Codex OAuth 若尚未迁移，明确保留其旧路径或暂不支持，不能悄悄消失。

### 8.2 验收（Definition of Done）

- 新用户可以从零（清空 app data、清空 Claude-3p 配置的 temp 环境）完成：接入平台 → 读模型 → 选模型 → 分配 → 应用 → 在 mock Claude 入口收到响应。
- 任意一个兼容平台可用 key/baseUrl 接入；不支持列表的平台可手动填模型 ID 并可用。
- 只有 apply 会改 Claude 配置，且一定先备份；提交前失败可读错误并保留旧状态，提交后的重启失败明确报告“需手动重开”而非回滚或假装成功。
- 保存平台/刷新只改模型库与（被引用的）网关凭据，不写 Claude 配置；空 Key 不会意外清掉已存 Key，无 Key 平台可工作。
- 重启应用后 providers、models、state.slots、health 状态正确恢复；未应用的 draft 不会持久化；漂移会被标出；Key 加密存储且不出主进程。
- 旧 Tkinter、launchd、旧设置窗不会同时写入配置；卸载/迁移步骤有文档与脚本。
- 四屏页面通过 `check_design` 的结构/对比度/点击区检查；真 Electron 下通过 E2E。

---

## 9. 开发阶段与迁移（设计确认后才展开为实施计划）

这些是阶段边界，不是现在的逐任务计划；确认设计后用 writing-plans 生成带文件、接口、测试的任务计划，再按批准的方式开发。

1. **先保存基线**：当前工作区有未提交的上游改动、Command Code、switcher、design 等未跟踪文件。开发前建立分支/commit 基线，保证可回退；不要把用户在用的配置和密钥提交。
2. **M1 主进程骨架与数据层**：TypeScript/electron-vite 工程骨架、shared contracts/schemas、StateStore、SecretStore、ProviderService + discover（假平台测试）、templates。此时没有新 UI，也先不动 8787 的旧服务。
3. **M2 通用网关**：把转换函数抽纯模块，新增通用 route table/adapters/stream/health；在独立端口用假平台测试；旧网关路径保持可用直到新网关验收。
4. **M3 Electron 壳与 IPC**：utilityProcess 托管网关、GatewaySupervisor、IPC、preload、ClaudeDesktopService、应用/退出/登录项逻辑；服务层测试。
5. **M4 React 四屏**：从 design tokens 开始搭组件与页面，先平台/接入，再模型/概览；Vitest/组件测试和 Playwright E2E；设计校验。
6. **M5 迁移与切换**：一次性导入旧 provider/key/slot；停用旧 launchd 服务与 `Claude Switcher.app` 的写入路径；在真实 Claude Desktop 冒烟；改 README 与双击启动入口；打包 dmg。
7. **M6 收尾**：OpenRouter/Codex OAuth 是否保留为内置特殊 Provider 的取舍（见待确认项）；日志轮转、恢复官方、升级迁移、跨平台打包。

### 9.1 旧配置一次性导入规则

现状可能有四类互不一致的来源：活跃 Claude-3P 配置（`configLibrary/_meta.json` 指向的 `appliedId`）、网关的 `channels.json`、旧凭据文件（`commandcode.json`、`deepseek.json`、`openrouter.json` 以及 Codex OAuth 的 `~/.codex/auth.json` 等）、旧 Electron `app-settings.json`。导入必须**先整目录备份、只读预演、用户确认，再写新 state**，源文件不改。

**权威优先级**

1. **活跃的 Claude-3P 配置 + `channels.json` 的组合**是最高优先级，因为这正是 Claude Desktop 当前实际可见且在用的：
   - Claude 的 `inferenceModels` 的 `name/labelOverride/anthropicFamilyTier` 决定候选的位置、显示名和槽位顺序；
   - `channels.json` 的 `routeName → {label, model}` 决定该位置实际指向的上游模型；
   - 只有两边都匹配的 routeName 才生成一个已应用 slot。`channels.json` 有但 Claude 配置没有的 route 不进 slots，可作为模型库候选；Claude 有但没有 channel 的位置不生成空壳猜测（标记 `unresolved` 并列给用户确认）。
   - 同一 routeName 的展示标签冲突、无对应凭据、或 model 不属于任何已识别 provider（例如未知自定义网关）都列入冲突清单，不猜；用户确认后才迁移。
2. 已知凭据的识别与 provider 生成：
   - `deepseek.json` → Provider「DeepSeek」（默认 `anthropic` + `bearer`，baseUrl `https://api.deepseek.com/anthropic`），其模型 id 集合沿用 `DEFAULT_DEEPSEEK_MODELS`（`deepseek-flash`、`deepseek-v4-pro`）并按需匹配；
   - `commandcode.json` → Provider「Command Code」（默认 `anthropic` + `bearer`，baseUrl `https://api.commandcode.ai/provider`；模板 discovery 提供逐模型协议/能力）；
   - `openrouter.json` 的 API Key 可在用户确认后生成 OpenRouter Provider（`openai` + `bearer`）；其 PKCE token 属于特殊 OAuth 类型，v1 不自动当作通用 API Key 导入，列“需手动重接”；
   - Codex OAuth token 同理，不在 v1 通用 Provider 内，列“需手动重接/后续特殊适配器”；不删旧 token。
   - 没有对应凭据的 channel 指向的模型 → slot 标 unresolved，不盲目发布。
3. **没有活跃切换器组合时才看 `app-settings.json`**：它只是旧 Electron 固定来源设置，作为候选提案（source + upstreamModel + 对应凭据是否存在），不覆盖以上由 switcher 管理的状态；用户确认才生成 provider/slot。若同时有 switcher 组合和 app-settings 冲突，报告两者差异，默认采用第 1 条。
4. 只有 Claude 配置写了**一长串 `inferenceModels`（如 `configure-commandcode.mjs` 产物）而没有 `channels.json`**：可以把对应 Command Code 凭据/模型导入模型库，但**不自动挑三个位置**（那个数组不是三槽位映射），在导入预演里提示用户到「模型」页分配。
5. `switcher.py` 的 `PRESETS` 是代码常量，不是用户当前状态，**不导入为已应用 slots**；可保留为将来“推荐配置”的素材，v1 不做。
6. 导入完成后生成新 `state.json`，再停用旧 launchd 服务与 Tkinter 切换器写入路径；旧配置/旧文件保持原样作回退备份。若用户拒绝迁移，旧流程继续可用，不强行切换。

实际当前机器（截至设计日）的状态是：活跃 Claude 配置两个位置 + `channels.json` 两条（`claude-opus-5 → deepseek-v4-pro`、`claude-sonnet-5-5 → deepseek-flash`），`commandcode.json` 与 `deepseek.json` 均存在。导入预演应能复现这两个位置；这里不把该快照写死为迁移代码假设，实现时重新读取。

---

## 10. 需要你确认的决定

我已经按上面的选择把设计写完。下面三项会直接改变使用方式或范围，请确认：

1. **网关生命周期**：由菜单栏模型坞托管，退出模型坞就停网关；**不再用 launchd**。换取单一状态源、不再配置两套。是否可以？
2. **首版范围**：先把「任意 OpenAI / Anthropic 兼容平台的 API Key 接入 → 自动读模型 → 分配三个位置」做完整。OpenRouter/Codex OAuth 这类 OAuth 登录作为后续/可选保留，不阻塞第一版。是否可以？
3. **技术栈**：Electron 45 + React/TypeScript + 内置 Node 网关，不换 Tauri；单人小工具不拆 monorepo、不上数据库/云后端。是否可以？

以上三项之外、会让人写错实现的设计缺口已在正文补齐：`state.slots` 仅存已应用状态、草稿不持久化；平台保存热更新已应用路由但不写 Claude；混合协议目录用逐模型 `protocol` 覆写；能力未知不猜测；Apply 的失败/部分失败/漂移恢复按 5.7 表执行；无 Key 平台合法、空输入与显式清 Key 分开；旧数据导入按 9.1 优先级。若你对这些定法有异议也请一并指出。

确认后再生成实施计划并开发；在此之前不改生产代码、不装依赖、不触碰 8787 上的现有服务。

## 11. 现有代码改造对应关系

| 现有文件 | 新归属 | 备注 |
| --- | --- | --- |
| `app/main.mjs`、`app/preload.cjs`、`app/renderer.js`、`app/settings.html` | `src/main/*`、`src/preload/index.ts`、`src/renderer/*` | 旧英文设置窗退役；逻辑抽服务化 |
| `src/commandcode-gateway.mjs` 的转换/SSE/usage | `src/gateway/translate/*`、`src/gateway/usage.ts` | 仅抽纯逻辑，去掉 Command Code/DeepSeek 硬编码 |
| `src/openrouter-gateway.mjs`、`src/codex-oauth-gateway.mjs` | 后续特殊 Provider 适配器或暂保留旧入口 | 先明确范围，不混入通用协议层 |
| `switcher/switcher.py`（PRESETS） | 一次性迁移为 `providers + slots` 配置 | 不保留为新界面的状态源 |
| `scripts/configure-commandcode.mjs`、`scripts/restore-claude.mjs` | `ClaudeDesktopService` 内部实现 | 当前配置写入字段/恢复步骤作为兼容规范 |
| `~/Library/LaunchAgents/dev.claudedesktop.commandcode-gateway.plist` | 迁移时卸载 | 新网关由 App 托管 |
| `design/model-hub/*` | 渲染层视觉基线 | tokens + 组件结构移植，不丢设计语言 |
