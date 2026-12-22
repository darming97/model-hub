import { mkdir, mkdtemp, rm, writeFile as fsWriteFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { planLegacyImport } from "../../src/main/services/legacy-import.js";
import { buildDefaultSlots } from "../../src/shared/contracts.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "model-hub-legacy-"));
  dirs.push(root);
  const claude3pDir = join(root, "Claude-3p");
  const gatewayDir = join(root, "claude-commandcode-gateway");
  const configLibrary = join(claude3pDir, "configLibrary");
  await mkdir(configLibrary, { recursive: true });
  await mkdir(gatewayDir, { recursive: true });
  const paths = {
    claude3pDir,
    gatewayDir,
    electronSettingsFile: join(root, "claude-openrouter-gateway", "app-settings.json"),
    codexAuthFile: join(root, ".codex", "auth.json"),
    now: () => new Date("2026-12-22T00:00:00.000Z"),
  };
  async function writeApplied(config: unknown) {
    await fsWriteFile(join(claude3pDir, "claude_desktop_config.json"), JSON.stringify({ deploymentMode: "3p" }));
    await fsWriteFile(join(configLibrary, "active-1.json"), JSON.stringify(config));
    await fsWriteFile(join(configLibrary, "_meta.json"), JSON.stringify({ appliedId: "active-1" }));
  }
  async function writeChannel(channels: Record<string, { label?: string; model: string }>) {
    await fsWriteFile(join(gatewayDir, "channels.json"), JSON.stringify(channels));
  }
  async function writeCredential(kind: "deepseek" | "commandcode" | "openrouter", key: string) {
    await fsWriteFile(join(gatewayDir, `${kind}.json`), JSON.stringify({ key }));
  }
  async function writeFile(file: string, contents: string) {
    await mkdir(dirname(file), { recursive: true });
    await fsWriteFile(file, contents, "utf8");
  }
  return { root, paths, gatewayDir, writeApplied, writeChannel, writeCredential, writeFile };
}

const twoRoutes = [
  { name: "claude-opus-5", labelOverride: "DeepSeek V4 Pro", anthropicFamilyTier: "opus", isFamilyDefault: true },
  { name: "claude-sonnet-5-5", labelOverride: "DeepSeek Flash", anthropicFamilyTier: "sonnet", isFamilyDefault: true },
];

