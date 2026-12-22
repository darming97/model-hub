import { randomUUID } from "node:crypto";
import type {
  AppError,
  AppState,
  ModelCapabilities,
  Provider,
  ProviderDraft,
  ProviderErrorCode,
  ProviderProtocol,
  ProviderTestResult,
  Result,
  StoredModel,
} from "../../shared/contracts.js";
import { providerDraftSchema, storedModelSchema } from "../../shared/schemas.js";
import { normalizeBaseUrl, validateModelListUrl } from "../providers/url.js";
import { discoverProvider, type DiscoverDeps } from "../providers/discover.js";
import type { SecretStore } from "./secret-store.js";

export interface ProviderServiceOptions {
  secretStore: Pick<SecretStore, "get" | "set" | "delete" | "has">;
  discover?: typeof discoverProvider;
  now?: () => Date;
  newId?: () => string;
}

export interface SaveProviderValue {
  state: AppState;
  providerId: string;
}

export interface RefreshProviderValue {
  state: AppState;
  result: ProviderTestResult;
}

function fail<T>(code: AppError["code"], message: string): Result<T> {
  return { ok: false, error: { code, message } };
}

function testFail(code: ProviderErrorCode, message: string): ProviderTestResult {
  return { ok: false, code, message };
}

function normalizeCapabilities(input: ModelCapabilities | undefined): ModelCapabilities | undefined {
  if (!input) return undefined;
  const out: ModelCapabilities = {};
  if (typeof input.vision === "boolean") out.vision = input.vision;
  if (typeof input.reasoning === "boolean") out.reasoning = input.reasoning;
  if (Number.isInteger(input.contextLength) && (input.contextLength ?? 0) > 0) {
    out.contextLength = input.contextLength;
  }
  return Object.keys(out).length ? out : undefined;
}

export class ProviderService {
  private readonly secretStore: Pick<SecretStore, "get" | "set" | "delete" | "has">;
  private readonly discover: typeof discoverProvider;
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(options: ProviderServiceOptions) {
    this.secretStore = options.secretStore;
    this.discover = options.discover ?? discoverProvider;
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? (() => randomUUID());
  }

  private async storedKey(provider: Provider | undefined): Promise<string | undefined> {
    if (!provider || provider.auth.kind !== "apiKey") return undefined;
    const result = await this.secretStore.get(provider.id);
    return result.ok ? result.value : undefined;
  }

