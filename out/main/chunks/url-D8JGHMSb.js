// src/main/providers/url.ts
function ok(value) {
	return {
		ok: true,
		value
	};
}
function fail(code, message) {
	return {
		ok: false,
		error: {
			code,
			message
		}
	};
}
function isLoopbackHost(hostname) {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
	return host === "localhost" || host === "127.0.0.1" || host === "::1";
}
function normalizeBaseUrl(raw) {
	const input = String(raw ?? "").trim();
	if (!input) return fail("invalid_url", "请填写接口地址。");
	let url;
	try {
		url = new URL(input);
	} catch {
		return fail("invalid_url", "接口地址格式不正确。");
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") return fail("invalid_url", "接口地址只支持 http 或 https。");
	if (url.protocol === "http:" && !isLoopbackHost(url.hostname)) return fail("invalid_url", "除本机地址外，接口必须使用 https。");
	if (url.username || url.password) return fail("invalid_url", "接口地址不能包含用户名或密码。");
	if (url.search || url.hash) return fail("invalid_url", "接口地址不能带查询参数或片段。");
	const pathname = url.pathname.replace(/\/+$/, "");
	return ok(`${url.origin}${pathname}`);
}
function modelListUrlFrom(raw, base) {
	if (!raw) return ok(base);
	const normalized = normalizeBaseUrl(raw);
	if (!normalized.ok) return normalized;
	return ok(normalized.value);
}
function buildModelsUrl(input) {
	const base = input.baseUrl.replace(/\/+$/, "");
	if (input.modelListUrl?.trim()) return input.modelListUrl.trim().replace(/\/+$/, "");
	if (input.protocol === "anthropic") return `${base}/v1/models`;
	return /\/v1$/i.test(base) ? `${base}/models` : `${base}/v1/models`;
}
function buildMessagesUrl(input) {
	const base = input.baseUrl.replace(/\/+$/, "");
	if (input.protocol === "anthropic") return `${base}/v1/messages`;
	return /\/v1$/i.test(base) ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
}
function buildAuthHeaders(auth, apiKey) {
	if (auth.kind === "none") return {};
	const key = apiKey?.trim();
	if (!key) return {};
	if (auth.style === "x-api-key") return { "x-api-key": key };
	return { authorization: `Bearer ${key}` };
}
function validateModelListUrl(raw) {
	if (!raw?.trim()) return ok(void 0);
	return modelListUrlFrom(raw, "");
}
export { validateModelListUrl as a, normalizeBaseUrl as i, buildMessagesUrl as n, buildModelsUrl as r, buildAuthHeaders as t };