describe("planLegacyImport", () => {
  it("imports the coherent active switcher config first, its models and both known provider keys", async () => {
    const ctx = await fixture();
    await ctx.writeApplied({ inferenceProvider: "gateway", inferenceGatewayBaseUrl: "http://127.0.0.1:8787", inferenceModels: twoRoutes });
    await ctx.writeChannel({
      "claude-opus-5": { label: "DeepSeek V4 Pro", model: "deepseek-v4-pro" },
      "claude-sonnet-5-5": { label: "DeepSeek Flash", model: "deepseek-flash" },
    });
    await ctx.writeCredential("deepseek", "ds-legacy-secret");
    await ctx.writeCredential("commandcode", "cc-legacy-secret");
    const plan = await planLegacyImport(ctx.paths);
    const deepseek = plan.providers.find((provider) => provider.name === "DeepSeek");
    const commandcode = plan.providers.find((provider) => provider.name === "Command Code");
    expect(deepseek).toMatchObject({ protocol: "anthropic", baseUrl: "https://api.deepseek.com/anthropic", auth: { kind: "apiKey", style: "bearer" } });
    expect(commandcode).toMatchObject({ protocol: "anthropic", discoveryParser: "commandcode" });
    expect(deepseek!.models).toEqual([
      { id: "deepseek-v4-pro", displayName: "DeepSeek V4 Pro", origin: "manual" },
      { id: "deepseek-flash", displayName: "DeepSeek Flash", origin: "manual" },
    ]);
    expect(plan.slots.opus.modelRef).toEqual({ providerId: deepseek!.id, modelId: "deepseek-v4-pro" });
    expect(plan.slots.sonnet.modelRef).toEqual({ providerId: deepseek!.id, modelId: "deepseek-flash" });
    expect(plan.slots.haiku).toEqual(buildDefaultSlots().haiku);
    expect(plan.secrets[deepseek!.id]).toBe("ds-legacy-secret");
    expect(plan.secrets[commandcode!.id]).toBe("cc-legacy-secret");
    expect(JSON.stringify(plan.providers)).not.toContain("legacy-secret");
  });

  it("maps non-DeepSeek channel models to Command Code and honours the highest-priority active config", async () => {
    const ctx = await fixture();
    await ctx.writeApplied({
      inferenceProvider: "gateway",
      inferenceModels: [
        { name: "claude-opus-5", labelOverride: "DeepSeek V4 Pro", anthropicFamilyTier: "opus", isFamilyDefault: true },
        { name: "claude-sonnet-5-5", labelOverride: "Claude Sonnet 5.5", anthropicFamilyTier: "sonnet", isFamilyDefault: true },
      ],
    });
    await ctx.writeChannel({
      "claude-opus-5": { label: "DeepSeek V4 Pro", model: "deepseek-v4-pro" },
      "claude-sonnet-5-5": { label: "Claude Sonnet 5.5", model: "claude-sonnet-5-5" },
    });
    await ctx.writeCredential("deepseek", "ds-secret");
    await ctx.writeCredential("commandcode", "cc-secret");
    await ctx.writeFile(ctx.paths.electronSettingsFile, JSON.stringify({ source: "openrouter", upstreamModel: "anthropic/claude-sonnet-4.5" }));
    const plan = await planLegacyImport(ctx.paths);
    const commandcode = plan.providers.find((provider) => provider.name === "Command Code")!;
    expect(commandcode.models).toContainEqual({ id: "claude-sonnet-5-5", displayName: "Claude Sonnet 5.5", origin: "manual" });
    expect(plan.slots.sonnet.modelRef).toEqual({ providerId: commandcode.id, modelId: "claude-sonnet-5-5" });
    expect(plan.slots.opus.modelRef?.providerId).not.toBe(commandcode.id);
    expect(plan.notices.join(" ")).toContain("app-settings");
  });

  it("imports a large catalog config into the library but never guesses slots when channels are missing", async () => {
    const ctx = await fixture();
    await ctx.writeApplied({
      inferenceProvider: "gateway",
      inferenceModels: ["claude-sonnet-5-5", "claude-haiku-5-5", "deepseek/deepseek-v4-pro"].map((id) => ({ name: id, labelOverride: id, anthropicFamilyTier: "sonnet", isFamilyDefault: true })),
    });
    await ctx.writeCredential("commandcode", "cc-secret");
    await ctx.writeCredential("deepseek", "ds-secret");
    const plan = await planLegacyImport(ctx.paths);
    expect(plan.slots).toEqual(buildDefaultSlots());
    const commandcode = plan.providers.find((provider) => provider.name === "Command Code")!;
    expect(commandcode.models.map((model) => model.id)).toEqual(expect.arrayContaining(["claude-sonnet-5-5", "claude-haiku-5-5", "deepseek/deepseek-v4-pro"]));
    expect(plan.notices.join(" ")).toContain("未自动选择位置");
  });

  it("reports missing credentials, missing channels and label conflicts instead of guessing", async () => {
    const ctx = await fixture();
    const applied = await ctx.writeApplied({
      inferenceProvider: "gateway",
      inferenceModels: [
        { name: "claude-opus-5", labelOverride: "Label A", anthropicFamilyTier: "opus", isFamilyDefault: true },
        { name: "claude-sonnet-5-5", labelOverride: "Only Active", anthropicFamilyTier: "sonnet", isFamilyDefault: true },
        { name: "claude-haiku-5-5", labelOverride: "No Channel", anthropicFamilyTier: "haiku", isFamilyDefault: true },
      ],
    });
    await ctx.writeChannel({
      "claude-opus-5": { label: "Label B", model: "deepseek-v4-pro" },
      "claude-sonnet-5-5": { label: "Only Channel", model: "claude-sonnet-5-5" },
      "claude-legacy-extra": { label: "Extra Channel", model: "claude-haiku-5-5" },
    });
    // Missing both deepseek and commandcode credentials; also a channel-only route for haiku? use clean cases below.
    const plan = await planLegacyImport(ctx.paths);
    expect(plan.slots).toEqual(buildDefaultSlots());
    expect(plan.unresolved.map((item) => item.reason).sort()).toEqual(["missing_channel", "missing_credential", "missing_credential"]);
    expect(plan.conflicts.join(" ")).toContain("claude-opus-5");
    expect(plan.candidates).toEqual(expect.arrayContaining([expect.objectContaining({ routeName: "claude-legacy-extra" })]));
  });

  it("treats app-settings alone as candidates only, never as applied slots, and lists OAuth tokens without importing them", async () => {
    const ctx = await fixture();
    await ctx.writeFile(ctx.paths.electronSettingsFile, JSON.stringify({ source: "commandcode", commandcodeModel: "claude-sonnet-5-5" }));
    await ctx.writeCredential("commandcode", "cc-secret");
    await ctx.writeCredential("openrouter", "or-secret");
    await ctx.writeFile(ctx.paths.codexAuthFile, JSON.stringify({ tokens: { access_token: "codex-oauth-secret" } }));
    const plan = await planLegacyImport(ctx.paths);
    expect(plan.slots).toEqual(buildDefaultSlots());
    expect(plan.candidates).toEqual([expect.objectContaining({ modelId: "claude-sonnet-5-5" })]);
    expect(plan.providers.map((provider) => provider.name)).toEqual(expect.arrayContaining(["Command Code", "OpenRouter"]));
    expect(plan.providers.map((provider) => provider.name)).not.toContain("Codex OAuth");
    expect(plan.notices.join(" ")).toMatch(/Codex|OAuth/i);
    expect(JSON.stringify(plan.providers)).not.toMatch(/secret|access_token/);
  });

  it("returns clean defaults when no legacy files exist", async () => {
    const ctx = await fixture();
    const plan = await planLegacyImport(ctx.paths);
    expect(plan.providers).toEqual([]);
    expect(plan.slots).toEqual(buildDefaultSlots());
    expect(plan.unresolved).toEqual([]);
    expect(plan.notices).toEqual(expect.arrayContaining([expect.stringContaining("没有找到")]));
  });
});