  private validateDraft(draft: ProviderDraft): Result<ProviderDraft> {
    const parsed = providerDraftSchema.safeParse(draft);
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.message ?? "平台配置不完整。";
      const code = message.includes("apiKey") || message.includes("apiKey") ? "api_key_required" : "invalid_state";
      return fail(code, message);
    }
    return { ok: true, value: parsed.data as ProviderDraft };
  }

  async testProvider(state: AppState, rawDraft: ProviderDraft): Promise<ProviderTestResult> {
    const validated = this.validateDraft(rawDraft);
    if (!validated.ok) return testFail(validated.error.code as ProviderErrorCode, validated.error.message);
    const draft = validated.value;
    const existing = draft.providerId ? state.providers.find((p) => p.id === draft.providerId) : undefined;
    let stored: string | undefined;
    if (draft.auth.kind === "apiKey" && draft.credential?.action !== "set") {
      if (draft.credential?.action === "clear") {
        return testFail("api_key_required", "这个平台需要 API Key。");
      }
      if (!draft.providerId || !existing) {
        return testFail("api_key_required", "请填写 API Key。");
      }
      stored = await this.storedKey(existing);
      if (!stored) return testFail("api_key_required", "没有可用的已保存 Key，请重新填写。");
    }
    const deps: DiscoverDeps = { resolveKey: () => stored, now: this.now };
    return this.discover(draft, deps);
  }

  async saveProvider(
    state: AppState,
    rawDraft: ProviderDraft,
    selectedModels: StoredModel[],
  ): Promise<Result<SaveProviderValue>> {
    const validated = this.validateDraft(rawDraft);
    if (!validated.ok) return validated;
    const draft = validated.value;
    const existing = draft.providerId ? state.providers.find((p) => p.id === draft.providerId) : undefined;
    if (draft.providerId && !existing) return fail("not_found", "要更新的平台不存在。");
    if (!Array.isArray(selectedModels) || selectedModels.length === 0) {
      return fail("invalid_state", "至少选择一个模型加入模型库。");
    }

    const base = normalizeBaseUrl(draft.baseUrl);
    if (!base.ok) return base;
    const listUrl = validateModelListUrl(draft.modelListUrl);
    if (!listUrl.ok) return listUrl;

    const existingHasKey = existing ? await this.secretStore.has(existing.id) : false;
    const existingKey = await this.storedKey(existing);

    if (draft.auth.kind === "none") {
      if (existingHasKey && draft.credential?.action !== "clear") {
        return fail("invalid_state", "移除已保存的 Key 必须显式确认。");
      }
    } else if (draft.credential?.action === "clear") {
      return fail("api_key_required", "需要 API Key 的平台不能直接清空 Key。");
    } else if (draft.credential?.action === "set") {
      if (!draft.credential.apiKey.trim()) return fail("api_key_required", "请填写 API Key。");
    } else if (!existing || !existingKey) {
      return fail("api_key_required", "请填写 API Key。");
    }

    let storedKey = draft.auth.kind === "apiKey" ? (existingKey ?? undefined) : undefined;
    let newKey = draft.credential?.action === "set" ? draft.credential.apiKey.trim() : undefined;
    let testDraft: ProviderDraft = { ...draft };
    if (draft.auth.kind === "none") {
      testDraft = { ...draft, credential: { action: "clear" } };
    } else if (newKey) {
      testDraft = { ...draft, credential: { action: "set", apiKey: newKey } };
    } else {
      testDraft = { ...draft, credential: { action: "keep" } };
    }

    const testResult = await this.discover(testDraft, {
      resolveKey: () => storedKey,
      now: this.now,
    });

    const manualSelected = selectedModels.filter((model) => model?.origin === "manual");
    if (!testResult.ok && !(testResult.code === "model_list_unsupported" && manualSelected.length > 0)) {
      return fail(testResult.code, testResult.message);
    }

    const discoveredById = new Map(
      (testResult.ok ? testResult.models : []).map((model) => [model.id, model]),
    );
    const normalized: StoredModel[] = [];
    const seen = new Set<string>();
    for (const raw of selectedModels) {
      if (!raw || typeof raw !== "object" || typeof raw.id !== "string") {
        return fail("invalid_state", "模型列表包含无效条目。");
      }
      const id = raw.id.trim();
      if (!id || seen.has(id)) continue;
      if (raw.origin === "discovered") {
        const fromDiscovery = discoveredById.get(id);
        const previouslySaved = existing?.models.find((model) => model.id === id);
        const canonical = fromDiscovery ?? previouslySaved;
        if (!canonical) return fail("invalid_state", "所选模型不在本次平台返回的模型列表中。");
        normalized.push({
          ...canonical,
          id,
          origin: fromDiscovery ? "discovered" : previouslySaved?.origin ?? "discovered",
        });
      } else if (raw.origin === "manual") {
        const candidate: StoredModel = {
          id,
          origin: "manual",
          ...(raw.displayName?.trim() ? { displayName: raw.displayName.trim() } : {}),
          ...(raw.protocol === "anthropic" || raw.protocol === "openai" ? { protocol: raw.protocol } : {}),
          ...(normalizeCapabilities(raw.capabilities) ? { capabilities: normalizeCapabilities(raw.capabilities) } : {}),
        };
        const parsed = storedModelSchema.safeParse(candidate);
        if (!parsed.success) return fail("invalid_state", "手动填写的模型 ID 无效。");
        normalized.push(parsed.data as StoredModel);
      } else {
        return fail("invalid_state", "模型来源无效。");
      }
      seen.add(id);
    }
    if (normalized.length === 0) return fail("invalid_state", "至少选择一个模型加入模型库。");

    const id = existing?.id ?? this.newId();
    if (existing) {
      const keptIds = new Set(normalized.map((model) => model.id));
      const dropsAppliedModel = Object.values(state.slots).some(
        (slot) =>
          slot.modelRef?.providerId === id && !keptIds.has(slot.modelRef.modelId),
      );
      if (dropsAppliedModel) {
        return fail(
          "model_in_use",
          "要移除的模型正被 Claude Desktop 的已应用位置使用，请先在「模型」页更换位置并应用。",
        );
      }
    }
    const timestamp = this.now().toISOString();
    const parser = draft.discoveryParser ?? existing?.discoveryParser;
    const sessionHeader = draft.sessionHeader ?? existing?.sessionHeader;
    const userAgent = draft.userAgent ?? existing?.userAgent;
    const provider: Provider = {
      id,
      name: draft.name.trim(),
      protocol: draft.protocol,
      baseUrl: base.value,
      auth: draft.auth,
      ...(listUrl.value ? { modelListUrl: listUrl.value } : existing?.modelListUrl ? { modelListUrl: existing.modelListUrl } : {}),
      ...(draft.note?.trim() ? { note: draft.note.trim() } : existing?.note ? { note: existing.note } : {}),
      ...(parser ? { discoveryParser: parser } : {}),
      ...(sessionHeader ? { sessionHeader } : {}),
      ...(userAgent ? { userAgent } : {}),
      models: normalized,
      lastValidation: testResult.ok
        ? { ok: true, checkedAt: timestamp }
        : { ok: false, checkedAt: timestamp, code: testResult.code, message: testResult.message },
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };

    // Persist the credential only after all validation and normalization succeeded.
    if (draft.auth.kind === "none") {
      if (existingHasKey) {
        const deleted = await this.secretStore.delete(id);
        if (!deleted.ok) return deleted;
      }
    } else if (newKey) {
      const savedSecret = await this.secretStore.set(id, newKey);
      if (!savedSecret.ok) return savedSecret;
    }

    const nextProviders = existing
      ? state.providers.map((item) => (item.id === id ? provider : item))
      : [...state.providers, provider];
    return { ok: true, value: { state: { ...state, providers: nextProviders }, providerId: id } };
  }

  async refreshProvider(state: AppState, id: string): Promise<Result<RefreshProviderValue>> {
    const existing = state.providers.find((provider) => provider.id === id);
    if (!existing) return fail("not_found", "平台不存在。");
    const key = await this.storedKey(existing);
    if (existing.auth.kind === "apiKey" && !key) {
      return fail("api_key_required", "没有可用的已保存 Key，请重新填写。");
    }
    const draft: ProviderDraft = {
      providerId: existing.id,
      name: existing.name,
      protocol: existing.protocol,
      baseUrl: existing.baseUrl,
      auth: existing.auth,
      ...(existing.modelListUrl ? { modelListUrl: existing.modelListUrl } : {}),
      ...(existing.note ? { note: existing.note } : {}),
      ...(existing.discoveryParser ? { discoveryParser: existing.discoveryParser } : {}),
      ...(existing.sessionHeader ? { sessionHeader: existing.sessionHeader } : {}),
      ...(existing.userAgent ? { userAgent: existing.userAgent } : {}),
      ...(existing.auth.kind === "apiKey" ? { credential: { action: "keep" as const } } : {}),
    };
    const result = await this.discover(draft, { resolveKey: () => key, now: this.now });
    const checkedAt = this.now().toISOString();
    const updated: Provider = {
      ...existing,
      updatedAt: existing.updatedAt,
      lastValidation: result.ok
        ? { ok: true, checkedAt }
        : { ok: false, checkedAt, code: result.code, message: result.message },
    };
    const nextState: AppState = {
      ...state,
      providers: state.providers.map((provider) => (provider.id === id ? updated : provider)),
    };
    return { ok: true, value: { state: nextState, result } };
  }

  private appliedSlotUsesProvider(state: AppState, providerId: string): boolean {
    return Object.values(state.slots).some((slot) => slot.modelRef?.providerId === providerId);
  }

  private appliedSlotUsesModel(state: AppState, providerId: string, modelId: string): boolean {
    return Object.values(state.slots).some(
      (slot) => slot.modelRef?.providerId === providerId && slot.modelRef.modelId === modelId,
    );
  }

  async removeProvider(state: AppState, id: string): Promise<Result<AppState>> {
    if (!state.providers.some((provider) => provider.id === id)) return fail("not_found", "平台不存在。");
    if (this.appliedSlotUsesProvider(state, id)) {
      return fail("provider_in_use", "这个平台正被 Claude Desktop 的已应用位置使用，请先更换位置并应用。");
    }
    const deleted = await this.secretStore.delete(id);
    if (!deleted.ok) return deleted;
    return { ok: true, value: { ...state, providers: state.providers.filter((p) => p.id !== id) } };
  }

  async removeModel(state: AppState, providerId: string, modelId: string): Promise<Result<AppState>> {
    const provider = state.providers.find((item) => item.id === providerId);
    if (!provider) return fail("not_found", "平台不存在。");
    if (!provider.models.some((model) => model.id === modelId)) return fail("not_found", "模型不存在。");
    if (this.appliedSlotUsesModel(state, providerId, modelId)) {
      return fail("model_in_use", "这个模型正被已应用的 Claude Desktop 位置使用，请先更换位置并应用。");
    }
    return {
      ok: true,
      value: {
        ...state,
        providers: state.providers.map((item) =>
          item.id === providerId
            ? { ...item, models: item.models.filter((model) => model.id !== modelId), updatedAt: this.now().toISOString() }
            : item,
        ),
      },
    };
  }
}
