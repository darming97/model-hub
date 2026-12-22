import type {
  DiscoveredModel,
  ModelCapabilities,
  ProviderDraft,
  ProviderErrorCode,
  ProviderProtocol,
  ProviderTestResult,
} from "../../shared/contracts.js";
import {
  buildAuthHeaders,
  buildModelsUrl,
  normalizeBaseUrl,
  validateModelListUrl,
} from "./url.js";
import { asRecord, parseCommandCodeCatalog, positiveInt, stringList, type SnapshotModel } from "./commandcode.js";

export interface DiscoverDeps {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  resolveKey?: (draft: ProviderDraft) => string | undefined;
  now?: () => Date;
  commandCodeSnapshot?: SnapshotModel[];
}

function failure(code: ProviderErrorCode, message: string): ProviderTestResult {
  return { ok: false, code, message };
}

function normalizeDisplayName(value: unknown, id: string): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text || text === id) return undefined;
  return text;
}

export function parseModelList(
  payload: unknown,
  _protocol: ProviderProtocol,
): DiscoveredModel[] {
  const record = asRecord(payload);
  if (!record || !Array.isArray(record.data)) {
    throw new Error("Invalid model list response");
  }
  const seen = new Set<string>();
  const models: DiscoveredModel[] = [];
  const nonChatTypes = new Set([
    "embedding",
    "embeddings",
    "decision",
    "image",
    "images",
    "video",
    "audio",
    "speech",
    "transcription",
    "moderation",
    "rerank",
  ]);
  for (const raw of record.data) {
    const entry = asRecord(raw);
    if (!entry) continue;
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    if (!id || seen.has(id)) continue;
    const entryType = typeof entry.type === "string" ? entry.type.toLowerCase() : "";
    if (entryType && nonChatTypes.has(entryType)) continue;

    const displayName = normalizeDisplayName(
      entry.display_name ?? entry.name ?? undefined,
      id,
    );
    const capabilities: ModelCapabilities = {};
    const limit = asRecord(entry.limit);
    const contextLength = positiveInt(
      limit?.context ?? entry.context_length ?? entry.context_window,
    );
    if (contextLength) capabilities.contextLength = contextLength;

    // Some compatible platforms voluntarily expose capability hints.
    if (typeof entry.vision === "boolean") {
      capabilities.vision = entry.vision;
    } else {
      const modalities = asRecord(entry.modalities);
      if (Array.isArray(modalities?.input)) {
        capabilities.vision = stringList(modalities.input).some((kind) =>
          kind.toLowerCase().startsWith("image/"),
        );
      }
    }
    if (typeof entry.reasoning === "boolean") {
      capabilities.reasoning = entry.reasoning;
    } else {
      const capabilityInfo = asRecord(entry.capabilities);
      const reasoningInfo = asRecord(capabilityInfo?.reasoning);
      if (typeof reasoningInfo?.supported === "boolean") {
        capabilities.reasoning = reasoningInfo.supported;
      }
    }

    const model: DiscoveredModel = { id };
    if (displayName) model.displayName = displayName;
    if (Object.keys(capabilities).length) model.capabilities = capabilities;
    seen.add(id);
    models.push(model);
  }
  return models;
}

export async function discoverProvider(
  draft: ProviderDraft,
  deps: DiscoverDeps = {},
): Promise<ProviderTestResult> {
  const name = String(draft.name ?? "").trim();
  if (!name) return failure("invalid_name", "请填写平台名称。");

  const baseResult = normalizeBaseUrl(draft.baseUrl);
  if (!baseResult.ok) return failure("invalid_url", baseResult.error.message);
  const baseUrl = baseResult.value;

  const listOverride = validateModelListUrl(draft.modelListUrl);
  if (!listOverride.ok) return failure("invalid_url", "模型列表地址格式不正确。");

  let apiKey: string | undefined;
  if (draft.auth.kind === "apiKey") {
    const credential = draft.credential;
    if (credential?.action === "clear") {
      return failure("api_key_required", "这个平台需要 API Key。");
    }
    if (credential?.action === "set") {
      apiKey = credential.apiKey.trim();
    } else {
      if (!draft.providerId) {
        return failure("api_key_required", "请填写 API Key。");
      }
      apiKey = deps.resolveKey?.(draft)?.trim();
    }
    if (!apiKey) return failure("api_key_required", "请填写 API Key。");
  }

  const url = buildModelsUrl({
    protocol: draft.protocol,
    baseUrl,
    modelListUrl: listOverride.value,
  });
  const headers: Record<string, string> = {
    accept: "application/json",
    ...buildAuthHeaders(draft.auth, apiKey),
  };
  if (draft.protocol === "anthropic") headers["anthropic-version"] = "2023-06-01";

  const fetchImpl = deps.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timeoutMs = deps.timeoutMs ?? 15_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetchImpl(url, { method: "GET", headers, signal: controller.signal });
  } catch (error) {
    const aborted = controller.signal.aborted;
    const causeName =
      error && typeof error === "object" && "name" in error
        ? String((error as { name?: unknown }).name)
        : "";
    if (aborted || causeName === "AbortError" || causeName === "TimeoutError") {
      return failure("unreachable", "连接平台超时，请检查网络或稍后重试。");
    }
    return failure("unreachable", "无法连接这个平台，请检查地址和网络。");
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      return draft.auth.kind === "none"
        ? failure("auth_required", "这个平台需要 API Key，请改用需要鉴权的接入方式。")
        : failure("auth_failed", "这个 Key 没有通过平台验证，或者没有权限读取模型。");
    }
    if (response.status === 404 || response.status === 405) {
      return failure(
        "model_list_unsupported",
        "平台没有提供模型列表，可以手动填写模型 ID。",
      );
    }
    if (response.status === 429) {
      return failure("rate_limited", "平台限流了，请稍后再试。");
    }
    return failure("invalid_response", `平台返回了 HTTP ${response.status}，未能读取模型列表。`);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return failure("invalid_response", "平台返回的内容不是有效的 JSON，未能读取模型列表。");
  }

  let models: DiscoveredModel[];
  try {
    if (draft.discoveryParser === "commandcode") {
      models = parseCommandCodeCatalog(payload, deps.commandCodeSnapshot);
    } else {
      models = parseModelList(payload, draft.protocol);
    }
  } catch {
    return failure("invalid_response", "平台返回的模型列表格式无法识别。");
  }

  const warnings: string[] = [];
  if (draft.auth.kind === "none" && models.length === 0) {
    warnings.push("平台没有返回可用的模型。");
  }
  const authUnsaved =
    draft.auth.kind === "apiKey" &&
    (draft.credential?.action === "set" || !draft.providerId);

  return {
    ok: true,
    models,
    warnings,
    ...(authUnsaved ? { authUnsaved: true } : {}),
  };
}

// Re-exported for tests/consumers that need to inspect parser hints without importing internals.
export { asRecord, stringList };
