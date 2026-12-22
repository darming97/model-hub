import { describe, expect, it } from "vitest";
import {
  SLOT_IDS,
  SLOT_ROUTE_NAMES,
  buildDefaultSlots,
  createDefaultState,
} from "../../src/shared/contracts.js";
import { PROVIDER_TEMPLATES, getProviderTemplate } from "../../src/shared/templates.js";
import {
  credentialInputSchema,
  providerAuthSchema,
  providerDraftSchema,
  providerSchema,
  slotsSchema,
} from "../../src/shared/schemas.js";

describe("shared domain defaults", () => {
  it("starts with an empty provider library, three named slots and loopback settings", () => {
    const state = createDefaultState();
    expect(state.schemaVersion).toBe(1);
    expect(state.providers).toEqual([]);
    expect(SLOT_IDS).toEqual(["opus", "sonnet", "haiku"]);
    expect(SLOT_ROUTE_NAMES).toEqual({
      opus: "claude-opus-5",
      sonnet: "claude-sonnet-5-5",
      haiku: "claude-haiku-5-5",
    });
    expect(state.slots).toEqual({
      opus: { routeName: "claude-opus-5", modelRef: null },
      sonnet: { routeName: "claude-sonnet-5-5", modelRef: null },
      haiku: { routeName: "claude-haiku-5-5", modelRef: null },
    });
    expect(state.settings).toMatchObject({
      host: "127.0.0.1",
      port: 8787,
      launchAtLogin: false,
    });
    expect(buildDefaultSlots()).not.toBe(buildDefaultSlots());
  });
});

describe("provider schemas", () => {
  it("rejects unknown protocols and empty provider names", () => {
    const base = {
      name: "DeepSeek",
      protocol: "anthropic",
      baseUrl: "https://api.deepseek.com/anthropic",
      auth: { kind: "apiKey", style: "bearer" },
      credential: { action: "set", apiKey: "sk-test" },
    };
    expect(providerDraftSchema.safeParse(base).success).toBe(true);
    expect(providerDraftSchema.safeParse({ ...base, protocol: "soap" }).success).toBe(false);
    expect(providerDraftSchema.safeParse({ ...base, name: "   " }).success).toBe(false);
  });

  it("supports keyless auth, explicit credential actions, and protected stored providers", () => {
    expect(providerAuthSchema.safeParse({ kind: "none" }).success).toBe(true);
    expect(providerAuthSchema.safeParse({ kind: "apiKey", style: "x-api-key" }).success).toBe(true);
    expect(providerAuthSchema.safeParse({ kind: "apiKey", style: "cookie" }).success).toBe(false);
    expect(credentialInputSchema.safeParse({ action: "keep" }).success).toBe(true);
    expect(credentialInputSchema.safeParse({ action: "clear" }).success).toBe(true);
    expect(credentialInputSchema.safeParse({ action: "set", apiKey: "" }).success).toBe(false);

    const provider = {
      id: "p1",
      name: "Ollama",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:11434/v1",
      auth: { kind: "none" },
      models: [
        {
          id: "qwen3:8b",
          origin: "manual",
          protocol: "openai",
          capabilities: { vision: false, reasoning: true, contextLength: 32768 },
        },
      ],
      createdAt: "2026-12-22T00:00:00.000Z",
      updatedAt: "2026-12-22T00:00:00.000Z",
    };
    expect(providerSchema.safeParse(provider).success).toBe(true);
    expect(providerSchema.safeParse({ ...provider, protocol: "grpc" }).success).toBe(false);
    expect(
      providerSchema.safeParse({ ...provider, models: [{ id: "", origin: "discovered" }] }).success,
    ).toBe(false);
  });
});

describe("slot schemas", () => {
  it("validates model references and three stable slot keys only", () => {
    const slots = buildDefaultSlots();
    slots.opus.modelRef = { providerId: "p1", modelId: "deepseek-v4-pro" };
    expect(slotsSchema.safeParse(slots).success).toBe(true);
    expect(slotsSchema.safeParse({ ...slots, extra: slots.opus }).success).toBe(false);
    expect(slotsSchema.safeParse({ ...slots, opus: { ...slots.opus, modelRef: { providerId: "" } } }).success).toBe(false);
  });
});

describe("provider templates", () => {
  it("ships generic API-key templates, a keyless local template and Command Code discovery", () => {
    const byId = Object.fromEntries(PROVIDER_TEMPLATES.map((template) => [template.id, template]));
    for (const id of ["openrouter", "deepseek", "openai", "anthropic", "ollama", "commandcode"]) {
      expect(byId[id]).toBeDefined();
    }
    expect(byId.ollama.auth).toEqual({ kind: "none" });
    expect(byId.ollama.protocol).toBe("openai");
    expect(byId.openrouter.auth).toEqual({ kind: "apiKey", style: "bearer" });
    expect(byId.anthropic.auth).toEqual({ kind: "apiKey", style: "x-api-key" });
    expect(byId.commandcode.discoveryParser).toBe("commandcode");
    expect(getProviderTemplate("missing-id")).toBeUndefined();
  });
});
