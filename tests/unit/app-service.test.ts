import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AppService,
  type ClaudePort,
  type GatewayPort,
} from "../../src/main/services/app-service.js";
import { StateStore } from "../../src/main/services/state-store.js";
import { SecretStore, type SecretCrypto } from "../../src/main/services/secret-store.js";
import { ProviderService } from "../../src/main/services/provider-service.js";
import type { ClaudeApplyHandle, ClaudeInspect, ClaudeRestartResult } from "../../src/main/services/claude-service.js";
import {
  buildDefaultSlots,
  createDefaultState,
  type AppState,
  type GatewayRoute,
  type GatewayRuntimeStatus,
  type Result,
  type Slots,
  type UsageSummary,
} from "../../src/shared/contracts.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function fakeCrypto(): SecretCrypto {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`e:${plain}`),
    decryptString: (cipher) => cipher.toString("utf8").slice(2),
  };
}

function fixtureState(): AppState {
  const state = createDefaultState();
  state.providers.push({
    id: "p1",
    name: "DeepSeek",
    protocol: "anthropic",
    baseUrl: "https://api.deepseek.com/anthropic",
    auth: { kind: "apiKey", style: "bearer" },
    models: [
      { id: "m1", displayName: "Model One", origin: "discovered" },
      { id: "m2", displayName: "Model Two", origin: "discovered" },
    ],
    createdAt: "now",
    updatedAt: "now",
  });
  return state;
}

const assignedSlots: Slots = {
  opus: { routeName: "claude-opus-5", modelRef: { providerId: "p1", modelId: "m1" } },
  sonnet: { routeName: "claude-sonnet-5-5", modelRef: { providerId: "p1", modelId: "m2" } },
  haiku: { routeName: "claude-haiku-5-5", modelRef: null },
};

async function setup(options: { state?: AppState; failStateSave?: boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "model-hub-app-"));
  dirs.push(dir);
  const stateStore = new StateStore(dir);
  const secretStore = new SecretStore(dir, fakeCrypto());
  const state = options.state ?? fixtureState();
  await stateStore.save(state);
  await secretStore.set("p1", "sk-secret-1");
  const log: string[] = [];
  let gatewayState: GatewayRuntimeStatus = { state: "stopped", revision: 0, routeCount: 0 };
  let gatewayFailures = 0;
  const configured: Array<{ revision: number; routes: GatewayRoute[] }> = [];
  const usage: UsageSummary = {
    started_at: "2026-12-22T00:00:00.000Z",
    requests: 3,
    total: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
    last: null,
  };
  const gateway: GatewayPort = {
    async start() {
      log.push("gateway.start");
      gatewayState = { state: "running", revision: 0, routeCount: 0 };
    },
    async configure(routes, revision) {
      log.push("gateway.configure");
      if (gatewayFailures > 0) {
        gatewayFailures -= 1;
        throw new Error("gateway configure failed");
      }
      configured.push({ revision, routes });
      gatewayState = { state: "running", revision, routeCount: routes.length };
    },
    async stop() {
      gatewayState = { state: "stopped", revision: gatewayState.revision, routeCount: 0 };
    },
    status: () => ({ ...gatewayState }),
    usage: () => usage,
  };
  let claudeMode: ClaudeInspect = { mode: "unknown", drifted: false };
  let applyResult: Result<ClaudeApplyHandle> | null = null;
  let rollbackShouldFail = false;
  let restartResult: ClaudeRestartResult = { state: "restarted" };
  const claudeCalls: string[] = [];
  const claudeApplies: Slots[] = [];
  const handle: ClaudeApplyHandle = { backupId: "backup-1", newConfigId: "cfg-1" };
  const claude: ClaudePort = {
    async inspect() {
      return claudeMode;
    },
    async isRunning() {
      return true;
    },
    async applyConfig(_state, slots) {
      log.push("claude.applyConfig");
      claudeCalls.push("applyConfig");
      claudeApplies.push(slots);
      if (applyResult) return applyResult;
      claudeMode = { mode: "gateway", drifted: false };
      return { ok: true, value: handle };
    },
    async rollbackConfig() {
      log.push("claude.rollbackConfig");
      claudeCalls.push("rollbackConfig");
      if (rollbackShouldFail) return { ok: false, error: { code: "claude_config_failed", message: "rollback failed" } };
      claudeMode = { mode: "unknown", drifted: false };
      return { ok: true, value: undefined };
    },
    async restoreOfficial() {
      log.push("claude.restoreOfficial");
      claudeCalls.push("restoreOfficial");
      claudeMode = { mode: "official", drifted: false };
      return { ok: true, value: undefined };
    },
    async restart() {
      log.push("claude.restart");
      claudeCalls.push("restart");
      return restartResult;
    },
    async open() {
      log.push("claude.open");
      return { ok: true, value: undefined };
    },
  };
  const providerService = new ProviderService({
    secretStore,
    now: () => new Date("2026-12-22T00:00:00.000Z"),
    newId: () => "p-new",
    discover: async () => ({
      ok: true as const,
      models: [
        { id: "m1", displayName: "Model One" },
        { id: "m2", displayName: "Model Two" },
      ],
      warnings: [],
    }),
  });
  const service = new AppService({ stateStore, secretStore, providerService, gateway, claude });
  return {
    dir,
    stateStore,
    secretStore,
    service,
    gateway,
    claude,
    log,
    configured,
    claudeCalls,
    claudeApplies,
    handle,
    setApplyResult(result: Result<ClaudeApplyHandle> | null) {
      applyResult = result;
    },
    setRollbackFail(value: boolean) {
      rollbackShouldFail = value;
    },
    setRestartResult(result: ClaudeRestartResult) {
      restartResult = result;
    },
    failGateways(count: number) {
      gatewayFailures = count;
    },
    setMode(mode: ClaudeInspect["mode"], drifted: boolean) {
      claudeMode = { mode, drifted };
    },
  };
}

