import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderService } from "../../src/main/services/provider-service.js";
import { SecretStore, type SecretCrypto } from "../../src/main/services/secret-store.js";
import { createDefaultState, type AppState, type ProviderDraft, type StoredModel } from "../../src/shared/contracts.js";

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

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "model-hub-provider-"));
  dirs.push(dir);
  const secrets = new SecretStore(dir, fakeCrypto());
  let id = 0;
  const discover = vi.fn(async (draft: ProviderDraft, deps?: { resolveKey?: (d: ProviderDraft) => string | undefined }) => {
    const usedKey = draft.auth.kind === "apiKey"
      ? draft.credential?.action === "set"
        ? draft.credential.apiKey
        : deps?.resolveKey?.(draft)
      : undefined;
    if (draft.auth.kind === "apiKey" && !usedKey) {
      return { ok: false as const, code: "api_key_required" as const, message: "missing key" };
    }
    return {
      ok: true as const,
      models: [
        { id: "m1", displayName: "Model One" },
        { id: "m2", displayName: "Model Two", protocol: "openai" as const },
      ],
      warnings: [],
    };
  });
  const service = new ProviderService({
    secretStore: secrets,
    discover: discover as any,
    now: () => new Date("2026-12-22T00:00:00.000Z"),
    newId: () => `p${++id}`,
  });
  const state: AppState = createDefaultState();
  const draft = (patch: Partial<ProviderDraft> = {}): ProviderDraft => ({
    name: "OpenRouter",
    protocol: "openai",
    baseUrl: "https://openrouter.ai/api/v1/",
    auth: { kind: "apiKey", style: "bearer" },
    credential: { action: "set", apiKey: "sk-secret-1" },
    ...patch,
  });
  const selected: StoredModel[] = [
    { id: "m1", origin: "discovered", displayName: "EVIL", protocol: "anthropic", capabilities: { vision: true } },
  ];
  return { secrets, discover, service, state, draft, selected };
}

