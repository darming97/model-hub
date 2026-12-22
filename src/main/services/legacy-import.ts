import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  SLOT_IDS,
  SLOT_ROUTE_NAMES,
  buildDefaultSlots,
  type Provider,
  type ProviderProtocol,
  type SlotId,
  type Slots,
  type StoredModel,
} from "../../shared/contracts.js";

export interface LegacyImportPaths {
  claude3pDir: string;
  gatewayDir: string;
  electronSettingsFile?: string;
  openrouterAuthFile?: string;
  codexAuthFile?: string;
  now?: () => Date;
}

export interface ImportUnresolved {
  reason: "missing_channel" | "missing_credential" | "unknown_slot" | "unsupported_source";
  routeName?: string;
  modelId?: string;
  detail?: string;
}

export interface ImportCandidate {
  routeName?: string;
  providerId?: string;
  modelId: string;
  label?: string;
  reason?: string;
}

export interface LegacyImportPlan {
  providers: Provider[];
  slots: Slots;
  secrets: Record<string, string>;
  candidates: ImportCandidate[];
  unresolved: ImportUnresolved[];
  conflicts: string[];
  notices: string[];
}

const DEFAULT_DEEPSEEK_MODELS = new Set(["deepseek-v4-pro", "deepseek-flash"]);
const SLOT_BY_TIER = new Set<string>(SLOT_IDS);
const SLOT_ROUTE_NAMES_SET = new Map<string, SlotId>(
  SLOT_IDS.map((slot) => [SLOT_ROUTE_NAMES[slot], slot]),
);

async function readJson(file: string): Promise<unknown | undefined> {
  try {
    const text = await readFile(file, "utf8");
    return JSON.parse(text);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return undefined;
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function keyFrom(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  return str(value.key) || str(value.apiKey) || undefined;
}


export function defaultLegacyImportPaths(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
): LegacyImportPaths {
  const configDir = (name: string): string => {
    if (platform === "darwin") return path.join(home, "Library", "Application Support", name);
    if (platform === "win32") {
      const base = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
      return path.join(base, name);
    }
    return path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), name);
  };
  const codexHome = env.CODEX_HOME || path.join(home, ".codex");
  return {
    claude3pDir: env.CLAUDE_3P_DIR
      ? path.resolve(env.CLAUDE_3P_DIR)
      : configDir("Claude-3p"),
    gatewayDir: configDir("claude-commandcode-gateway"),
    electronSettingsFile: path.join(configDir("claude-openrouter-gateway"), "app-settings.json"),
    openrouterAuthFile: path.join(configDir("claude-openrouter-gateway"), "openrouter.json"),
    codexAuthFile: env.CODEX_AUTH_FILE ? path.resolve(env.CODEX_AUTH_FILE) : path.join(codexHome, "auth.json"),
  };
}

