import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ClaudeDesktopService } from "../../src/main/services/claude-service.js";
import { createDefaultState, type AppState, type Slots } from "../../src/shared/contracts.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "model-hub-claude-"));
  dirs.push(root);
  const claudeDir = join(root, "Claude-3p");
  const backupDir = join(root, "backups", "claude-3p");
  const service = new ClaudeDesktopService({
    claudeDir,
    backupDir,
    now: () => new Date("2026-12-22T00:00:00.000Z"),
    newId: () => "new-applied-id",
  });
  const state: AppState = {
    ...createDefaultState(),
    providers: [
      {
        id: "p1",
        name: "DeepSeek",
        protocol: "anthropic",
        baseUrl: "https://api.deepseek.com/anthropic",
        auth: { kind: "apiKey", style: "bearer" },
        models: [
          { id: "deepseek-v4-pro", displayName: "DeepSeek V4 Pro", origin: "discovered" },
          { id: "deepseek-flash", displayName: "DeepSeek Flash", origin: "discovered" },
        ],
        createdAt: "now",
        updatedAt: "now",
      },
    ],
  };
  const slots: Slots = {
    opus: { routeName: "claude-opus-5", modelRef: { providerId: "p1", modelId: "deepseek-v4-pro" } },
    sonnet: { routeName: "claude-sonnet-5-5", modelRef: { providerId: "p1", modelId: "deepseek-flash" } },
    haiku: { routeName: "claude-haiku-5-5", modelRef: null },
  };
  return { root, claudeDir, backupDir, service, state, slots };
}

describe("ClaudeDesktopService config files", () => {
  it("writes a gateway-applied 3P config atomically, preserving other keys, and inspects readiness", async () => {
    const { claudeDir, service, state, slots } = await setup();
    const initial = await service.inspect(state);
    expect(initial).toMatchObject({ mode: "unknown", drifted: false });

    const applied = await service.applyConfig(state, slots);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.value.backupId).toBeTruthy();

    const desktop = JSON.parse(await readFile(join(claudeDir, "claude_desktop_config.json"), "utf8"));
    expect(desktop.deploymentMode).toBe("3p");
    expect(desktop.awaitingSignIn).toBe(false);
    const meta = JSON.parse(await readFile(join(claudeDir, "configLibrary", "_meta.json"), "utf8"));
    expect(meta.appliedId).toBe("new-applied-id");
    const config = JSON.parse(await readFile(join(claudeDir, "configLibrary", "new-applied-id.json"), "utf8"));
    expect(config).toMatchObject({
      inferenceProvider: "gateway",
      inferenceGatewayBaseUrl: "http://127.0.0.1:8787",
      inferenceGatewayAuthScheme: "bearer",
      inferenceCredentialKind: "static",
      inferenceModels: [
        {
          name: "claude-opus-5",
          labelOverride: "DeepSeek V4 Pro",
          anthropicFamilyTier: "opus",
          isFamilyDefault: true,
        },
        {
          name: "claude-sonnet-5-5",
          labelOverride: "DeepSeek Flash",
          anthropicFamilyTier: "sonnet",
          isFamilyDefault: true,
        },
      ],
    });
    expect(config.modelDiscoveryEnabled).toBeUndefined();
    expect(config.disableDeploymentModeChooser).toBeUndefined();
    expect(meta.entries).toBeUndefined();
    expect((await stat(join(claudeDir, "configLibrary", "new-applied-id.json"))).mode & 0o777).toBe(0o600);

    const appliedState = { ...state, slots };
    const after = await service.inspect(appliedState);
    expect(after).toMatchObject({ mode: "gateway", drifted: false });
  });

  it("detects drift when state slots no longer match the applied Claude config", async () => {
    const { service, state, slots } = await setup();
    await service.applyConfig(state, slots);
    const changed: AppState = {
      ...state,
      slots: { ...slots, sonnet: { routeName: "claude-sonnet-5-5", modelRef: null } },
    };
    expect(await service.inspect(changed)).toMatchObject({ mode: "gateway", drifted: true });
    const portChanged: AppState = { ...state, settings: { ...state.settings, port: 9999 } };
    expect(await service.inspect(portChanged)).toMatchObject({ mode: "gateway", drifted: true });
  });

  it("backs up the previous config and can roll back an applied write", async () => {
    const { claudeDir, backupDir, service, state, slots } = await setup();
    const first = await service.applyConfig(state, slots);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const metaAfterFirst = await readFile(join(claudeDir, "configLibrary", "_meta.json"), "utf8");
    const desktopAfterFirst = await readFile(join(claudeDir, "claude_desktop_config.json"), "utf8");

    const nextSlots: Slots = {
      ...slots,
      opus: { routeName: "claude-opus-5", modelRef: { providerId: "p1", modelId: "deepseek-flash" } },
    };
    const second = await service.applyConfig(state, nextSlots);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    const backupFiles = await import("node:fs/promises").then((fs) => fs.readdir(join(backupDir, second.value.backupId)));
    expect(backupFiles).toEqual(expect.arrayContaining(["claude_desktop_config.json", "configLibrary", "manifest.json"]));
    expect(await stat(join(backupDir, second.value.backupId, "configLibrary/_meta.json"))).toBeTruthy();

    const rolledBack = await service.rollbackConfig(second.value);
    expect(rolledBack.ok).toBe(true);
    expect(await readFile(join(claudeDir, "configLibrary", "_meta.json"), "utf8")).toBe(metaAfterFirst);
    expect(await readFile(join(claudeDir, "claude_desktop_config.json"), "utf8")).toBe(desktopAfterFirst);
    expect(await service.inspect({ ...state, slots })).toMatchObject({ mode: "gateway", drifted: false });
    expect(await service.inspect({ ...state, slots: nextSlots })).toMatchObject({ drifted: true });
  });

  it("returns to official mode without losing saved slots or providers", async () => {
    const { claudeDir, service, state, slots } = await setup();
    await service.applyConfig(state, slots);
    const restored = await service.restoreOfficial();
    expect(restored.ok).toBe(true);
    const desktop = JSON.parse(await readFile(join(claudeDir, "claude_desktop_config.json"), "utf8"));
    expect(desktop.deploymentMode).toBe("1p");
    expect(await service.inspect({ ...state, slots })).toMatchObject({ mode: "official", drifted: false });
    expect(state.slots).toEqual(createDefaultState().slots);
    expect(state.providers).toHaveLength(1);
    expect(await service.applyConfig(state, slots)).toMatchObject({ ok: true });
    expect(await service.inspect({ ...state, slots })).toMatchObject({ mode: "gateway", drifted: false });
  });

  it("rejects empty slots and reports backup/write failures without writing a partial applied config", async () => {
    const { root, claudeDir, service, state, slots } = await setup();
    const empty = { ...slots, opus: { ...slots.opus, modelRef: null }, sonnet: { ...slots.sonnet, modelRef: null } };
    expect(await service.applyConfig(state, empty)).toMatchObject({ ok: false, error: { code: "invalid_state" } });

    await writeFile(join(root, "blocked-backups"), "x", "utf8");
    const blocked = new ClaudeDesktopService({
      claudeDir,
      backupDir: join(root, "blocked-backups"),
      now: () => new Date("2026-12-22T00:00:00.000Z"),
      newId: () => "new-applied-id",
    });
    expect(await blocked.applyConfig(state, slots)).toMatchObject({
      ok: false,
      error: { code: "claude_config_failed" },
    });
    await expect(stat(join(claudeDir, "configLibrary", "_meta.json"))).rejects.toThrow();
  });
});
