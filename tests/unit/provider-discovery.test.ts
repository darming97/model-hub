import { describe, expect, it, vi } from "vitest";
import type { ProviderDraft } from "../../src/shared/contracts.js";
import {
  buildAuthHeaders,
  buildMessagesUrl,
  buildModelsUrl,
  normalizeBaseUrl,
} from "../../src/main/providers/url.js";
import { discoverProvider, parseModelList } from "../../src/main/providers/discover.js";
import { parseCommandCodeCatalog } from "../../src/main/providers/commandcode.js";
import { getProviderTemplate } from "../../src/shared/templates.js";

const draft = (patch: Partial<ProviderDraft> = {}): ProviderDraft => ({
  name: "OpenRouter",
  protocol: "openai",
  baseUrl: "https://openrouter.ai/api/v1",
  auth: { kind: "apiKey", style: "bearer" },
  credential: { action: "set", apiKey: "sk-secret-value" },
  ...patch,
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("base URL rules", () => {
  it("normalizes https and loopback http, strips trailing slashes", () => {
    expect(normalizeBaseUrl("  https://api.example.com/v1/  ")).toEqual({
      ok: true,
      value: "https://api.example.com/v1",
    });
    expect(normalizeBaseUrl("https://api.example.com/")).toEqual({
      ok: true,
      value: "https://api.example.com",
    });
    expect(normalizeBaseUrl("http://localhost:11434/v1/")).toEqual({
      ok: true,
      value: "http://localhost:11434/v1",
    });
    expect(normalizeBaseUrl("http://127.0.0.1:11434/v1")).toMatchObject({ ok: true });
    expect(normalizeBaseUrl("http://[::1]:11434/v1")).toMatchObject({ ok: true });
  });

  it.each([
    "http://api.example.com/v1",
    "https://user:pass@api.example.com/v1",
    "https://api.example.com/v1?x=1",
    "https://api.example.com/v1#frag",
    "ftp://api.example.com/v1",
    "file:///etc/passwd",
    "not a url",
    "",
  ])("rejects unsafe or malformed URL: %s", (raw) => {
    const result = normalizeBaseUrl(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("invalid_url");
  });

  it("builds model-list and message URLs for both protocols, including mixed Command Code", () => {
    expect(
      buildModelsUrl({ protocol: "openai", baseUrl: "https://openrouter.ai/api/v1" }),
    ).toBe("https://openrouter.ai/api/v1/models");
    expect(
      buildModelsUrl({ protocol: "anthropic", baseUrl: "https://api.anthropic.com" }),
    ).toBe("https://api.anthropic.com/v1/models");
    expect(
      buildModelsUrl({
        protocol: "anthropic",
        baseUrl: "https://api.deepseek.com/anthropic",
      }),
    ).toBe("https://api.deepseek.com/anthropic/v1/models");
    expect(
      buildModelsUrl({
        protocol: "openai",
        baseUrl: "http://127.0.0.1:11434/v1",
        modelListUrl: "http://127.0.0.1:11434/v1/models",
      }),
    ).toBe("http://127.0.0.1:11434/v1/models");

    expect(
      buildMessagesUrl({ protocol: "openai", baseUrl: "https://api.openai.com/v1" }),
    ).toBe("https://api.openai.com/v1/chat/completions");
    expect(
      buildMessagesUrl({ protocol: "anthropic", baseUrl: "https://api.anthropic.com" }),
    ).toBe("https://api.anthropic.com/v1/messages");
    expect(
      buildMessagesUrl({
        protocol: "anthropic",
        baseUrl: "https://api.commandcode.ai/provider",
      }),
    ).toBe("https://api.commandcode.ai/provider/v1/messages");
    expect(
      buildMessagesUrl({
        protocol: "openai",
        baseUrl: "https://api.commandcode.ai/provider",
      }),
    ).toBe("https://api.commandcode.ai/provider/v1/chat/completions");
  });

  it("builds auth headers and omits them for keyless providers", () => {
    expect(buildAuthHeaders({ kind: "apiKey", style: "bearer" }, "sk-1")).toEqual({
      authorization: "Bearer sk-1",
    });
    expect(buildAuthHeaders({ kind: "apiKey", style: "x-api-key" }, "sk-1")).toEqual({
      "x-api-key": "sk-1",
    });
    expect(buildAuthHeaders({ kind: "none" }, "ignored")).toEqual({});
    expect(buildAuthHeaders({ kind: "apiKey", style: "bearer" }, undefined)).toEqual({});
  });
});

describe("model list parsing and discovery", () => {
  it("parses OpenAI and Anthropic envelopes, dedupes ids and keeps optional hints", () => {
    expect(
      parseModelList(
        {
          data: [
            { id: " openai/gpt-5.5 ", name: "GPT-5.5", context_length: 400000 },
            { id: "openai/gpt-5.5", name: "Duplicate" },
            { id: "no-name" },
          ],
        },
        "openai",
      ),
    ).toEqual([
      {
        id: "openai/gpt-5.5",
        displayName: "GPT-5.5",
        capabilities: { contextLength: 400000 },
      },
      { id: "no-name" },
    ]);
    expect(
      parseModelList({ data: [{ id: "claude-sonnet-5-5", display_name: "Claude Sonnet 5.5" }] }, "anthropic"),
    ).toEqual([{ id: "claude-sonnet-5-5", displayName: "Claude Sonnet 5.5" }]);
    expect(() => parseModelList({ nope: [] }, "openai")).toThrow();
    expect(parseModelList({ data: [{ id: "" }, { nope: true }] }, "openai")).toEqual([]);
  });

  it("discovers models with the right URL and headers and never leaks the key in the result", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return jsonResponse({ data: [{ id: "openai/gpt-5.5", name: "GPT-5.5" }] });
    }) as unknown as typeof fetch;
    const result = await discoverProvider(draft(), { fetchImpl, now: () => new Date("2026-01-01T00:00:00Z") });
    expect(result).toEqual({
      ok: true,
      models: [{ id: "openai/gpt-5.5", displayName: "GPT-5.5" }],
      warnings: [],
      authUnsaved: true,
    });
    expect(calls[0]?.url).toBe("https://openrouter.ai/api/v1/models");
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer sk-secret-value");
    expect(headers.accept).toBe("application/json");
    expect(JSON.stringify(result)).not.toContain("sk-secret-value");
  });

  it("uses x-api-key plus anthropic-version for Anthropic and no auth for keyless", async () => {
    const calls: RequestInit[] = [];
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(init || {});
      return jsonResponse({ data: [] });
    }) as unknown as typeof fetch;
    await discoverProvider(
      draft({
        name: "Anthropic",
        protocol: "anthropic",
        baseUrl: "https://api.anthropic.com",
        auth: { kind: "apiKey", style: "x-api-key" },
        credential: { action: "set", apiKey: "sk-ant-secret" },
      }),
      { fetchImpl },
    );
    const first = calls[0]?.headers as Record<string, string>;
    expect(first["x-api-key"]).toBe("sk-ant-secret");
    expect(first["anthropic-version"]).toBe("2023-06-01");
    expect(first.authorization).toBeUndefined();

    const keylessHeaders: RequestInit[] = [];
    const keylessFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      keylessHeaders.push(init || {});
      return jsonResponse({ data: [{ id: "qwen3:8b" }] });
    }) as unknown as typeof fetch;
    await discoverProvider(
      draft({
        name: "Ollama",
        baseUrl: "http://127.0.0.1:11434/v1",
        auth: { kind: "none" },
        credential: undefined,
      }),
      { fetchImpl: keylessFetch },
    );
    const h = keylessHeaders[0]?.headers as Record<string, string>;
    expect(h.authorization).toBeUndefined();
    expect(h["x-api-key"]).toBeUndefined();
  });

  it("resolves a stored key only via main-process resolver for keep/edit", async () => {
    let seen: string | undefined;
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen = (init?.headers as Record<string, string>).authorization;
      return jsonResponse({ data: [{ id: "m" }] });
    }) as unknown as typeof fetch;
    const result = await discoverProvider(
      draft({ providerId: "p1", credential: { action: "keep" } }),
      { fetchImpl, resolveKey: () => "sk-stored-secret" },
    );
    expect(result.ok).toBe(true);
    expect(seen).toBe("Bearer sk-stored-secret");
    expect(JSON.stringify(result)).not.toContain("sk-stored-secret");

    const missing = await discoverProvider(
      draft({ providerId: "p1", credential: undefined }),
      { fetchImpl, resolveKey: () => undefined },
    );
    expect(missing).toMatchObject({ ok: false, code: "api_key_required" });
  });

  it.each([
    [401, "apiKey", "auth_failed"],
    [403, "apiKey", "auth_failed"],
    [401, "none", "auth_required"],
    [404, "apiKey", "model_list_unsupported"],
    [405, "apiKey", "model_list_unsupported"],
    [429, "apiKey", "rate_limited"],
    [500, "apiKey", "invalid_response"],
  ] as const)("maps HTTP %s to %s", async (status, authKind, expected) => {
    const result = await discoverProvider(
      draft({
        auth: authKind === "none" ? { kind: "none" } : { kind: "apiKey", style: "bearer" },
        credential: authKind === "none" ? undefined : { action: "set", apiKey: "sk-secret" },
      }),
      {
        fetchImpl: (async () => jsonResponse({ error: { message: "nope" } }, status)) as unknown as typeof fetch,
      },
    );
    expect(result).toMatchObject({ ok: false, code: expected });
    expect(JSON.stringify(result)).not.toContain("sk-secret");
  });

  it("maps network failures, bad JSON and invalid manual URL overrides to clean errors", async () => {
    const network = await discoverProvider(draft(), {
      fetchImpl: (async () => {
        throw new TypeError("fetch failed with sk-secret-value");
      }) as unknown as typeof fetch,
    });
    expect(network).toMatchObject({ ok: false, code: "unreachable" });
    expect(JSON.stringify(network)).not.toContain("sk-secret-value");

    const badJson = await discoverProvider(draft(), {
      fetchImpl: (async () => new Response("not json", { status: 200 })) as unknown as typeof fetch,
    });
    expect(badJson).toMatchObject({ ok: false, code: "invalid_response" });

    const badUrl = await discoverProvider(draft({ modelListUrl: "http://evil.example/models" }), {
      fetchImpl: (async () => jsonResponse({ data: [] })) as unknown as typeof fetch,
    });
    expect(badUrl).toMatchObject({ ok: false, code: "invalid_url" });
  });

  it("requires an explicit key only when auth is apiKey; clear is not possible with apiKey", async () => {
    const result = await discoverProvider(
      draft({ credential: { action: "clear" } }),
      { fetchImpl: (async () => jsonResponse({ data: [] })) as unknown as typeof fetch },
    );
    expect(result).toMatchObject({ ok: false, code: "api_key_required" });
  });
});