describe("ProviderService", () => {
  it("creates a provider after validation, stores the key only in SecretStore, and normalizes selected models", async () => {
    const { service, state, draft, selected, secrets, discover } = await setup();
    const result = await service.saveProvider(state, draft(), selected);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(state.providers).toEqual([]);
    expect(result.value.providerId).toBe("p1");
    expect(result.value.state.providers).toHaveLength(1);
    const provider = result.value.state.providers[0]!;
    expect(provider).toMatchObject({
      id: "p1",
      name: "OpenRouter",
      protocol: "openai",
      baseUrl: "https://openrouter.ai/api/v1",
      auth: { kind: "apiKey", style: "bearer" },
      lastValidation: { ok: true, checkedAt: "2026-12-22T00:00:00.000Z" },
    });
    expect(provider.models).toEqual([{ id: "m1", origin: "discovered", displayName: "Model One" }]);
    expect(JSON.stringify(result.value)).not.toContain("sk-secret-1");
    expect(await secrets.get("p1")).toEqual({ ok: true, value: "sk-secret-1" });
    expect(discover).toHaveBeenCalledTimes(1);
  });

  it("stores client compatibility headers from a provider template", async () => {
    const { service, state, draft, selected } = await setup();
    const created = await service.saveProvider(
      state,
      draft({ sessionHeader: "x-opencode-session", userAgent: "ModelHub/0.2.0" }),
      selected,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.value.state.providers[0]).toMatchObject({
      sessionHeader: "x-opencode-session",
      userAgent: "ModelHub/0.2.0",
    });
  });

  it("keeps an existing key when editing with blank/omitted credential and allows explicit clearing only to keyless auth", async () => {
    const { service, state, draft, selected, secrets } = await setup();
    const created = await service.saveProvider(state, draft(), selected);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const state1 = created.value.state;

    const kept = await service.saveProvider(
      state1,
      draft({ providerId: "p1", name: "OpenRouter 2", credential: undefined }),
      [{ id: "m2", origin: "discovered" }],
    );
    expect(kept.ok).toBe(true);
    if (!kept.ok) return;
    expect(await secrets.get("p1")).toEqual({ ok: true, value: "sk-secret-1" });
    expect(kept.value.state.providers[0]!.name).toBe("OpenRouter 2");

    const invalidClear = await service.saveProvider(
      kept.value.state,
      draft({ providerId: "p1", credential: { action: "clear" } }),
      [{ id: "m1", origin: "discovered" }],
    );
    expect(invalidClear).toMatchObject({ ok: false, error: { code: "api_key_required" } });

    const keyless = await service.saveProvider(
      kept.value.state,
      draft({
        providerId: "p1",
        auth: { kind: "none" },
        credential: { action: "clear" },
      }),
      [{ id: "m1", origin: "discovered" }],
    );
    expect(keyless.ok).toBe(true);
    if (!keyless.ok) return;
    expect(keyless.value.state.providers[0]!.auth).toEqual({ kind: "none" });
    expect(await secrets.has("p1")).toBe(false);
  });

  it("does not persist state or key when validation fails or selection is empty", async () => {
    const { service, state, draft, selected, secrets, discover } = await setup();
    discover.mockResolvedValueOnce({ ok: false, code: "auth_failed", message: "bad key" } as any);
    const failed = await service.saveProvider(state, draft(), selected);
    expect(failed).toMatchObject({ ok: false, error: { code: "auth_failed" } });
    expect(await secrets.has("p1")).toBe(false);

    const empty = await service.saveProvider(state, draft(), []);
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.code).toBe("invalid_state");
    expect(await secrets.has("p1")).toBe(false);
  });

  it("permits manual model ids when the platform has no model-list endpoint", async () => {
    const { service, state, draft, secrets, discover } = await setup();
    discover.mockResolvedValueOnce({
      ok: false,
      code: "model_list_unsupported",
      message: "no list",
    } as any);
    const result = await service.saveProvider(state, draft(), [
      { id: "my-custom-model", origin: "manual", displayName: "My Model" },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.state.providers[0]!.lastValidation).toMatchObject({ ok: false, code: "model_list_unsupported" });
    expect(result.value.state.providers[0]!.models).toEqual([
      { id: "my-custom-model", origin: "manual", displayName: "My Model" },
    ]);
    expect(await secrets.get("p1")).toEqual({ ok: true, value: "sk-secret-1" });
  });

  it("blocks removing providers or models referenced by applied slots, and allows cleanup afterwards", async () => {
    const { service, state, draft, selected, secrets } = await setup();
    const created = await service.saveProvider(state, draft(), [
      ...selected,
      { id: "m2", origin: "discovered", displayName: "Model Two", protocol: "openai" },
    ]);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const withSlot: AppState = {
      ...created.value.state,
      slots: {
        ...created.value.state.slots,
        opus: { routeName: "claude-opus-5", modelRef: { providerId: "p1", modelId: "m1" } },
      },
    };
    const removeProviderBlocked = await service.removeProvider(withSlot, "p1");
    expect(removeProviderBlocked).toMatchObject({ ok: false, error: { code: "provider_in_use" } });
    const removeModelBlocked = await service.removeModel(withSlot, "p1", "m1");
    expect(removeModelBlocked).toMatchObject({ ok: false, error: { code: "model_in_use" } });
    expect(await secrets.has("p1")).toBe(true);

    const withoutSlot: AppState = {
      ...withSlot,
      slots: {
        ...withSlot.slots,
        opus: { routeName: "claude-opus-5", modelRef: null },
      },
    };
    const removedModel = await service.removeModel(withoutSlot, "p1", "m1");
    expect(removedModel.ok).toBe(true);
    if (removedModel.ok) expect(removedModel.value.providers[0]!.models.map((m) => m.id)).toEqual(["m2"]);
    const removed = await service.removeProvider(withoutSlot, "p1");
    expect(removed.ok).toBe(true);
    if (removed.ok) expect(removed.value.providers).toEqual([]);
    expect(await secrets.has("p1")).toBe(false);
  });


  it("preserves existing saved models that a new discovery no longer lists when editing", async () => {
    const { service, state, draft, selected, discover } = await setup();
    const created = await service.saveProvider(state, draft(), [
      ...selected,
      { id: "m2", origin: "discovered", displayName: "Model Two" },
    ]);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    discover.mockResolvedValueOnce({ ok: true, models: [{ id: "m2", displayName: "Model Two" }], warnings: [] } as any);
    const edited = await service.saveProvider(
      created.value.state,
      draft({ providerId: "p1", credential: undefined }),
      [
        { id: "m1", origin: "discovered" },
        { id: "m2", origin: "discovered" },
      ],
    );
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.value.state.providers[0]!.models.map((model) => model.id)).toEqual(["m1", "m2"]);
  });

  it("rejects an edit that would drop a model referenced by an applied slot", async () => {
    const { service, state, draft, selected } = await setup();
    const created = await service.saveProvider(state, draft(), [
      ...selected,
      { id: "m2", origin: "discovered", displayName: "Model Two" },
    ]);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const withSlot: AppState = {
      ...created.value.state,
      slots: {
        ...created.value.state.slots,
        opus: { routeName: "claude-opus-5", modelRef: { providerId: "p1", modelId: "m1" } },
      },
    };
    const edited = await service.saveProvider(
      withSlot,
      draft({ providerId: "p1", credential: undefined }),
      [{ id: "m2", origin: "discovered" }],
    );
    expect(edited).toMatchObject({ ok: false, error: { code: "model_in_use" } });
  });

  it("refreshes models using the saved key without deleting library models", async () => {
    const { service, state, draft, selected, secrets, discover } = await setup();
    const created = await service.saveProvider(state, draft(), selected);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const refreshed = await service.refreshProvider(created.value.state, "p1");
    expect(refreshed.ok).toBe(true);
    if (!refreshed.ok) return;
    expect(refreshed.value.result.ok).toBe(true);
    expect(refreshed.value.state.providers[0]!.models).toEqual(created.value.state.providers[0]!.models);
    expect(discover).toHaveBeenLastCalledWith(
      expect.objectContaining({ providerId: "p1", credential: { action: "keep" } }),
      expect.objectContaining({ resolveKey: expect.any(Function) }),
    );
    expect(await secrets.get("p1")).toEqual({ ok: true, value: "sk-secret-1" });
  });
});
