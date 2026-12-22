import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, readdir, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path, { join } from "node:path";
import { promisify } from "node:util";
import {
  SLOT_IDS,
  type AppState,
  type Result,
  type SlotId,
  type Slots,
} from "../../shared/contracts.js";
import { validateNextSlots } from "./slot-service.js";
import { atomicWriteFile, backupFile } from "./fs-utils.js";

const execFileAsync = promisify(execFile);

export interface ClaudeInspect {
  mode: "gateway" | "official" | "unknown";
  drifted: boolean;
  appliedAt?: string;
}

export interface ClaudeApplyHandle {
  backupId: string;
  newConfigId: string;
}

export interface ClaudeRestartResult {
  state: "restarted" | "restart_pending" | "not_running";
  error?: string;
}

export interface ClaudeServiceOptions {
  claudeDir?: string;
  backupDir: string;
  now?: () => Date;
  newId?: () => string;
  isClaudeRunning?: () => Promise<boolean>;
  quitClaude?: () => Promise<void>;
  launchClaude?: () => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
}

interface Manifest {
  existing: string[];
  createdAt: string;
}

function defaultClaude3pDir(): string {
  return path.join(homedir(), "Library", "Application Support", "Claude-3p");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readJsonIfExists(file: string): Promise<any | undefined> {
  try {
    const text = await readFile(file, "utf8");
    return JSON.parse(text);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return undefined;
    throw error;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

interface InferenceModelEntry {
  name: string;
  labelOverride: string;
  anthropicFamilyTier: SlotId;
  isFamilyDefault: true;
}

export function buildInferenceModels(state: AppState, slots: Slots): InferenceModelEntry[] {
  const entries: InferenceModelEntry[] = [];
  for (const slotId of SLOT_IDS) {
    const ref = slots[slotId]?.modelRef;
    if (!ref) continue;
    const provider = state.providers.find((item) => item.id === ref.providerId);
    const model = provider?.models.find((item) => item.id === ref.modelId);
    if (!provider || !model) throw new Error("slot references a model that is not in the library");
    entries.push({
      name: slots[slotId]!.routeName,
      labelOverride: model.displayName?.trim() || model.id,
      anthropicFamilyTier: slotId,
      isFamilyDefault: true,
    });
  }
  return entries;
}

function sameModels(actual: unknown, desired: InferenceModelEntry[]): boolean {
  if (!Array.isArray(actual) || actual.length !== desired.length) return false;
  return desired.every((entry, index) => {
    const got = actual[index] as Record<string, unknown> | undefined;
    return (
      isObject(got) &&
      got.name === entry.name &&
      got.labelOverride === entry.labelOverride &&
      got.anthropicFamilyTier === entry.anthropicFamilyTier &&
      got.isFamilyDefault === entry.isFamilyDefault
    );
  });
}

export class ClaudeDesktopService {
  readonly claudeDir: string;
  readonly backupDir: string;
  readonly desktopConfigPath: string;
  readonly configLibrary: string;
  readonly metaPath: string;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly isRunningImpl: () => Promise<boolean>;
  private readonly quitImpl: () => Promise<void>;
  private readonly launchImpl: () => Promise<void>;
  private readonly sleepImpl: (ms: number) => Promise<void>;

  constructor(options: ClaudeServiceOptions) {
    this.claudeDir = options.claudeDir ?? process.env.CLAUDE_3P_DIR ?? defaultClaude3pDir();
    this.backupDir = options.backupDir;
    this.desktopConfigPath = join(this.claudeDir, "claude_desktop_config.json");
    this.configLibrary = join(this.claudeDir, "configLibrary");
    this.metaPath = join(this.configLibrary, "_meta.json");
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? (() => randomUUID());
    this.isRunningImpl = options.isClaudeRunning ?? (async () => {
      try {
        await execFileAsync("pgrep", ["-f", "/Applications/Claude.app/Contents/MacOS/Claude$"]);
        return true;
      } catch {
        return false;
      }
    });
    this.quitImpl = options.quitClaude ?? (async () => {
      await execFileAsync("osascript", ["-e", 'tell application "Claude" to quit']);
    });
    this.launchImpl = options.launchClaude ?? (async () => {
      await execFileAsync("open", ["-a", "Claude"]);
    });
    this.sleepImpl = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  private async readApplied(): Promise<{ config: any; configPath: string } | undefined> {
    const meta = await readJsonIfExists(this.metaPath);
    if (!isObject(meta) || typeof meta.appliedId !== "string" || !meta.appliedId) return undefined;
    const configPath = join(this.configLibrary, `${meta.appliedId}.json`);
    const config = await readJsonIfExists(configPath);
    if (!isObject(config)) return undefined;
    return { config, configPath };
  }

  async inspect(state: AppState): Promise<ClaudeInspect> {
    try {
      const desktop = await readJsonIfExists(this.desktopConfigPath);
      const deploymentMode = isObject(desktop) ? desktop.deploymentMode : undefined;
      if (deploymentMode === "1p") return { mode: "official", drifted: false };
      if (deploymentMode !== "3p") return { mode: "unknown", drifted: false };
      const applied = await this.readApplied();
      if (!applied || applied.config.inferenceProvider !== "gateway") {
        return { mode: "unknown", drifted: false };
      }
      const appliedAt = await stat(applied.configPath)
        .then((info) => info.mtime.toISOString())
        .catch(() => undefined);
      let desired: InferenceModelEntry[];
      try {
        desired = buildInferenceModels(state, state.slots);
      } catch {
        return { mode: "gateway", drifted: true, ...(appliedAt ? { appliedAt } : {}) };
      }
      const expectedGateway = `http://${state.settings.host}:${state.settings.port}`;
      const drifted =
        !sameModels(applied.config.inferenceModels, desired) ||
        applied.config.inferenceGatewayBaseUrl !== expectedGateway;
      return { mode: "gateway", drifted, ...(appliedAt ? { appliedAt } : {}) };
    } catch {
      return { mode: "unknown", drifted: false };
    }
  }

  private async backupCurrent(files: Array<{ relative: string; absolute: string }>): Promise<{ backupId: string; files: Array<{ relative: string; absolute: string; existed: boolean }> }> {
    const backupId = `${this.now().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
    const dir = join(this.backupDir, backupId);
    // mkdir happens via atomicWriteFile for the first file; explicitly verify by writing manifest.
    const entries: Array<{ relative: string; absolute: string; existed: boolean }> = [];
    const existing: string[] = [];
    for (const item of files) {
      try {
        await stat(item.absolute);
        await atomicWriteFile(join(dir, item.relative), await readFile(item.absolute), { mode: 0o600 });
        existing.push(item.relative);
        entries.push({ ...item, existed: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
          entries.push({ ...item, existed: false });
        } else {
          throw error;
        }
      }
    }
    const manifest: Manifest = { existing, createdAt: this.now().toISOString() };
    await atomicWriteFile(join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    return { backupId, files: entries };
  }

  async applyConfig(state: AppState, slots: Slots): Promise<Result<ClaudeApplyHandle>> {
    const valid = validateNextSlots(state, slots);
    if (!valid.ok) return valid;
    try {
      const desktop = (await readJsonIfExists(this.desktopConfigPath)) ?? {};
      const meta = (await readJsonIfExists(this.metaPath)) ?? {};
      const applied = await this.readApplied().catch(() => undefined);
      const appliedId = isObject(meta) && typeof meta.appliedId === "string" ? meta.appliedId : undefined;
      const candidates = [
        { relative: "claude_desktop_config.json", absolute: this.desktopConfigPath },
        { relative: "configLibrary/_meta.json", absolute: this.metaPath },
        ...(appliedId
          ? [{ relative: `configLibrary/${appliedId}.json`, absolute: join(this.configLibrary, `${appliedId}.json`) }]
          : []),
      ];
      const backup = await this.backupCurrent(candidates);
      const newConfigId = this.newId();
      const handle: ClaudeApplyHandle = { backupId: backup.backupId, newConfigId };
      try {
        if (!isObject(desktop) || !isObject(meta)) throw new Error("invalid Claude configuration");
        const newConfig = {
          ...(applied && isObject(applied.config) ? applied.config : {}),
          inferenceProvider: "gateway",
          inferenceGatewayBaseUrl: `http://${state.settings.host}:${state.settings.port}`,
          inferenceGatewayAuthScheme: "bearer",
          inferenceGatewayApiKey:
            typeof (applied?.config?.inferenceGatewayApiKey) === "string" &&
            (applied?.config?.inferenceGatewayApiKey as string).trim()
              ? applied!.config.inferenceGatewayApiKey
              : "local-model-hub-gateway",
          inferenceModels: buildInferenceModels(state, valid.value),
          modelDiscoveryEnabled: false,
          disableDeploymentModeChooser: true,
        };
        await atomicWriteFile(join(this.configLibrary, `${newConfigId}.json`), `${JSON.stringify(newConfig, null, 2)}\n`, {
          mode: 0o600,
        });
        await atomicWriteFile(
          this.desktopConfigPath,
          `${JSON.stringify({ ...desktop, deploymentMode: "3p" }, null, 2)}\n`,
          { mode: 0o600 },
        );
        const existingEntries = Array.isArray(meta.entries) ? meta.entries : [];
        const entries = [...existingEntries, { id: newConfigId, name: "模型坞" }];
        await atomicWriteFile(
          this.metaPath,
          `${JSON.stringify({ ...meta, appliedId: newConfigId, entries }, null, 2)}\n`,
          { mode: 0o600 },
        );
      } catch {
        await this.rollbackConfig(handle).catch(() => undefined);
        throw new Error("failed writing Claude configuration");
      }
      return { ok: true, value: handle };
    } catch {
      return {
        ok: false,
        error: { code: "claude_config_failed", message: "写入 Claude Desktop 配置失败，已保留旧配置。" },
      };
    }
  }

  async rollbackConfig(handle: ClaudeApplyHandle): Promise<Result<void>> {
    try {
      const dir = join(this.backupDir, handle.backupId);
      const manifest = (await readJsonIfExists(join(dir, "manifest.json"))) as Manifest | undefined;
      if (!manifest || !Array.isArray(manifest.existing)) throw new Error("backup manifest missing");
      const newConfigRel = `configLibrary/${handle.newConfigId}.json`;
      if (!manifest.existing.includes(newConfigRel)) {
        await rm(join(this.claudeDir, newConfigRel), { force: true });
      }
      for (const relative of ["claude_desktop_config.json", "configLibrary/_meta.json"]) {
        if (!manifest.existing.includes(relative)) {
          await rm(join(this.claudeDir, relative), { force: true });
        }
      }
      for (const relative of manifest.existing) {
        const content = await readFile(join(dir, relative));
        await atomicWriteFile(join(this.claudeDir, relative), content, { mode: 0o600 });
      }
      return { ok: true, value: undefined };
    } catch {
      return { ok: false, error: { code: "claude_config_failed", message: "恢复 Claude Desktop 旧配置失败。" } };
    }
  }

  async restoreOfficial(): Promise<Result<void>> {
    try {
      const desktop = await readJsonIfExists(this.desktopConfigPath);
      const applied = await this.readApplied().catch(() => undefined);
      const appliedId = applied?.configPath ? path.basename(applied.configPath, ".json") : undefined;
      await this.backupCurrent([
        { relative: "claude_desktop_config.json", absolute: this.desktopConfigPath },
        { relative: "configLibrary/_meta.json", absolute: this.metaPath },
        ...(appliedId
          ? [{ relative: `configLibrary/${appliedId}.json`, absolute: join(this.configLibrary, `${appliedId}.json`) }]
          : []),
      ]);
      const next = { ...(isObject(desktop) ? desktop : {}), deploymentMode: "1p" };
      await atomicWriteFile(this.desktopConfigPath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
      return { ok: true, value: undefined };
    } catch {
      return { ok: false, error: { code: "claude_config_failed", message: "恢复 Claude Desktop 官方模式失败。" } };
    }
  }

  async isRunning(): Promise<boolean> {
    return this.isRunningImpl().catch(() => false);
  }

  async open(): Promise<Result<void>> {
    try {
      await this.launchImpl();
      return { ok: true, value: undefined };
    } catch {
      return { ok: false, error: { code: "unknown", message: "无法打开 Claude Desktop，请确认已安装。" } };
    }
  }

  async restart(): Promise<ClaudeRestartResult> {
    try {
      if (!(await this.isRunning())) return { state: "not_running" };
      await this.quitImpl();
      const deadline = Date.now() + 20_000;
      while (await this.isRunning()) {
        if (Date.now() > deadline) {
          return { state: "restart_pending", error: "Claude Desktop 没有在 20 秒内退出。" };
        }
        await this.sleepImpl(250);
      }
      await this.sleepImpl(500);
      await this.launchImpl();
      return { state: "restarted" };
    } catch (error) {
      return { state: "restart_pending", error: `Claude Desktop 没有自动重新打开：${errorMessage(error)}` };
    }
  }
}