describe("Command Code mixed catalog parser", () => {
  const snapshot = [
    {
      id: "claude-sonnet-5-5",
      supported_endpoints: ["/messages"],
      vision: true,
      reasoning: true,
      context_length: 1_000_000,
      vendor: "Anthropic",
    },
    {
      id: "deepseek/deepseek-v4-pro",
      supported_endpoints: ["/chat/completions"],
      vision: false,
      reasoning: true,
      context_length: 1_000_000,
      vendor: "deepseek",
    },
  ];

  it("sets an openai protocol override for chat-only models, inherits for Claude, and carries known capabilities", () => {
    const models = parseCommandCodeCatalog(
      {
        data: [
          { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", supported_endpoints: ["/messages"] },
          {
            id: "deepseek/deepseek-v4-pro",
            name: "DeepSeek V4 Pro",
            supported_endpoints: ["/chat/completions", "/responses"],
          },
          { id: "unknown/vision", name: "Unknown", supported_endpoints: ["/chat/completions"] },
          { id: "unsupported/responses-only", supported_endpoints: ["/responses"] },
        ],
      },
      snapshot,
    );
    expect(models).toEqual([
      {
        id: "claude-sonnet-5-5",
        displayName: "Claude Sonnet 5.5",
        capabilities: { vision: true, reasoning: true, contextLength: 1_000_000 },
      },
      {
        id: "deepseek/deepseek-v4-pro",
        displayName: "DeepSeek V4 Pro",
        protocol: "openai",
        capabilities: { vision: false, reasoning: true, contextLength: 1_000_000 },
      },
      {
        id: "unknown/vision",
        displayName: "Unknown",
        protocol: "openai",
      },
    ]);
  });

  it("discovers a Command Code provider and gives Claude no override while others get openai", async () => {
    const result = await discoverProvider(
      draft({
        name: "Command Code",
        protocol: "anthropic",
        baseUrl: "https://api.commandcode.ai/provider",
        discoveryParser: "commandcode",
        credential: { action: "set", apiKey: "cc-secret" },
      }),
      {
        fetchImpl: (async () =>
          jsonResponse({
            data: [
              { id: "claude-sonnet-5-5", supported_endpoints: ["/messages"] },
              { id: "deepseek/deepseek-v4-pro", supported_endpoints: ["/chat/completions"] },
            ],
          })) as unknown as typeof fetch,
        commandCodeSnapshot: snapshot,
      },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.models).toEqual([
        {
          id: "claude-sonnet-5-5",
          capabilities: { vision: true, reasoning: true, contextLength: 1_000_000 },
        },
        {
          id: "deepseek/deepseek-v4-pro",
          protocol: "openai",
          capabilities: { vision: false, reasoning: true, contextLength: 1_000_000 },
        },
      ]);
    }
  });
});

