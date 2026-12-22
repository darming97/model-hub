import {
  createDefaultState,
  type AppError,
  type AppSnapshot,
  type AppState,
  type ApplyReport,
  type GatewayRoute,
  type GatewayRuntimeStatus,
  type ProviderDraft,
  type ProviderErrorCode,
  type ProviderTestResult,
  type RestoreOfficialReport,
  type Result,
  type Slots,
  type StoredModel,
  type UsageSummary,
} from "../../shared/contracts.js";
import type {
  ClaudeApplyHandle,
  ClaudeInspect,
  ClaudeRestartResult,
} from "./claude-service.js";
import { ProviderService } from "./provider-service.js";
import type { SecretStore } from "./secret-store.js";
import type { StateStore } from "./state-store.js";
import { deriveRoutes, validateNextSlots } from "./slot-service.js";

export interface GatewayPort {
  start(): Promise<void>;
  configure(routes: GatewayRoute[], revision: number): Promise<void>;
  stop(): Promise<void>;
  status(): GatewayRuntimeStatus;
  usage(): UsageSummary | undefined;
}

export interface ClaudePort {
  inspect(state: AppState): Promise<ClaudeInspect>;
  applyConfig(state: AppState, slots: Slots): Promise<Result<ClaudeApplyHandle>>;
  rollbackConfig(handle: ClaudeApplyHandle): Promise<Result<void>>;
  restoreOfficial(): Promise<Result<void>>;
  restart(): Promise<ClaudeRestartResult>;
  open(): Promise<Result<void>>;
  isRunning(): Promise<boolean>;
}

export interface AppServiceOptions {
  stateStore: StateStore;
  secretStore: SecretStore;
  providerService?: ProviderService;
  gateway: GatewayPort;
  claude: ClaudePort;
  now?: () => Date;
  portOverride?: number;
}

function fail<T>(code: AppError["code"], message: string, details?: string): Result<T> {
  return { ok: false, error: { code, message, ...(details ? { details } : {}) } };
}

function hasAnySlot(slots: Slots): boolean {
  return Object.values(slots).some((slot) => slot.modelRef !== null);
}

