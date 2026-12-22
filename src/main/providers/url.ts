import type {
  AppError,
  ProviderAuth,
  ProviderProtocol,
  Result,
} from "../../shared/contracts.js";

function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

function fail<T>(code: AppError["code"], message: string): Result<T> {
  return { ok: false, error: { code, message } };
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

export function normalizeBaseUrl(raw: string): Result<string> {
  const input = String(raw ?? "").trim();
  if (!input) return fail("invalid_url", "请填写接口地址。");
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return fail("invalid_url", "接口地址格式不正确。");
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return fail("invalid_url", "接口地址只支持 http 或 https。");
  }
  if (url.protocol === "http:" && !isLoopbackHost(url.hostname)) {
    return fail("invalid_url", "除本机地址外，接口必须使用 https。");
  }
  if (url.username || url.password) {
    return fail("invalid_url", "接口地址不能包含用户名或密码。");
  }
  if (url.search || url.hash) {
    return fail("invalid_url", "接口地址不能带查询参数或片段。");
  }

  const pathname = url.pathname.replace(/\/+$/, "");
  return ok(`${url.origin}${pathname}`);
}

function modelListUrlFrom(raw: string | undefined, base: string): Result<string> {
  if (!raw) return ok(base);
  const normalized = normalizeBaseUrl(raw);
  if (!normalized.ok) return normalized;
  return ok(normalized.value);
}

export function buildModelsUrl(input: {
  protocol: ProviderProtocol;
  baseUrl: string;
  modelListUrl?: string;
}): string {
  const base = input.baseUrl.replace(/\/+$/, "");
  if (input.modelListUrl?.trim()) return input.modelListUrl.trim().replace(/\/+$/, "");
  if (input.protocol === "anthropic") return `${base}/v1/models`;
  return /\/v1$/i.test(base) ? `${base}/models` : `${base}/v1/models`;
}

export function buildMessagesUrl(input: {
  protocol: ProviderProtocol;
  baseUrl: string;
}): string {
  const base = input.baseUrl.replace(/\/+$/, "");
  if (input.protocol === "anthropic") return `${base}/v1/messages`;
  return /\/v1$/i.test(base) ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
}

export function buildAuthHeaders(
  auth: ProviderAuth,
  apiKey: string | undefined,
): Record<string, string> {
  if (auth.kind === "none") return {};
  const key = apiKey?.trim();
  if (!key) return {};
  if (auth.style === "x-api-key") return { "x-api-key": key };
  return { authorization: `Bearer ${key}` };
}

export function validateModelListUrl(raw: string | undefined): Result<string | undefined> {
  if (!raw?.trim()) return ok(undefined);
  return modelListUrlFrom(raw, "");
}
