import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { GatewayRoute } from "../../src/shared/contracts.js";
import { createGatewayServer } from "../../src/gateway/server.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).reverse().map((cleanup) => cleanup().catch(() => undefined)));
});

async function fakeUpstream(
  handler: (req: IncomingMessage, body: any, res: ServerResponse) => void | Promise<void>,
) {
  const requests: Array<{ url: string; headers: IncomingMessage["headers"]; body: any }> = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString("utf8");
    let body: unknown = raw;
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      // leave raw text
    }
    requests.push({ url: req.url || "", headers: req.headers, body });
    await handler(req, body, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
  cleanups.push(close);
  return { base: `http://127.0.0.1:${port}`, requests, close };
}

async function startGateway(routes: GatewayRoute[]) {
  const gateway = createGatewayServer({ routes, host: "127.0.0.1", port: 0, log: () => {} });
  const address = await gateway.start();
  cleanups.push(() => gateway.close());
  return { gateway, base: `http://127.0.0.1:${address.port}` };
}

function route(overrides: Partial<GatewayRoute> = {}): GatewayRoute {
  return {
    routeName: "claude-opus-5",
    modelId: "upstream-model",
    protocol: "anthropic",
    upstream: {
      baseUrl: "https://upstream.example",
      auth: { kind: "apiKey", style: "bearer" },
      apiKey: "secret-ant",
    },
    ...overrides,
  };
}