export async function planLegacyImport(paths: LegacyImportPaths): Promise<LegacyImportPlan> {
  const now = (paths.now ?? (() => new Date()))().toISOString();
  const plan: LegacyImportPlan = {
    providers: [],
    slots: buildDefaultSlots(),
    secrets: {},
    candidates: [],
    unresolved: [],
    conflicts: [],
    notices: [],
  };

  const providersById = new Map<string, Provider>();
  const addProvider = (
    id: string,
    name: string,
    protocol: ProviderProtocol,
    baseUrl: string,
    auth: Provider["auth"],
    key: string,
    extra: Partial<Provider> = {},
  ) => {
    const provider: Provider = {
      id,
      name,
      protocol,
      baseUrl,
      auth,
      models: [],
      createdAt: now,
      updatedAt: now,
      ...extra,
    };
    providersById.set(id, provider);
    plan.providers.push(provider);
    plan.secrets[id] = key;
  };
  const addModel = (provider: Provider, id: string, label?: string): void => {
    const modelId = id.trim();
    if (!modelId || provider.models.some((model) => model.id === modelId)) return;
    const displayName = label?.trim() && label.trim() !== modelId ? label.trim() : undefined;
    const model: StoredModel = {
      id: modelId,
      origin: "manual",
      ...(displayName ? { displayName } : {}),
    };
    provider.models.push(model);
  };

  const metaPath = path.join(paths.claude3pDir, "configLibrary", "_meta.json");
  const meta = await readJson(metaPath);
  const appliedId = isRecord(meta) ? str(meta.appliedId) : "";
  const appliedConfig = appliedId
    ? await readJson(path.join(paths.claude3pDir, "configLibrary", `${appliedId}.json`))
    : undefined;
  const channelsRaw = await readJson(path.join(paths.gatewayDir, "channels.json"));
  const channels = isRecord(channelsRaw) ? channelsRaw : undefined;
  const settings = paths.electronSettingsFile ? await readJson(paths.electronSettingsFile) : undefined;
  const appSettings = isRecord(settings) ? settings : undefined;

  const deepseekAuth = await readJson(path.join(paths.gatewayDir, "deepseek.json"));
  const commandcodeAuth = await readJson(path.join(paths.gatewayDir, "commandcode.json"));
  const openrouterCandidates = [
    paths.openrouterAuthFile,
    path.join(paths.gatewayDir, "openrouter.json"),
    paths.electronSettingsFile ? path.join(path.dirname(paths.electronSettingsFile), "openrouter.json") : undefined,
  ].filter((value): value is string => Boolean(value));
  let openrouterAuth: unknown;
  for (const candidate of openrouterCandidates) {
    openrouterAuth = await readJson(candidate);
    if (openrouterAuth !== undefined) break;
  }
  const codexAuth = paths.codexAuthFile ? await readJson(paths.codexAuthFile) : undefined;
  const codexToken =
    isRecord(codexAuth) &&
    (str(codexAuth.access_token) || (isRecord(codexAuth.tokens) && str(codexAuth.tokens.access_token)));

  const deepseekKey = keyFrom(deepseekAuth);
  const commandcodeKey = keyFrom(commandcodeAuth);
  const openrouterKey = keyFrom(openrouterAuth);

  const commandcodeBaseUrl =
    (appSettings && str(appSettings.commandcodeBaseUrl)) || "https://api.commandcode.ai/provider";
  let deepseekProvider: Provider | undefined;
  let commandcodeProvider: Provider | undefined;
  let openrouterProvider: Provider | undefined;

  if (deepseekKey) {
    addProvider("legacy-deepseek", "DeepSeek", "anthropic", "https://api.deepseek.com/anthropic", { kind: "apiKey", style: "bearer" }, deepseekKey);
    deepseekProvider = providersById.get("legacy-deepseek");
  }
  if (commandcodeKey) {
    addProvider("legacy-commandcode", "Command Code", "anthropic", commandcodeBaseUrl, { kind: "apiKey", style: "bearer" }, commandcodeKey, { discoveryParser: "commandcode" });
    commandcodeProvider = providersById.get("legacy-commandcode");
  }
  if (openrouterKey) {
    addProvider("legacy-openrouter", "OpenRouter", "openai", "https://openrouter.ai/api/v1", { kind: "apiKey", style: "bearer" }, openrouterKey);
    openrouterProvider = providersById.get("legacy-openrouter");
  }

  const resolveProvider = (modelId: string): { provider?: Provider; reason?: "missing_credential" } => {
    if (DEFAULT_DEEPSEEK_MODELS.has(modelId)) {
      if (!deepseekProvider) return { reason: "missing_credential" };
      return { provider: deepseekProvider };
    }
    if (!commandcodeProvider) return { reason: "missing_credential" };
    return { provider: commandcodeProvider };
  };

  const activeModels = isRecord(appliedConfig) && Array.isArray(appliedConfig.inferenceModels)
    ? appliedConfig.inferenceModels.filter(isRecord)
    : [];
  const channelEntries = channels
    ? Object.entries(channels).filter(([, value]) => isRecord(value) && str(value.model))
    : [];
  const hasActiveGateway = isRecord(appliedConfig) && appliedConfig.inferenceProvider === "gateway";
  const activeByRoute = new Map<string, Record<string, unknown>>();
  for (const entry of activeModels) {
    const name = str(entry.name);
    if (name) activeByRoute.set(name, entry);
  }

  const hasActiveCombination = Boolean(hasActiveGateway && channelEntries.length > 0 && activeModels.length > 0);

  const importChannelModel = (routeName: string, raw: Record<string, unknown>): Provider | undefined => {
    const modelId = str(raw.model);
    const label = str(raw.label);
    const resolved = resolveProvider(modelId);
    if (!resolved.provider) {
      plan.unresolved.push({ routeName, modelId, reason: resolved.reason ?? "missing_credential" });
      return undefined;
    }
    addModel(resolved.provider, modelId, label);
    return resolved.provider;
  };

  if (hasActiveCombination) {
    const activeRoutes = new Set(activeByRoute.keys());
    const channelRoutes = new Set<string>();
    for (const [routeName, raw] of channelEntries) {
      channelRoutes.add(routeName);
      if (!activeRoutes.has(routeName)) {
        const modelId = str((raw as Record<string, unknown>).model);
        const resolved = resolveProvider(modelId);
        if (resolved.provider) addModel(resolved.provider, modelId, str((raw as Record<string, unknown>).label));
        plan.candidates.push({
          routeName,
          modelId,
          label: str((raw as Record<string, unknown>).label) || undefined,
          ...(resolved.provider ? { providerId: resolved.provider.id } : {}),
        });
        continue;
      }
      const active = activeByRoute.get(routeName)!;
      const activeLabel = str(active.labelOverride);
      const channelLabel = str((raw as Record<string, unknown>).label);
      if (activeLabel && channelLabel && activeLabel !== channelLabel) {
        plan.conflicts.push(
          `${routeName} 的显示名不一致：Claude 配置是「${activeLabel}」，channels.json 是「${channelLabel}」；应优先以 channels.json 的真实模型为准。`,
        );
      }
      const provider = importChannelModel(routeName, raw as Record<string, unknown>);
      if (!provider) continue;
      let slot: SlotId | undefined;
      const tier = str(active.anthropicFamilyTier);
      if (SLOT_BY_TIER.has(tier)) slot = tier as SlotId;
      else if (SLOT_ROUTE_NAMES_SET.has(routeName)) slot = SLOT_ROUTE_NAMES_SET.get(routeName);
      if (!slot) {
        plan.unresolved.push({ routeName, modelId: str((raw as Record<string, unknown>).model), reason: "unknown_slot" });
        continue;
      }
      if (plan.slots[slot].modelRef) {
        plan.conflicts.push(`多个启用项指向同一个 ${slot} 档位，只保留第一个。`);
        continue;
      }
      plan.slots[slot] = {
        routeName: SLOT_ROUTE_NAMES[slot],
        modelRef: { providerId: provider.id, modelId: str((raw as Record<string, unknown>).model) },
      };
      if (routeName !== SLOT_ROUTE_NAMES[slot]) {
        plan.notices.push(`${routeName} 会映射到稳定的内部路由名 ${SLOT_ROUTE_NAMES[slot]}。`);
      }
    }
    for (const routeName of activeRoutes) {
      if (!channelRoutes.has(routeName)) {
        plan.unresolved.push({
          routeName,
          modelId: str(activeByRoute.get(routeName)?.labelOverride) || undefined,
          reason: "missing_channel",
        });
      }
    }
    if (appSettings) {
      plan.notices.push("检测到旧 Electron app-settings.json，但当前活跃的 Claude + channels 配置优先，未采用它。");
    }
  } else if (hasActiveGateway && activeModels.length > 0) {
    for (const entry of activeModels) {
      const modelId = str(entry.name);
      if (!modelId) continue;
      const resolved = resolveProvider(modelId);
      if (!resolved.provider) {
        plan.unresolved.push({ modelId, reason: resolved.reason ?? "missing_credential", detail: "来自 Claude inferenceModels 目录" });
        continue;
      }
      addModel(resolved.provider, modelId, str(entry.labelOverride));
    }
    plan.notices.push("检测到 Claude 中的模型目录配置，但没有可用的 channels.json；模型已导入模型库，未自动选择位置，请到「模型」页手动分配。");
  } else if (appSettings) {
    const source = str(appSettings.source);
    if (source === "commandcode") {
      const modelId = str(appSettings.commandcodeModel) || "claude-sonnet-5-5";
      if (commandcodeProvider) {
        addModel(commandcodeProvider, modelId);
        plan.candidates.push({ providerId: commandcodeProvider.id, modelId });
      } else {
        plan.unresolved.push({ modelId, reason: "missing_credential" });
      }
    } else if (source === "openrouter") {
      const modelId = str(appSettings.upstreamModel);
      if (modelId && openrouterProvider) {
        addModel(openrouterProvider, modelId);
        plan.candidates.push({ providerId: openrouterProvider.id, modelId });
      } else if (modelId) {
        plan.unresolved.push({ modelId, reason: "missing_credential" });
      }
    } else if (source === "codex") {
      plan.notices.push("旧 Electron 配置选择了 Codex OAuth；首版通用导入不处理 OAuth，请稍后手动重接。");
    }
    if (plan.candidates.length > 0) {
      plan.notices.push("只找到旧 Electron 的 app-settings.json；其中的模型仅作为候选，不会自动占用 Claude 位置。");
    }
  }

  if (codexToken) {
    plan.notices.push("检测到 Codex OAuth token；首版通用导入不处理 OAuth，请稍后手动重接，旧 token 不会被修改。");
  }
  if (
    plan.providers.length === 0 &&
    !appliedConfig &&
    channelEntries.length === 0 &&
    !appSettings &&
    !codexToken
  ) {
    plan.notices.push("没有找到可导入的旧配置或凭据。");
  }

  for (const provider of plan.providers) provider.updatedAt = now;
  return plan;
}
