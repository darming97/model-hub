import crypto from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { GatewayRoute, UsageSummary } from "../shared/contracts.js";
import { buildAuthHeaders, buildMessagesUrl } from "../main/providers/url.js";
// @ts-expect-error legacy plain-JS helper has no declaration in this module's graph
import { createUsageTracker } from "../token-usage.mjs";
import {
  anthropicToChatRequest,
  chatResponseToAnthropic,
  normalizeAnthropicRequest,
  pipeAnthropicSse,
  streamChatAsAnthropic,
} from "./translate/translate.mjs";

const MAX_BODY_BYTES = 16 * 1024 * 1024;

export interface GatewayHealth {
  ok: boolean;
  revision: number;
  routeCount: number;
  usage: UsageSummary;
}

export interface GatewayServerOptions {
  routes?: GatewayRoute[];
  host?: string;
  port?: number;
  fetchImpl?: typeof fetch;
  log?: (message: string) => void;
}

export interface GatewayServer {
  start(): Promise<{ host: string; port: number }>;
  close(): Promise<void>;
  configure(revision: number, routes: GatewayRoute[]): void;
  health(): GatewayHealth;
  url(): string | undefined;
}

function anthropicError(type: string, message: string) {
  return { type: "error", error: { type, message } };
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  if (res.headersSent || res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": String(Buffer.byteLength(payload)),
    ...extraHeaders,
  });
  res.end(payload);
}

function errorTypeForStatus(status: number): string {
  switch (status) {
    case 400:
      return "invalid_request_error";
    case 401:
      return "authentication_error";
    case 403:
      return "permission_error";
    case 404:
      return "not_found_error";
    case 413:
      return "request_too_large";
    case 429:
      return "rate_limit_error";
    case 529:
      return "overloaded_error";
    default:
      return "api_error";
  }
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new Error("BODY_TOO_LARGE");
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function redactSecrets(text: string, secrets: Array<string | undefined>): string {
  let result = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 3) {
      result = result.split(secret).join("[redacted]");
    }
  }
  result = result.replace(/Bearer\s+[A-Za-z0-9._\-~+/=]+/gi, "Bearer [redacted]");
  result = result.replace(/\bsk-[A-Za-z0-9._\-]{6,}\b/g, "[redacted]");
  return result;
}

function upstreamErrorMessage(text: string): string {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const error = parsed.error as Record<string, unknown> | string | undefined;
    if (typeof error === "string" && error.trim()) return error.trim();
    if (error && typeof error === "object" && typeof error.message === "string") {
      return error.message.trim();
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) return parsed.message.trim();
    if (typeof parsed.detail === "string" && parsed.detail.trim()) return parsed.detail.trim();
  } catch {
    // Non-JSON error bodies are truncated and sanitized.
  }
  return text.trim().slice(0, 600) || "Upstream request failed";
}

function extractUsage(payload: unknown): unknown {
  if (!payload || typeof payload !== "object") return undefined;
  const record = payload as Record<string, unknown>;
  return record.usage ?? (record.message as Record<string, unknown> | undefined)?.usage;
}

function recordJsonUsage(route: GatewayRoute, tracker: { record: (usage: unknown, meta?: Record<string, unknown>) => unknown }, payload: unknown): void {
  tracker.record(extractUsage(payload), { model: route.modelId, route: route.routeName });
}

function isEventStreamResponse(response: Response): boolean {
  return (response.headers.get("content-type") || "").toLowerCase().includes("text/event-stream");
}

function derivedSessionId(routeName: string, payload: Record<string, unknown>): string {
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  let seed: string | undefined;
  for (const message of messages) {
    const record = message && typeof message === "object" ? (message as Record<string, unknown>) : undefined;
    if (record?.role === "user") {
      seed = JSON.stringify(record.content ?? record);
      break;
    }
  }
  if (!seed) seed = JSON.stringify(payload.system ?? payload.messages ?? "");
  const digest = crypto
    .createHash("sha256")
    .update(`${routeName}\n${seed ?? ""}`)
    .digest("hex")
    .slice(0, 32);
  return `ses_${digest}`;
}