function postMessages(base: string, body: Record<string, unknown>, signal?: AbortSignal) {
  return fetch(`${base}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
}

const SIMPLE_REQUEST = {
  model: "claude-opus-5",
  max_tokens: 64,
  messages: [{ role: "user", content: "hello" }],
};

describe("generic gateway", () => {
  it("returns an Anthropic-shaped 404 for unknown routes without calling upstream", async () => {
    const upstream = await fakeUpstream((_req, _body, res) => {
      res.end("{}");
    });
    const { base } = await startGateway([]);
    const response = await postMessages(base, SIMPLE_REQUEST);
    expect(response.status).toBe(404);
    const body = await response.json();
    expect(body.type).toBe("error");
    expect(body.error.type).toBe("not_found_error");
    expect(upstream.requests).toHaveLength(0);
  });

  it("proxies Anthropic-compatible JSON with bearer auth, normalized model and usage", async () => {
    const upstream = await fakeUpstream((_req, _body, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "msg_up",
          type: "message",
          role: "assistant",
          model: "claude-real",
          content: [{ type: "text", text: "from anthropic" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 5, output_tokens: 2 },
        }),
      );
    });
    const { gateway, base } = await startGateway([
      route({ modelId: "claude-real", upstream: { baseUrl: upstream.base, auth: { kind: "apiKey", style: "bearer" }, apiKey: "secret-ant" } }),
    ]);
    const response = await postMessages(base, {
      ...SIMPLE_REQUEST,
      messages: [
        { role: "developer", content: "rule" },
        { role: "user", content: "hello" },
      ],
    });
    expect(response.status).toBe(200);
    expect((await response.json()).content[0].text).toBe("from anthropic");
    expect(upstream.requests).toHaveLength(1);
    expect(upstream.requests[0]?.url).toBe("/v1/messages");
    expect(upstream.requests[0]?.headers.authorization).toBe("Bearer secret-ant");
    expect(upstream.requests[0]?.headers["anthropic-version"]).toBe("2023-06-01");
    expect(upstream.requests[0]?.body.model).toBe("claude-real");
    expect(upstream.requests[0]?.body.messages).toEqual([{ role: "user", content: "hello" }]);
    expect(upstream.requests[0]?.body.system).toEqual([{ type: "text", text: "rule" }]);
    const health = gateway.health();
    expect(health).toMatchObject({ ok: true, revision: 1, routeCount: 1 });
    expect(health.usage.requests).toBe(1);
    expect(health.usage.total).toEqual({ input_tokens: 5, output_tokens: 2, total_tokens: 7 });
    expect(JSON.stringify(health)).not.toContain("secret-ant");
  });

  it("streams Anthropic-compatible SSE with x-api-key and records usage", async () => {
    const upstream = await fakeUpstream((_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"claude-real","content":[],"usage":{"input_tokens":11,"output_tokens":0}}}\n\n',
      );
      res.write(
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}\n\n',
      );
      res.write('event: message_stop\ndata: {"type":"message_stop"}\n\n');
      res.end();
    });
    const { gateway, base } = await startGateway([
      route({
        modelId: "claude-real",
        upstream: { baseUrl: upstream.base, auth: { kind: "apiKey", style: "x-api-key" }, apiKey: "secret-x" },
      }),
    ]);
    const response = await postMessages(base, { ...SIMPLE_REQUEST, stream: true });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const text = await response.text();
    expect(text).toContain("event: message_start");
    expect(text).toContain('"text":"hi"');
    expect(text).toContain("message_stop");
    expect(upstream.requests[0]?.headers["x-api-key"]).toBe("secret-x");
    expect(upstream.requests[0]?.headers.authorization).toBeUndefined();
    expect(gateway.health().usage.requests).toBe(1);
  });

  it("converts OpenAI-compatible JSON both ways and handles keyless routes", async () => {
    const upstream = await fakeUpstream((_req, _body, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chatcmpl_1",
          model: "gpt-real",
          choices: [{ finish_reason: "stop", message: { role: "assistant", content: "from openai" } }],
          usage: { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 },
        }),
      );
    });
    const { gateway, base } = await startGateway([
      route({
        routeName: "claude-sonnet-5-5",
        modelId: "gpt-real",
        protocol: "openai",
        upstream: { baseUrl: `${upstream.base}/v1`, auth: { kind: "none" } },
      }),
    ]);
    const response = await postMessages(base, {
      ...SIMPLE_REQUEST,
      model: "claude-sonnet-5-5",
      messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.type).toBe("message");
    expect(body.model).toBe("claude-sonnet-5-5");
    expect(body.content).toEqual([{ type: "text", text: "from openai" }]);
    expect(body.stop_reason).toBe("end_turn");
    expect(upstream.requests[0]?.url).toBe("/v1/chat/completions");
    expect(upstream.requests[0]?.headers.authorization).toBeUndefined();
    expect(upstream.requests[0]?.body.model).toBe("gpt-real");
    expect(upstream.requests[0]?.body.messages).toEqual([{ role: "user", content: "hello" }]);
    expect(gateway.health().usage.requests).toBe(1);
  });

  it("streams translated OpenAI SSE back as Anthropic SSE events", async () => {
    const upstream = await fakeUpstream((_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const frames = [
        { choices: [{ delta: { reasoning_content: "plan" }, finish_reason: null }] },
        { choices: [{ delta: { content: "Hel" }, finish_reason: null }] },
        { choices: [{ delta: { content: "lo" }, finish_reason: "stop" }], usage: { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 } },
      ];
      for (const frame of frames) res.write(`data: ${JSON.stringify(frame)}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
    const { gateway, base } = await startGateway([
      route({
        modelId: "gpt-stream",
        protocol: "openai",
        capabilities: { vision: true },
        upstream: { baseUrl: `${upstream.base}/v1`, auth: { kind: "apiKey", style: "bearer" }, apiKey: "secret-gpt" },
      }),
    ]);
    const response = await postMessages(base, { ...SIMPLE_REQUEST, stream: true });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const text = await response.text();
    expect(text).toContain("event: message_start");
    expect(text).toContain("thinking_delta");
    expect(text).toContain("text_delta");
    expect(text).toContain("Hel");
    expect(text).toContain("lo");
    expect(text).toContain("message_stop");
    expect(text).toContain('"stop_reason":"end_turn"');
    expect(upstream.requests[0]?.headers.authorization).toBe("Bearer secret-gpt");
    expect(gateway.health().usage.requests).toBe(1);
    expect(gateway.health().usage.total.output_tokens).toBe(3);
  });

  it("replaces images only when the route marks vision false and uses model protocol overrides", async () => {
    const upstream = await fakeUpstream((_req, _body, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "ok" } }] }));
    });
    const { base } = await startGateway([
      route({
        routeName: "claude-haiku-5-5",
        modelId: "vision-off",
        protocol: "openai",
        capabilities: { vision: false },
        upstream: { baseUrl: upstream.base, auth: { kind: "none" } },
      }),
      route({
        routeName: "claude-opus-5",
        modelId: "vision-on",
        protocol: "openai",
        capabilities: { vision: true },
        upstream: { baseUrl: upstream.base, auth: { kind: "none" } },
      }),
    ]);
    const body = {
      max_tokens: 10,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "see" },
            { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
          ],
        },
      ],
    };
    const off = await postMessages(base, { ...body, model: "claude-haiku-5-5" });
    expect(off.status).toBe(200);
    await off.text();
    expect(JSON.stringify(upstream.requests[0]?.body.messages)).toContain("[image omitted");
    expect(JSON.stringify(upstream.requests[0]?.body.messages)).not.toContain("image_url");

    const on = await postMessages(base, { ...body, model: "claude-opus-5" });
    expect(on.status).toBe(200);
    await on.text();
    expect(upstream.requests[1]?.url).toBe("/v1/chat/completions");
    expect(JSON.stringify(upstream.requests[1]?.body.messages)).toContain("image_url");
  });

  it("relays sanitized upstream errors, preserves retry-after, and never echoes keys", async () => {
    const upstream = await fakeUpstream((_req, _body, res) => {
      res.writeHead(429, { "content-type": "application/json", "retry-after": "7" });
      res.end(JSON.stringify({ error: { message: "quota exceeded for key secret-gpt" } }));
    });
    const { base } = await startGateway([
      route({
        modelId: "rate-limited",
        protocol: "openai",
        upstream: { baseUrl: `${upstream.base}/v1`, auth: { kind: "apiKey", style: "bearer" }, apiKey: "secret-gpt" },
      }),
    ]);
    const response = await postMessages(base, SIMPLE_REQUEST);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("7");
    const text = await response.text();
    expect(text).not.toContain("secret-gpt");
    const payload = JSON.parse(text);
    expect(payload.type).toBe("error");
    expect(payload.error.type).toBe("rate_limit_error");
  });

  it("redacts provider keys from OpenAI streaming error events", async () => {
    const upstream = await fakeUpstream((_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"error":{"message":"bad key secret-stream-gpt"}}\n\n');
      res.end();
    });
    const { base } = await startGateway([
      route({
        modelId: "stream-error",
        protocol: "openai",
        upstream: { baseUrl: `${upstream.base}/v1`, auth: { kind: "apiKey", style: "bearer" }, apiKey: "secret-stream-gpt" },
      }),
    ]);
    const response = await postMessages(base, { ...SIMPLE_REQUEST, stream: true });
    const text = await response.text();
    expect(text).not.toContain("secret-stream-gpt");
    expect(text).toContain("api_error");
    expect(text).toContain("[redacted]");
  });

  it("redacts provider keys from Anthropic-compatible SSE error frames", async () => {
    const upstream = await fakeUpstream((_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('event: error\ndata: {"type":"error","error":{"type":"authentication_error","message":"invalid key secret-stream-ant"}}\n\n');
      res.end();
    });
    const { base } = await startGateway([
      route({
        modelId: "claude-real",
        protocol: "anthropic",
        upstream: { baseUrl: upstream.base, auth: { kind: "apiKey", style: "x-api-key" }, apiKey: "secret-stream-ant" },
      }),
    ]);
    const response = await postMessages(base, { ...SIMPLE_REQUEST, stream: true });
    const text = await response.text();
    expect(text).not.toContain("secret-stream-ant");
    expect(text).toContain("[redacted]");
    expect(text).toContain("authentication_error");
  });

  it("sends per-provider client headers and a stable derived session id per conversation", async () => {
    const upstream = await fakeUpstream((_req, _body, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chatcmpl-1",
          choices: [{ finish_reason: "stop", message: { role: "assistant", content: "ok" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    });
    const { base } = await startGateway([
      route({
        modelId: "go-model",
        protocol: "openai",
        upstream: {
          baseUrl: `${upstream.base}/v1`,
          auth: { kind: "none" },
          userAgent: "ModelHub/0.2.0",
          sessionHeader: "x-opencode-session",
        },
      }),
    ]);
    const first = { role: "user", content: "conversation alpha" };
    const first2 = { role: "user", content: "conversation beta" };
    for (const messages of [
      [first],
      [first, { role: "assistant", content: "ok" }, { role: "user", content: "follow up" }],
      [first2],
    ]) {
      const response = await postMessages(base, { ...SIMPLE_REQUEST, messages });
      expect(response.status).toBe(200);
      await response.text();
    }
    const h = upstream.requests.map((request) => request.headers);
    expect(h[0]?.["user-agent"]).toBe("ModelHub/0.2.0");
    const session = h[0]?.["x-opencode-session"];
    expect(typeof session).toBe("string");
    expect(String(session)).toMatch(/^ses_[a-f0-9]{32}$/);
    expect(h[1]?.["x-opencode-session"]).toBe(session);
    expect(h[2]?.["x-opencode-session"]).not.toBe(session);
  });

  it("reconfigures routes atomically by revision and handles malformed requests cleanly", async () => {
    const upstream = await fakeUpstream((_req, _body, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } }));
    });
    const { gateway, base } = await startGateway([]);
    expect((await postMessages(base, SIMPLE_REQUEST)).status).toBe(404);
    gateway.configure(2, [
      route({ modelId: "new-model", upstream: { baseUrl: upstream.base, auth: { kind: "none" } } }),
    ]);
    expect(gateway.health()).toMatchObject({ revision: 2, routeCount: 1 });
    const ok = await postMessages(base, SIMPLE_REQUEST);
    expect(ok.status).toBe(200);
    expect(upstream.requests[0]?.body.model).toBe("new-model");

    const bad = await fetch(`${base}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad json",
    });
    expect(bad.status).toBe(400);
    expect((await bad.json()).type).toBe("error");

    const missing = await fetch(`${base}/v1/messages`, { method: "POST", body: "{}" });
    expect(missing.status).toBe(400);
  });

  it("aborts upstream work when the client disconnects", async () => {
    let signalClosed: (() => void) | undefined;
    const closed = new Promise<void>((resolve) => {
      signalClosed = resolve;
    });
    const upstream = await fakeUpstream((req, _body, res) => {
      res.on("close", () => {
        if (!res.writableEnded) signalClosed?.();
      });
      // Also keep the socket from ending while gateway fetch is pending.
      req.socket.unref?.();
    });
    const { base } = await startGateway([
      route({ upstream: { baseUrl: upstream.base, auth: { kind: "none" } } }),
    ]);
    const controller = new AbortController();
    const pending = postMessages(base, SIMPLE_REQUEST, controller.signal).catch(() => "aborted");
    setTimeout(() => controller.abort(), 80);
    expect(await pending).toBe("aborted");
    await Promise.race([
      closed,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("upstream was not aborted")), 1500)),
    ]);
  });
});
