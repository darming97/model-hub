import { describe, expect, it } from "vitest";
import {
  buildDefaultSlots,
  createDefaultState,
  type AppState,
} from "../../src/shared/contracts.js";
import { deriveRoutes, validateNextSlots } from "../../src/main/services/slot-service.js";

function stateWithProvider(): AppState {
  const state = createDefaultState();
  state.providers.push({
    id: "p1",
    name: "Mixed",
    protocol: "anthropic",
    baseUrl: "https://api.commandcode.ai/provider",
    auth: { kind: "apiKey", style: "bearer" },
    models: [
      { id: "claude-sonnet-5-5", displayName: "Claude Sonnet 5.5", origin: "discovered" },
      {
        id: "deepseek/deepseek-v4-pro",
        displayName: "DeepSeek V4 Pro",
        origin: "discovered",
        protocol: "openai",
        capabilities: { vision: false, reasoning: true, contextLength: 1_000_000 },
      },
    ],
    createdAt: "now",
    updatedAt: "now",
  });
  state.providers.push({
    id: "p2",
    name: "Ollama",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:11434/v1",
    auth: { kind: "none" },
    models: [{ id: "qwen3:8b", origin: "manual" }],
    createdAt: "now",
    updatedAt: "now",
  });
  return state;
}

describe("SlotService", () => {
  it("validates a partial set of non-empty slot assignments against the library", () => {
    const state = stateWithProvider();
    const slots = buildDefaultSlots();
    slots.opus.modelRef = { providerId: "p1", modelId: "deepseek/deepseek-v4-pro" };
    const result = validateNextSlots(state, slots);
    expect(result).toEqual({ ok: true, value: slots });

    const missing = buildDefaultSlots();
    missing.opus.modelRef = { providerId: "p1", modelId: "nope" };
    expect(validateNextSlots(state, missing)).toMatchObject({ ok: false, error: { code: "invalid_state" } });

    const none = buildDefaultSlots();
    expect(validateNextSlots(state, none)).toMatchObject({ ok: false, error: { code: "invalid_state" } });

    const wrongRoute = buildDefaultSlots();
    wrongRoute.opus.routeName = "claude-sonnet-5-5";
    wrongRoute.opus.modelRef = { providerId: "p2", modelId: "qwen3:8b" };
    expect(validateNextSlots(state, wrongRoute)).toMatchObject({ ok: false, error: { code: "invalid_state" } });
  });

  it("derives routes with model protocol overrides, capabilities and only needed provider keys", () => {
    const state = stateWithProvider();
    const slots = buildDefaultSlots();
    slots.opus.modelRef = { providerId: "p1", modelId: "deepseek/deepseek-v4-pro" };
    slots.sonnet.modelRef = { providerId: "p1", modelId: "claude-sonnet-5-5" };
    slots.haiku.modelRef = { providerId: "p2", modelId: "qwen3:8b" };
    const requested: string[] = [];
    const routes = deriveRoutes(state, slots, (providerId) => {
      requested.push(providerId);
      return providerId === "p1" ? "secret" : undefined;
    });
    expect(routes.ok).toBe(true);
    if (!routes.ok) return;
    expect(requested).toEqual(["p1"]);
    expect(routes.value).toEqual([
      {
        routeName: "claude-opus-5",
        modelId: "deepseek/deepseek-v4-pro",
        protocol: "openai",
        capabilities: { vision: false, reasoning: true, contextLength: 1_000_000 },
        upstream: {
          baseUrl: "https://api.commandcode.ai/provider",
          auth: { kind: "apiKey", style: "bearer" },
          apiKey: "secret",
        },
      },
      {
        routeName: "claude-sonnet-5-5",
        modelId: "claude-sonnet-5-5",
        protocol: "anthropic",
        upstream: {
          baseUrl: "https://api.commandcode.ai/provider",
          auth: { kind: "apiKey", style: "bearer" },
          apiKey: "secret",
        },
      },
      {
        routeName: "claude-haiku-5-5",
        modelId: "qwen3:8b",
        protocol: "openai",
        upstream: { baseUrl: "http://127.0.0.1:11434/v1", auth: { kind: "none" } },
      },
    ]);
  });

  it("propagates provider client compatibility headers into the gateway route", () => {
    const state = stateWithProvider();
    state.providers[0]!.sessionHeader = "x-opencode-session";
    state.providers[0]!.userAgent = "ModelHub/0.2.0";
    const slots = buildDefaultSlots();
    slots.opus.modelRef = { providerId: "p1", modelId: "claude-sonnet-5-5" };
    const routes = deriveRoutes(state, slots, () => "secret");
    expect(routes.ok).toBe(true);
    if (!routes.ok) return;
    expect(routes.value[0]!.upstream).toMatchObject({
      userAgent: "ModelHub/0.2.0",
      sessionHeader: "x-opencode-session",
    });
  });

  it("fails route derivation when a required stored key is missing", () => {
    const state = stateWithProvider();
    const slots = buildDefaultSlots();
    slots.opus.modelRef = { providerId: "p1", modelId: "claude-sonnet-5-5" };
    expect(deriveRoutes(state, slots, () => undefined)).toMatchObject({
      ok: false,
      error: { code: "api_key_required" },
    });
  });
});