describe("AppService apply transaction", () => {

  it("surfaces corrupt state as a read-only storage error and never overwrites it", async () => {
    const ctx = await setup();
    await writeFile(join(ctx.dir, "state.json"), "{broken", "utf8");
    const init = await ctx.service.initialize();
    expect(init.ok).toBe(true);
    if (init.ok) expect(init.value.runtime.storageError).toMatchObject({ code: "invalid_state" });
    expect((await ctx.service.getSnapshot()).runtime.storageError?.message).toMatch(/状态文件/);
    expect(await readFile(join(ctx.dir, "state.json"), "utf8")).toBe("{broken");
    const saved = await ctx.service.saveProvider(
      {
        name: "Ollama",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:11434/v1",
        auth: { kind: "none" },
        credential: { action: "clear" },
      },
      [{ id: "qwen3:8b", origin: "manual" }],
    );
    expect(saved).toMatchObject({ ok: false, error: { code: "invalid_state" } });
    const applied = await ctx.service.applySlots(assignedSlots);
    expect(applied).toMatchObject({ ok: false, error: { code: "invalid_state" } });
    expect(ctx.claudeCalls).toEqual([]);
    expect(await readFile(join(ctx.dir, "state.json"), "utf8")).toBe("{broken");
  });

  it("surfaces gateway configure failure during initialize as not ready", async () => {
    const ctx = await setup();
    ctx.failGateways(1);
    const init = await ctx.service.initialize();
    expect(init.ok).toBe(true);
    const snapshot = await ctx.service.getSnapshot();
    expect(snapshot.runtime.gateway).toMatchObject({ state: "failed", routeCount: 0 });
    expect(snapshot.runtime.gateway.error?.code).toBe("gateway_config_failed");
  });

  it("applies valid slots: gateway first, Claude config, persisted state, then restart", async () => {
    const ctx = await setup();
    const init = await ctx.service.initialize();
    expect(init.ok).toBe(true);
    ctx.log.length = 0;
    const result = await ctx.service.applySlots(assignedSlots);
    expect(result).toMatchObject({ ok: true, value: { status: "applied", slots: assignedSlots } });
    expect(ctx.log).toEqual(["gateway.configure", "claude.applyConfig", "claude.restart"]);
    expect(ctx.configured.at(-1)?.routes.map((route) => route.modelId)).toEqual(["m1", "m2"]);
    expect(ctx.configured.at(-1)?.routes[0]?.upstream.apiKey).toBe("sk-secret-1");
    const persisted = await ctx.stateStore.load();
    expect(persisted.ok && persisted.value.slots).toEqual(assignedSlots);
    const snapshot = await ctx.service.getSnapshot();
    expect(snapshot.runtime.gateway.state).toBe("running");
    expect(snapshot.runtime.claude.mode).toBe("gateway");
    expect(snapshot.runtime.usage?.requests).toBe(3);
    expect(JSON.stringify(snapshot)).not.toContain("sk-secret-1");
  });

  it("rejects invalid/empty slots before touching the gateway or Claude", async () => {
    const ctx = await setup();
    await ctx.service.initialize();
    ctx.log.length = 0;
    const empty = { ...assignedSlots, opus: { ...assignedSlots.opus, modelRef: null }, sonnet: { ...assignedSlots.sonnet, modelRef: null } };
    const bad = await ctx.service.applySlots(empty);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe("invalid_state");
    const missing = await ctx.service.applySlots({ ...assignedSlots, opus: { ...assignedSlots.opus, modelRef: { providerId: "p1", modelId: "missing" } } });
    expect(missing.ok).toBe(false);
    expect(ctx.log).toEqual([]);
    expect(ctx.claudeCalls).toEqual([]);
    const persisted = await ctx.stateStore.load();
    expect(persisted.ok && persisted.value.slots).toEqual(buildDefaultSlots());
  });

  it("fails cleanly if gateway configuration fails, without writing Claude or state", async () => {
    const ctx = await setup();
    await ctx.service.initialize();
    ctx.log.length = 0;
    ctx.failGateways(1);
    const result = await ctx.service.applySlots(assignedSlots);
    expect(result).toMatchObject({ ok: false, error: { code: "gateway_config_failed" } });
    expect(ctx.claudeCalls).toEqual([]);
    expect(ctx.log.filter((entry) => entry === "claude.applyConfig")).toEqual([]);
    const persisted = await ctx.stateStore.load();
    expect(persisted.ok && persisted.value.slots).toEqual(buildDefaultSlots());
  });

  it("rolls the gateway back and leaves state unchanged if Claude config apply fails", async () => {
    const ctx = await setup();
    await ctx.service.initialize();
    ctx.log.length = 0;
    ctx.setApplyResult({ ok: false, error: { code: "claude_config_failed", message: "disk error" } });
    const result = await ctx.service.applySlots(assignedSlots);
    expect(result).toMatchObject({ ok: false, error: { code: "claude_config_failed" } });
    expect(ctx.log).toEqual(["gateway.configure", "claude.applyConfig", "gateway.configure"]);
    expect(ctx.claudeCalls).not.toContain("restart");
    const persisted = await ctx.stateStore.load();
    expect(persisted.ok && persisted.value.slots).toEqual(buildDefaultSlots());
  });

  it("rolls back Claude config and gateway if persisting state fails", async () => {
    const ctx = await setup();
    class FailingStore extends StateStore {
      failNext = false;
      override async save(state: AppState): Promise<Result<void>> {
        if (this.failNext) {
          this.failNext = false;
          return { ok: false, error: { code: "state_write_failed", message: "disk full" } };
        }
        return super.save(state);
      }
    }
    const store = new FailingStore(ctx.dir);
    const service = new AppService({
      stateStore: store,
      secretStore: ctx.secretStore,
      providerService: new ProviderService({ secretStore: ctx.secretStore }),
      gateway: ctx.gateway,
      claude: ctx.claude,
    });
    await service.initialize();
    ctx.log.length = 0;
    store.failNext = true;
    const result = await service.applySlots(assignedSlots);
    expect(result).toMatchObject({ ok: false, error: { code: "state_write_failed" } });
    expect(ctx.log).toEqual(["gateway.configure", "claude.applyConfig", "claude.rollbackConfig", "gateway.configure"]);
    const persisted = await ctx.stateStore.load();
    expect(persisted.ok && persisted.value.slots).toEqual(buildDefaultSlots());
    expect((await service.getSnapshot()).state.slots).toEqual(buildDefaultSlots());
  });

  it.each([
    [{ state: "restart_pending" as const, error: "timeout" }, "applied_restart_pending"],
    [{ state: "not_running" as const }, "applied_claude_not_running"],
    [{ state: "restarted" as const }, "applied"],
  ])("commits config before reporting restart outcome %o → %s", async (restart, expectedStatus) => {
    const ctx = await setup();
    await ctx.service.initialize();
    ctx.setRestartResult(restart);
    const result = await ctx.service.applySlots(assignedSlots);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.status).toBe(expectedStatus);
    if (expectedStatus === "applied_restart_pending") {
      const warning = result.value.warnings?.[0];
      expect(`${warning?.message} ${warning?.details ?? ""}`).toContain("timeout");
    }
    const persisted = await ctx.stateStore.load();
    expect(persisted.ok && persisted.value.slots).toEqual(assignedSlots);
    expect(ctx.claudeCalls).not.toContain("rollbackConfig");
  });

  it("saves provider edits, hot-updates the applied gateway route, and emits a snapshot without writing Claude", async () => {
    const ctx = await setup({ state: { ...fixtureState(), slots: assignedSlots } });
    await ctx.service.initialize();
    ctx.log.length = 0;
    const provider = ctx.service.getSnapshot().then((s) => s.state.providers[0]!);
    const current = await provider;
    const save = await ctx.service.saveProvider(
      {
        providerId: "p1",
        name: "DeepSeek Edited",
        protocol: "anthropic",
        baseUrl: "https://api.deepseek.com/anthropic/",
        auth: { kind: "apiKey", style: "bearer" },
        credential: { action: "keep" },
      },
      current.models,
    );
    expect(save.ok).toBe(true);
    expect(ctx.log).toEqual(["gateway.configure"]);
    expect(ctx.claudeCalls).toEqual([]);
    expect(ctx.configured.at(-1)?.routes).toHaveLength(2);
    const persisted = await ctx.stateStore.load();
    expect(persisted.ok && persisted.value.providers[0]!.name).toBe("DeepSeek Edited");
    await expect(ctx.secretStore.get("p1")).resolves.toEqual({ ok: true, value: "sk-secret-1" });
  });

  it("reports restart-pending after restoring official mode when Claude cannot reopen", async () => {
    const ctx = await setup({ state: { ...fixtureState(), slots: assignedSlots } });
    await ctx.service.initialize();
    ctx.setMode("gateway", false);
    ctx.setRestartResult({ state: "restart_pending", error: "timeout" });
    const result = await ctx.service.restoreOfficial();
    expect(result).toMatchObject({ ok: true, value: { status: "restored_restart_pending" } });
    expect(ctx.claudeCalls).toContain("restoreOfficial");
    expect((await ctx.service.getSnapshot()).state.slots).toEqual(assignedSlots);
  });

  it("restores official mode through Claude and keeps saved slots/providers", async () => {
    const ctx = await setup({ state: { ...fixtureState(), slots: assignedSlots } });
    await ctx.service.initialize();
    ctx.setMode("gateway", false);
    const result = await ctx.service.restoreOfficial();
    expect(result).toMatchObject({ ok: true, value: { status: "restored" } });
    expect(ctx.claudeCalls).toEqual(expect.arrayContaining(["restoreOfficial", "restart"]));
    const snapshot = await ctx.service.getSnapshot();
    expect(snapshot.state.slots).toEqual(assignedSlots);
    expect(snapshot.state.providers).toHaveLength(1);
    expect(snapshot.runtime.claude.mode).toBe("official");
  });
});
