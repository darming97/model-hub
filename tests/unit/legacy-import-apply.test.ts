import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyLegacyImport } from "../../src/main/services/legacy-import-apply.js";
import { defaultLegacyImportPaths, type LegacyImportPlan } from "../../src/main/services/legacy-import.js";
import { StateStore } from "../../src/main/services/state-store.js";
import { SecretStore, type SecretCrypto } from "../../src/main/services/secret-store.js";
import {
  buildDefaultSlots,
  createDefaultState,
  type AppState,
} from "../../src/shared/contracts.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function fakeCrypto(): SecretCrypto {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`enc:${plain}`),
    decryptString: (buf) => buf.toString("utf8").slice(4),
  };
}

function plan(): LegacyImportPlan {
  const provider = {
    id: "legacy-deepseek",
    name: "DeepSeek",
    protocol: "anthropic" as const,
    baseUrl: "https://api.deepseek.com/anthropic",
    auth: { kind: "apiKey" as const, style: "bearer" as const },
    models: [
      { id: "deepseek-v4-pro", displayName: "DeepSeek V4 Pro", origin: "manual" as const },
      { id: "deepseek-flash", displayName: "DeepSeek Flash", origin: "manual" as const },
    ],
    createdAt: "2026-12-22T00:00:00.000Z",
    updatedAt: "2026-12-22T00:00:00.000Z",
  };
  const slots = buildDefaultSlots();
  slots.opus = { routeName: "claude-opus-5", modelRef: { providerId: provider.id, modelId: "deepseek-v4-pro" } };
  slots.sonnet = { routeName: "claude-sonnet-5-5", modelRef: { providerId: provider.id, modelId: "deepseek-flash" } };
  return {
    providers: [provider],
    slots,
    secrets: { "legacy-deepseek": "sk-legacy-secret" },
    candidates: [],
    unresolved: [],
    conflicts: [],
    notices: [],
  };
}

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "model-hub-import-apply-"));
  dirs.push(dir);
  return { dir, stateStore: new StateStore(dir), secretStore: new SecretStore(dir, fakeCrypto()) };
}

describe("applyLegacyImport", () => {
  it("writes providers, slots and encrypted secrets into an empty state and enables login startup", async () => {
    const ctx = await setup();
    const result = await applyLegacyImport(plan(), {
      stateStore: ctx.stateStore,
      secretStore: ctx.secretStore,
      launchAtLogin: true,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({ importedProviders: 1, importedSecrets: 1 });
    const loaded = await ctx.stateStore.load();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.value.providers).toEqual(plan().providers);
    expect(loaded.value.slots).toEqual(plan().slots);
    expect(loaded.value.settings.launchAtLogin).toBe(true);
    expect(await ctx.secretStore.get("legacy-deepseek")).toEqual({ ok: true, value: "sk-legacy-secret" });
    const stateText = await readFile(ctx.stateStore.statePath, "utf8");
    expect(stateText).not.toContain("sk-legacy-secret");
    const secretText = await readFile(ctx.secretStore.secretPath, "utf8");
    expect(secretText).not.toContain("sk-legacy-secret");
  });

  it("refuses to overwrite an existing configured state and preserves its secrets", async () => {
    const ctx = await setup();
    const existing: AppState = createDefaultState();
    existing.providers.push({
      id: "existing",
      name: "Existing",
      protocol: "openai",
      baseUrl: "https://example.test/v1",
      auth: { kind: "none" },
      models: [],
      createdAt: "now",
      updatedAt: "now",
    });
    await ctx.stateStore.save(existing);
    await ctx.secretStore.set("legacy-deepseek", "old-secret");
    const result = await applyLegacyImport(plan(), { stateStore: ctx.stateStore, secretStore: ctx.secretStore });
    expect(result).toMatchObject({ ok: false, error: { code: "conflict" } });
    const loaded = await ctx.stateStore.load();
    expect(loaded.ok && loaded.value.providers.map((p) => p.id)).toEqual(["existing"]);
    expect(await ctx.secretStore.get("legacy-deepseek")).toEqual({ ok: true, value: "old-secret" });
  });

  it("refuses when the target state file is corrupt", async () => {
    const ctx = await setup();
    const { writeFile } = await import("node:fs/promises");
    await writeFile(ctx.stateStore.statePath, "{bad", "utf8");
    const result = await applyLegacyImport(plan(), { stateStore: ctx.stateStore, secretStore: ctx.secretStore });
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_state" } });
    expect(await readFile(ctx.stateStore.statePath, "utf8")).toBe("{bad");
    expect(await ctx.secretStore.get("legacy-deepseek")).toEqual({ ok: true, value: undefined });
  });

  it("rolls back written secrets if saving state fails", async () => {
    const ctx = await setup();
    class FailingSaveStore extends StateStore {
      override async save(_state: AppState) {
        return { ok: false as const, error: { code: "state_write_failed" as const, message: "disk full" } };
      }
    }
    const failing = new FailingSaveStore(ctx.dir);
    const result = await applyLegacyImport(plan(), { stateStore: failing, secretStore: ctx.secretStore });
    expect(result).toMatchObject({ ok: false, error: { code: "state_write_failed" } });
    expect(await ctx.secretStore.get("legacy-deepseek")).toEqual({ ok: true, value: undefined });
  });

  it("resolves the macOS legacy locations from the user home", () => {
    const paths = defaultLegacyImportPaths({}, "darwin", "/Users/tester");
    expect(paths).toMatchObject({
      claude3pDir: "/Users/tester/Library/Application Support/Claude-3p",
      gatewayDir: "/Users/tester/Library/Application Support/claude-commandcode-gateway",
      electronSettingsFile: "/Users/tester/Library/Application Support/claude-openrouter-gateway/app-settings.json",
      openrouterAuthFile: "/Users/tester/Library/Application Support/claude-openrouter-gateway/openrouter.json",
      codexAuthFile: "/Users/tester/.codex/auth.json",
    });
  });
});