export class AppService {
  private readonly stateStore: StateStore;
  private readonly secretStore: SecretStore;
  private readonly providerService: ProviderService;
  private readonly gateway: GatewayPort;
  private readonly claude: ClaudePort;
  private readonly now: () => Date;
  private readonly portOverride?: number;
  private state: AppState = createDefaultState();
  private revision = 0;
  private storageError: AppError | undefined;
  private gatewayConfigError: AppError | undefined;
  private readonly listeners = new Set<(snapshot: AppSnapshot) => void>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: AppServiceOptions) {
    this.stateStore = options.stateStore;
    this.secretStore = options.secretStore;
    this.providerService = options.providerService ?? new ProviderService({ secretStore: options.secretStore });
    this.gateway = options.gateway;
    this.claude = options.claude;
    this.now = options.now ?? (() => new Date());
    this.portOverride = options.portOverride;
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async computeRoutes(state: AppState, slots: Slots): Promise<Result<GatewayRoute[]>> {
    if (!hasAnySlot(slots)) return { ok: true, value: [] };
    const keys = new Map<string, string | undefined>();
    for (const slot of Object.values(slots)) {
      const ref = slot.modelRef;
      if (!ref || keys.has(ref.providerId)) continue;
      const provider = state.providers.find((item) => item.id === ref.providerId);
      if (!provider || provider.auth.kind !== "apiKey") continue;
      const secret = await this.secretStore.get(ref.providerId);
      keys.set(ref.providerId, secret.ok ? secret.value : undefined);
    }
    return deriveRoutes(state, slots, (providerId) => keys.get(providerId));
  }

  private async tryConfigure(state: AppState, slots: Slots, revision: number): Promise<Result<void>> {
    const routes = await this.computeRoutes(state, slots);
    if (!routes.ok) {
      this.gatewayConfigError = routes.error;
      return routes;
    }
    try {
      await this.gateway.configure(routes.value, revision);
      this.revision = revision;
      this.gatewayConfigError = undefined;
      return { ok: true, value: undefined };
    } catch (error) {
      const failure = fail<void>(
        "gateway_config_failed",
        "本地网关没有接受新的路由配置，旧配置仍保留。",
        error instanceof Error ? error.message : String(error),
      );
      if (!failure.ok) this.gatewayConfigError = failure.error;
      return failure;
    }
  }

  private async buildSnapshot(): Promise<AppSnapshot> {
    let claudeStatus: ClaudeInspect;
    try {
      claudeStatus = await this.claude.inspect(this.state);
    } catch {
      claudeStatus = { mode: "unknown", drifted: false };
    }
    const baseGateway = this.gateway.status();
    const gateway = this.gatewayConfigError
      ? { ...baseGateway, state: "failed" as const, error: baseGateway.error ?? this.gatewayConfigError }
      : baseGateway;
    return {
      state: structuredClone(this.state),
      runtime: {
        gateway,
        claude: {
          ...claudeStatus,
          running: await this.claude.isRunning().catch(() => false),
        },
        ...(this.gateway.usage() ? { usage: structuredClone(this.gateway.usage()) } : {}),
        ...(this.storageError ? { storageError: { ...this.storageError } } : {}),
      },
    };
  }

  private async emit(): Promise<AppSnapshot> {
    const snapshot = await this.buildSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // A renderer going away must not break main-process state.
      }
    }
    return snapshot;
  }

  subscribe(listener: (snapshot: AppSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notifyRuntimeChanged(): void {
    void this.emit();
  }

  async initialize(): Promise<Result<AppSnapshot>> {
    const loaded = await this.stateStore.load();
    this.state = loaded.ok ? loaded.value : createDefaultState();
    this.storageError = loaded.ok ? undefined : loaded.error;
    if (this.portOverride) {
      this.state = { ...this.state, settings: { ...this.state.settings, port: this.portOverride } };
    }
    this.gatewayConfigError = undefined;
    try {
      await this.gateway.start();
      await this.tryConfigure(this.state, this.state.slots, this.revision + 1);
    } catch (error) {
      this.gatewayConfigError = {
        code: "gateway_config_failed",
        message: "本地网关启动失败。",
        details: error instanceof Error ? error.message : String(error),
      };
    }
    return { ok: true, value: await this.buildSnapshot() };
  }

  async getSnapshot(): Promise<AppSnapshot> {
    return this.buildSnapshot();
  }

  private blockedByStorage<T>(): Result<T> | undefined {
    if (!this.storageError) return undefined;
    return fail(
      "invalid_state",
      "本地状态文件读取失败，已备份原文件；当前不会覆盖它。请先修复或移走 state.json 后重启模型坞。",
    );
  }

  async testProvider(draft: ProviderDraft): Promise<ProviderTestResult> {
    return this.providerService.testProvider(this.state, draft);
  }

  async saveProvider(
    draft: ProviderDraft,
    selectedModels: StoredModel[],
  ): Promise<Result<{ providerId: string }>> {
    return this.withLock(async () => {
      const blocked = this.blockedByStorage<{ providerId: string }>();
      if (blocked) return blocked;
      const previous = this.state;
      const existing = draft.providerId
        ? previous.providers.find((provider) => provider.id === draft.providerId)
        : undefined;
      const oldSecret = existing ? await this.secretStore.get(existing.id) : undefined;
      const oldSecretValue = oldSecret?.ok ? oldSecret.value : undefined;
      const saved = await this.providerService.saveProvider(previous, draft, selectedModels);
      if (!saved.ok) return saved;
      const providerId = saved.value.providerId;
      const next = saved.value.state;
      const storedState = await this.stateStore.save(next);
      if (!storedState.ok) {
        await this.restoreSecret(providerId, oldSecretValue);
        return storedState;
      }
      const gatewayResult = await this.tryConfigure(next, next.slots, this.revision + 1);
      if (!gatewayResult.ok) {
        await this.stateStore.save(previous).catch(() => undefined);
        await this.restoreSecret(providerId, oldSecretValue);
        await this.tryConfigure(previous, previous.slots, this.revision + 1).catch(() => undefined);
        return gatewayResult;
      }
      this.state = next;
      await this.emit();
      return { ok: true, value: { providerId } };
    });
  }

  private async restoreSecret(providerId: string, oldValue: string | undefined): Promise<void> {
    if (oldValue === undefined) await this.secretStore.delete(providerId);
    else await this.secretStore.set(providerId, oldValue);
  }

  async refreshProvider(id: string): Promise<ProviderTestResult> {
    if (this.storageError) return { ok: false, code: "invalid_state", message: "本地状态文件读取失败，当前不会覆盖它。" };
    return this.withLock(async () => {
      const refreshed = await this.providerService.refreshProvider(this.state, id);
      if (!refreshed.ok) {
        return { ok: false, code: refreshed.error.code as ProviderErrorCode, message: refreshed.error.message };
      }
      const saved = await this.stateStore.save(refreshed.value.state);
      if (!saved.ok) return { ok: false, code: "invalid_state" as ProviderErrorCode, message: saved.error.message };
      this.state = refreshed.value.state;
      await this.emit();
      return refreshed.value.result;
    });
  }

  async removeProvider(id: string): Promise<Result<void>> {
    return this.withLock(async () => {
      const blocked = this.blockedByStorage<void>();
      if (blocked) return blocked;
      const removed = await this.providerService.removeProvider(this.state, id);
      if (!removed.ok) return removed;
      const saved = await this.stateStore.save(removed.value);
      if (!saved.ok) return saved;
      this.state = removed.value;
      await this.emit();
      return { ok: true, value: undefined };
    });
  }

  async removeModel(providerId: string, modelId: string): Promise<Result<void>> {
    return this.withLock(async () => {
      const blocked = this.blockedByStorage<void>();
      if (blocked) return blocked;
      const removed = await this.providerService.removeModel(this.state, providerId, modelId);
      if (!removed.ok) return removed;
      const saved = await this.stateStore.save(removed.value);
      if (!saved.ok) return saved;
      this.state = removed.value;
      await this.emit();
      return { ok: true, value: undefined };
    });
  }

  async applySlots(nextSlots: Slots): Promise<Result<ApplyReport>> {
    return this.withLock(async () => {
      const blocked = this.blockedByStorage<ApplyReport>();
      if (blocked) return blocked;
      const state = this.state;
      const validated = validateNextSlots(state, nextSlots);
      if (!validated.ok) return validated;
      const nextRoutes = await this.computeRoutes(state, validated.value);
      if (!nextRoutes.ok) return nextRoutes;

      const currentRoutes = await this.computeRoutes(state, state.slots);
      const previousRoutes = currentRoutes.ok ? currentRoutes.value : [];

      const appliedRevision = this.revision + 1;
      try {
        await this.gateway.configure(nextRoutes.value, appliedRevision);
        this.revision = appliedRevision;
        this.gatewayConfigError = undefined;
      } catch (error) {
        return fail(
          "gateway_config_failed",
          "本地网关没有接受新的路由配置，Claude Desktop 的配置没有改变。",
          error instanceof Error ? error.message : String(error),
        );
      }

      const applied = await this.claude.applyConfig(state, nextSlots);
      if (!applied.ok) {
        await this.tryConfigure(state, state.slots, this.revision + 1).catch(() => undefined);
        return applied;
      }

      const nextState: AppState = { ...state, slots: structuredClone(validated.value) };
      const saved = await this.stateStore.save(nextState);
      if (!saved.ok) {
        await this.claude.rollbackConfig(applied.value).catch(() => undefined);
        await this.tryConfigure(state, state.slots, this.revision + 1).catch(() => undefined);
        return saved;
      }
      this.state = nextState;
      const appliedAt = this.now().toISOString();

      const restart = await this.claude.restart();
      let status: ApplyReport["status"];
      const warnings: AppError[] = [];
      if (restart.state === "restarted") {
        status = "applied";
      } else if (restart.state === "not_running") {
        status = "applied_claude_not_running";
      } else {
        status = "applied_restart_pending";
        warnings.push({
          code: "restart_pending",
          message: "配置已应用，但 Claude Desktop 没有自动重新打开，请手动退出并重开它。",
          ...(restart.error ? { details: restart.error } : {}),
        });
      }
      const report: ApplyReport = {
        status,
        slots: structuredClone(nextState.slots),
        appliedAt,
        ...(warnings.length ? { warnings } : {}),
      };
      await this.emit();
      return { ok: true, value: report };
    });
  }

  async restoreOfficial(): Promise<Result<RestoreOfficialReport>> {
    return this.withLock(async () => {
      const result = await this.claude.restoreOfficial();
      if (!result.ok) return result;
      const restart = await this.claude.restart();
      const status: RestoreOfficialReport["status"] =
        restart.state === "restarted"
          ? "restored"
          : restart.state === "not_running"
            ? "restored_claude_not_running"
            : "restored_restart_pending";
      await this.emit();
      return { ok: true, value: { status } };
    });
  }

  async openClaude(): Promise<Result<void>> {
    const result = await this.claude.open();
    if (result.ok) await this.emit();
    return result;
  }

  async stop(): Promise<void> {
    await this.withLock(async () => {
      await this.gateway.stop().catch(() => undefined);
      await this.emit();
    });
  }
}