describe("OpenCode Go", () => {
  it("ships the OpenCode Go template with its required session header and client identity", () => {
    const template = getProviderTemplate("opencode-go");
    expect(template).toMatchObject({
      label: "OpenCode Go",
      name: "OpenCode Go",
      protocol: "openai",
      baseUrl: "https://opencode.ai/inference/go/openai/v1",
      auth: { kind: "apiKey", style: "bearer" },
      sessionHeader: "x-opencode-session",
      userAgent: "ModelHub/0.2.0",
    });
  });

  it("parses Go chat model metadata and excludes embeddings and decision models", async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), init });
      return jsonResponse({
        object: "list",
        data: [
          {
            id: "deepseek-v4.1-flash",
            name: "DeepSeek V4.1 Flash 1214",
            type: "chat",
            limit: { context: 1000000, output: 384000 },
            modalities: { input: ["text", "image/jpeg", "image/png"] },
            capabilities: { reasoning: { supported: true } },
          },
          {
            id: "glm-5.3",
            name: "GLM-5.3",
            type: "chat",
            limit: { context: 1000000 },
            modalities: { input: ["text"] },
            capabilities: { reasoning: { supported: true } },
          },
          { id: "text-embedding-3-small", name: "Embedding", type: "embedding", limit: { context: 8192 } },
          { id: "jev-1.14", name: "Jev 1.14", type: "decision", limit: { context: 64000 } },
        ],
      });
    }) as unknown as typeof fetch;
    const result = await discoverProvider(
      draft({
        name: "OpenCode Go",
        protocol: "openai",
        baseUrl: "https://opencode.ai/inference/go/openai/v1",
        credential: { action: "set", apiKey: "oc-secret" },
      }),
      { fetchImpl },
    );
    expect(seen[0]?.url).toBe("https://opencode.ai/inference/go/openai/v1/models");
    expect(result).toEqual({
      ok: true,
      models: [
        {
          id: "deepseek-v4.1-flash",
          displayName: "DeepSeek V4.1 Flash 1214",
          capabilities: { vision: true, reasoning: true, contextLength: 1000000 },
        },
        {
          id: "glm-5.3",
          displayName: "GLM-5.3",
          capabilities: { vision: false, reasoning: true, contextLength: 1000000 },
        },
      ],
      warnings: [],
      authUnsaved: true,
    });
    expect(JSON.stringify(result)).not.toContain("oc-secret");
  });
});