export function createGatewayServer(options: GatewayServerOptions = {}): GatewayServer {
  const host = options.host ?? "127.0.0.1";
  const initialRoutes = options.routes ?? [];
  let revision = initialRoutes.length ? 1 : 0;
  let routes = new Map<string, GatewayRoute>(initialRoutes.map((route) => [route.routeName, route]));
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? (() => {});
  const usageTracker = createUsageTracker({ label: "Model Hub" });
  const controllers = new Set<AbortController>();
  let server: http.Server | undefined;
  let address: { host: string; port: number } | undefined;
  let closing = false;

  function health(): GatewayHealth {
    return {
      ok: true,
      revision,
      routeCount: routes.size,
      usage: usageTracker.snapshot() as UsageSummary,
    };
  }

  function configure(nextRevision: number, nextRoutes: GatewayRoute[]): void {
    routes = new Map(nextRoutes.map((route) => [route.routeName, route]));
    revision = nextRevision;
    log(`routes configured: revision=${revision} routes=${routes.size}`);
  }

  async function fetchUpstream(
    route: GatewayRoute,
    url: string,
    init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
  ): Promise<Response> {
    return fetchImpl(url, init);
  }

  async function relayUpstreamFailure(
    res: ServerResponse,
    route: GatewayRoute,
    upstream: Response,
  ): Promise<void> {
    const raw = await upstream.text().catch(() => "");
    const secretList = [route.upstream.apiKey];
    const safeMessage = redactSecrets(upstreamErrorMessage(raw), secretList);
    const headers: Record<string, string> = {};
    const retryAfter = upstream.headers.get("retry-after");
    if (retryAfter) headers["retry-after"] = retryAfter;
    sendJson(
      res,
      upstream.status,
      anthropicError(errorTypeForStatus(upstream.status), safeMessage),
      headers,
    );
  }

  async function handleMessages(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let rawBody: string;
    try {
      rawBody = await readBody(req);
    } catch (error) {
      const tooLarge = error instanceof Error && error.message === "BODY_TOO_LARGE";
      sendJson(
        res,
        tooLarge ? 413 : 400,
        anthropicError(tooLarge ? "request_too_large" : "invalid_request_error", tooLarge ? "Request body is too large." : "Could not read request body."),
      );
      return;
    }

    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawBody) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
      payload = parsed as Record<string, unknown>;
    } catch {
      sendJson(res, 400, anthropicError("invalid_request_error", "Request body must be a JSON object."));
      return;
    }

    if (typeof payload.model !== "string" || !payload.model.trim()) {
      sendJson(res, 400, anthropicError("invalid_request_error", "model is required."));
      return;
    }
    if (!Array.isArray(payload.messages)) {
      sendJson(res, 400, anthropicError("invalid_request_error", "messages must be an array."));
      return;
    }

    const route = routes.get(payload.model);
    if (!route) {
      sendJson(res, 404, anthropicError("not_found_error", `No model route is configured for ${payload.model}.`));
      return;
    }

    const wantsStream = payload.stream === true;
    const controller = new AbortController();
    controllers.add(controller);
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on("close", onClose);

    const ctx = {
      routeModel: route.routeName,
      upstreamModel: route.modelId,
      usageTracker,
      sanitize: (text: string) => redactSecrets(text, [route.upstream.apiKey]),
    };

    try {
      const url = buildMessagesUrl({ protocol: route.protocol, baseUrl: route.upstream.baseUrl });
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: wantsStream ? "text/event-stream" : "application/json",
        "user-agent": route.upstream.userAgent || "ModelHub/0.2.0",
        ...buildAuthHeaders(route.upstream.auth, route.upstream.apiKey),
      };
      if (route.upstream.sessionHeader) {
        const headerName = route.upstream.sessionHeader.toLowerCase();
        const inbound = req.headers[headerName];
        const provided = Array.isArray(inbound) ? inbound[0] : inbound;
        headers[headerName] =
          typeof provided === "string" && provided.trim()
            ? provided.trim()
            : derivedSessionId(route.routeName, payload);
      }
      if (route.protocol === "anthropic") {
        headers["anthropic-version"] =
          typeof req.headers["anthropic-version"] === "string" && req.headers["anthropic-version"].trim()
            ? req.headers["anthropic-version"]
            : "2023-06-01";
        if (typeof req.headers["anthropic-beta"] === "string" && req.headers["anthropic-beta"]) {
          headers["anthropic-beta"] = req.headers["anthropic-beta"];
        }
      }

      let upstreamBody: string;
      if (route.protocol === "anthropic") {
        const normalized = normalizeAnthropicRequest(payload, (message: string) => log(message));
        upstreamBody = JSON.stringify({ ...normalized, model: route.modelId });
      } else {
        const vision = route.capabilities?.vision !== false;
        const chat = anthropicToChatRequest(payload, route.modelId, {
          vision,
          log,
        });
        upstreamBody = JSON.stringify(chat);
      }

      let upstream: Response;
      try {
        upstream = await fetchUpstream(route, url, {
          method: "POST",
          headers,
          body: upstreamBody,
          signal: controller.signal,
        });
      } catch {
        if (!controller.signal.aborted && !res.writableEnded) {
          sendJson(res, 502, anthropicError("api_error", "Could not reach the configured model provider."));
        }
        return;
      }

      if (!upstream.ok) {
        await relayUpstreamFailure(res, route, upstream);
        return;
      }

      if (route.protocol === "anthropic") {
        if (wantsStream && isEventStreamResponse(upstream)) {
          res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
          });
          await pipeAnthropicSse(upstream.body, res, ctx);
          return;
        }
        const text = await upstream.text();
        let parsed: unknown;
        try {
          parsed = text ? JSON.parse(text) : undefined;
        } catch {
          parsed = undefined;
        }
        if (parsed !== undefined) recordJsonUsage(route, usageTracker, parsed);
        if (!res.writableEnded) {
          res.writeHead(upstream.status, {
            "content-type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
            "cache-control": "no-store",
          });
          res.end(text);
        }
        return;
      }

      // OpenAI-compatible route
      if (wantsStream) {
        if (!upstream.body) {
          sendJson(res, 502, anthropicError("api_error", "Upstream returned an empty stream."));
          return;
        }
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        });
        await streamChatAsAnthropic(upstream.body, res, ctx);
        return;
      }

      const text = await upstream.text();
      let parsed: any;
      try {
        parsed = text ? JSON.parse(text) : undefined;
      } catch {
        parsed = undefined;
      }
      if (!parsed || typeof parsed !== "object") {
        sendJson(res, 502, anthropicError("api_error", "Upstream returned an unreadable response."));
        return;
      }
      recordJsonUsage(route, usageTracker, parsed);
      sendJson(res, 200, chatResponseToAnthropic(parsed, { model: route.routeName }));
    } finally {
      res.off("close", onClose);
      controllers.delete(controller);
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url || "/", `http://${req.headers.host || host}`);
    if (req.method === "GET" && url.pathname === "/health") {
      sendJson(res, 200, health());
      return;
    }
    if (req.method === "GET" && url.pathname === "/v1/models") {
      sendJson(res, 200, {
        data: [...routes.values()].map((route) => ({ id: route.routeName, type: "model" })),
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/v1/messages") {
      await handleMessages(req, res);
      return;
    }
    sendJson(res, 404, anthropicError("not_found_error", "Not found."));
  }

  return {
    async start() {
      if (server && address) return address;
      if (closing) throw new Error("Gateway is closing");
      server = http.createServer((req, res) => {
        void handle(req, res).catch((error) => {
          log(`request handling error: ${error instanceof Error ? error.message : String(error)}`);
          if (!res.headersSent && !res.writableEnded) {
            sendJson(res, 500, anthropicError("api_error", "Internal gateway error."));
          } else if (!res.writableEnded) {
            res.end();
          }
        });
      });
      await new Promise<void>((resolve, reject) => {
        server!.once("error", reject);
        server!.listen(options.port ?? 8787, host, () => {
          server!.off("error", reject);
          resolve();
        });
      });
      const info = server.address() as AddressInfo;
      address = { host, port: info.port };
      log(`gateway listening on http://${address.host}:${address.port}`);
      return address;
    },
    async close() {
      closing = true;
      for (const controller of controllers) controller.abort();
      controllers.clear();
      if (!server) return;
      await new Promise<void>((resolve) => {
        server!.closeAllConnections?.();
        server!.close(() => resolve());
      });
      server = undefined;
      address = undefined;
      closing = false;
    },
    configure,
    health,
    url() {
      return address ? `http://${address.host}:${address.port}` : undefined;
    },
  };
}
