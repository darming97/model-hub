import assert from "node:assert/strict";
import { test } from "node:test";
import {
  anthropicToChatRequest,
  chatResponseToAnthropic,
  createCommandCodeGateway,
  normalizeAnthropicRequest,
} from "../src/commandcode-gateway.mjs";

const BASE_ENV = {
  COMMANDCODE_API_KEY: "cc-test-key",
  COMMANDCODE_BASE_URL: "https://upstream.test/provider",
  COMMANDCODE_GATEWAY_HOST: "127.0.0.1",
  COMMANDCODE_GATEWAY_PORT: "0",
  CLAUDE_ROUTE_MODEL: "claude-sonnet-4-5",
  COMMANDCODE_MODEL: "",
  COMMANDCODE_TIMEOUT_MS: "5000",
  COMMANDCODE_CONNECT_TIMEOUT_MS: "2000",
};

const NOOP_USAGE_TRACKER = {
  record() {},
  snapshot() {
    return {
      started_at: "1970-01-01T00:00:00.000Z",
      requests: 0,
      total: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
      last: null,
    };
  },
};

function jsonResponse(body, init = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status || 200,
    headers: { "content-type": "application/json", ...(init.headers || {}) },
  });
}

function sseResponse(frames, init = {}) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: init.status || 200,
    headers: { "content-type": "text/event-stream", ...(init.headers || {}) },
  });
}

async function startGateway({ env = {}, fetchImpl, usageTracker = NOOP_USAGE_TRACKER } = {}) {
  const calls = [];
  const gateway = createCommandCodeGateway({
    env: { ...BASE_ENV, ...env },
    authFile: "/nonexistent/commandcode.json",
    deepseekAuthFile: "/nonexistent/deepseek.json",
    log: () => {},
    usageTracker,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      return fetchImpl(String(url), init);
    },
  });
  const address = await gateway.start();
  const base = `http://127.0.0.1:${address.port}`;
  return {
    gateway,
    base,
    calls,
    close: () => gateway.close(),
  };
}

async function postMessages(base, body) {
  return fetch(`${base}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const CLAUDE_OK = {
  id: "msg_upstream_1",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-5-5",
  content: [{ type: "text", text: "hi from upstream" }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 7, output_tokens: 3 },
};

test("health reports the commandcode source without leaking the key", async () => {
  const ctx = await startGateway({ fetchImpl: async () => jsonResponse({ data: [] }) });
  try {
    const response = await fetch(`${ctx.base}/health`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.source, "commandcode");
    assert.equal(body.hasAuth, true);
    assert.ok(body.usage);
    assert.ok(!JSON.stringify(body).includes("cc-test-key"));
  } finally {
    await ctx.close();
  }
});

test("missing credential returns authentication_error, not a hang", async () => {
  const ctx = await startGateway({
    env: { COMMANDCODE_API_KEY: "" },
    fetchImpl: async () => jsonResponse({}),
  });
  try {
    const response = await postMessages(ctx.base, {
      model: "claude-sonnet-4-5",
      max_tokens: 16,
      messages: [{ role: "user", content: "hello" }],
    });
    const body = await response.json();
    assert.equal(response.status, 401);
    assert.equal(body.error.type, "authentication_error");
  } finally {
    await ctx.close();
  }
});

test("/v1/models maps the live catalog and caches it", async () => {
  let catalogCalls = 0;
  const ctx = await startGateway({
    fetchImpl: async (url) => {
      if (url.endsWith("/v1/models")) {
        catalogCalls += 1;
        return jsonResponse({
          object: "list",
          data: [
            {
              id: "claude-sonnet-5-5",
              name: "Claude Sonnet 5.5",
              context_length: 1000000,
              supported_endpoints: ["/messages"],
            },
            {
              id: "google/gemini-4-argon",
              name: "Gemini 4 Argon",
              context_length: 1000000,
              supported_endpoints: ["/chat/completions", "/responses"],
            },
          ],
        });
      }
      throw new Error(`unexpected URL ${url}`);
    },
  });
  try {
    const first = await fetch(`${ctx.base}/v1/models`);
    const body = await first.json();
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("x-claude-desktop-shim-catalog"), "live");
    assert.equal(body.data.length, 2);
    assert.equal(body.data[0].type, "model");
    assert.equal(body.data[1].vision, true);
    assert.equal(body.data[1].vendor, "google");

    const second = await fetch(`${ctx.base}/v1/models`);
    await second.json();
    assert.equal(catalogCalls, 1, "catalog should be served from the cache");
  } finally {
    await ctx.close();
  }
});

test("/v1/models falls back to the 94-model snapshot when the catalog is unreachable", async () => {
  const ctx = await startGateway({
    fetchImpl: async () => {
      throw new Error("network down");
    },
  });
  try {
    const response = await fetch(`${ctx.base}/v1/models`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-claude-desktop-shim-catalog"), "snapshot");
    assert.equal(body.data.length, 94);
  } finally {
    await ctx.close();
  }
});

test("DeepSeek model ids route to the DeepSeek upstream with their own key", async () => {
  const calls = [];
  const ctx = await startGateway({
    env: {
      DEEPSEEK_API_KEY: "ds-test-key",
      DEEPSEEK_BASE_URL: "https://deepseek.test/anthropic",
    },
    fetchImpl: async (url, init) => {
      const target = String(url);
      calls.push({ url: target, init });
      if (target === "https://deepseek.test/anthropic/v1/messages") {
        return jsonResponse({ ...CLAUDE_OK, model: "deepseek-flash" });
      }
      if (target === "https://upstream.test/provider/v1/models") {
        return jsonResponse({ object: "list", data: [] });
      }
      throw new Error(`unexpected upstream ${target}`);
    },
  });
  try {
    const response = await postMessages(ctx.base, {
      model: "deepseek-flash",
      max_tokens: 32,
      messages: [{ role: "user", content: "hello" }],
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.content[0].text, "hi from upstream");
    assert.equal(
      response.headers.get("x-claude-desktop-shim-provider"),
      "deepseek",
    );

    const upstreamCall = calls.find((call) => call.url.includes("deepseek.test"));
    assert.ok(upstreamCall, "request should go to the DeepSeek upstream");
    assert.equal(upstreamCall.init.headers.authorization, "Bearer ds-test-key");
    assert.equal(JSON.parse(upstreamCall.init.body).model, "deepseek-flash");

    const models = await (await fetch(`${ctx.base}/v1/models`)).json();
    const ids = models.data.map((model) => model.id);
    assert.equal(models.data.length, 96, "94 snapshot models + 2 DeepSeek models");
    assert.ok(ids.includes("deepseek-flash"));
    assert.ok(ids.includes("deepseek-v4-pro"));
    assert.equal(
      models.data.find((model) => model.id === "deepseek-flash").vendor,
      "DeepSeek",
    );
  } finally {
    await ctx.close();
  }
});

test("DeepSeek models need a key before they are advertised", async () => {
  const ctx = await startGateway({
    env: { DEEPSEEK_API_KEY: "" },
    fetchImpl: async () => {
      throw new Error("network down");
    },
  });
  try {
    const models = await (await fetch(`${ctx.base}/v1/models`)).json();
    assert.equal(models.data.length, 94);
    assert.ok(!models.data.some((model) => model.id.startsWith("deepseek-")));

    const response = await postMessages(ctx.base, {
      model: "deepseek-flash",
      max_tokens: 16,
      messages: [{ role: "user", content: "hello" }],
    });
    const body = await response.json();
    assert.equal(response.status, 401);
    assert.equal(body.error.type, "authentication_error");
  } finally {
    await ctx.close();
  }
});

test("Claude route proxies to the Anthropic messages endpoint unchanged", async () => {
  const ctx = await startGateway({
    fetchImpl: async (url) => {
      assert.ok(url.endsWith("/v1/messages"), `unexpected upstream ${url}`);
      return jsonResponse(CLAUDE_OK);
    },
  });
  try {
    const response = await postMessages(ctx.base, {
      model: "claude-sonnet-4-5",
      max_tokens: 32,
      messages: [{ role: "user", content: "hello" }],
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.type, "message");
    assert.equal(body.stop_reason, "end_turn");

    const upstreamBody = JSON.parse(ctx.calls[0].init.body);
    assert.equal(upstreamBody.model, "claude-sonnet-5-5");
    assert.equal(ctx.calls[0].init.headers["anthropic-version"], "2023-06-01");
    assert.equal(ctx.calls[0].init.headers.authorization, "Bearer cc-test-key");
  } finally {
    await ctx.close();
  }
});

test("non-Claude model translates to chat/completions and back", async () => {
  const ctx = await startGateway({
    env: { COMMANDCODE_MODEL: "deepseek/deepseek-v4.1-flash" },
    fetchImpl: async (url) => {
      assert.ok(url.endsWith("/v1/chat/completions"), `unexpected upstream ${url}`);
      return jsonResponse({
        id: "chatcmpl_1",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: "hello from deepseek",
              reasoning_content: "the user greeted me",
            },
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: 11,
          completion_tokens: 4,
          prompt_tokens_details: { cached_tokens: 6 },
        },
      });
    },
  });
  try {
    const response = await postMessages(ctx.base, {
      model: "claude-sonnet-4-5",
      max_tokens: 32,
      messages: [{ role: "user", content: "hello" }],
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.type, "message");
    assert.equal(body.stop_reason, "end_turn");
    assert.deepEqual(body.content[0], {
      type: "thinking",
      thinking: "the user greeted me",
      signature: "",
    });
    assert.deepEqual(body.content[1], { type: "text", text: "hello from deepseek" });
    assert.equal(body.usage.input_tokens, 11);
    assert.equal(body.usage.output_tokens, 4);
    assert.equal(body.usage.cache_read_input_tokens, 6);

    const upstreamBody = JSON.parse(ctx.calls[0].init.body);
    assert.equal(upstreamBody.model, "deepseek/deepseek-v4.1-flash");
    assert.deepEqual(upstreamBody.messages, [{ role: "user", content: "hello" }]);
  } finally {
    await ctx.close();
  }
});

test("tool_use round trip keeps call ids aligned", async () => {
  let turn = 0;
  const ctx = await startGateway({
    env: { COMMANDCODE_MODEL: "deepseek/deepseek-v4.1-flash" },
    fetchImpl: async (url) => {
      assert.ok(url.endsWith("/v1/chat/completions"));
      turn += 1;
      if (turn === 1) {
        return jsonResponse({
          id: "chatcmpl_tool",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: "",
                tool_calls: [
                  {
                    id: "call_weather_1",
                    type: "function",
                    function: {
                      name: "get_weather",
                      arguments: '{"city":"Shanghai"}',
                    },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
          usage: { prompt_tokens: 20, completion_tokens: 8 },
        });
      }
      return jsonResponse({
        id: "chatcmpl_final",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "Shanghai is sunny, 25C." },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 40, completion_tokens: 10 },
      });
    },
  });

  try {
    const tools = [
      {
        name: "get_weather",
        description: "Get the weather for a city",
        input_schema: {
          type: "object",
          properties: { city: { type: "string" } },
          required: ["city"],
        },
      },
    ];

    const first = await postMessages(ctx.base, {
      model: "claude-sonnet-4-5",
      max_tokens: 64,
      tools,
      messages: [{ role: "user", content: "weather in Shanghai?" }],
    });
    const firstBody = await first.json();
    assert.equal(firstBody.stop_reason, "tool_use");
    const toolUse = firstBody.content.find((block) => block.type === "tool_use");
    assert.equal(toolUse.id, "call_weather_1");
    assert.deepEqual(toolUse.input, { city: "Shanghai" });

    const firstUpstream = JSON.parse(ctx.calls[0].init.body);
    assert.equal(firstUpstream.tools[0].function.name, "get_weather");
    assert.deepEqual(firstUpstream.tools[0].function.parameters, tools[0].input_schema);

    const second = await postMessages(ctx.base, {
      model: "claude-sonnet-4-5",
      max_tokens: 64,
      tools,
      messages: [
        { role: "user", content: "weather in Shanghai?" },
        {
          role: "assistant",
          content: [
            { type: "text", text: "" },
            {
              type: "tool_use",
              id: "call_weather_1",
              name: "get_weather",
              input: { city: "Shanghai" },
            },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "call_weather_1",
              content: "sunny, 25C",
            },
          ],
        },
      ],
    });
    const secondBody = await second.json();
    assert.equal(secondBody.stop_reason, "end_turn");
    assert.equal(secondBody.content[0].text, "Shanghai is sunny, 25C.");

    const secondUpstream = JSON.parse(ctx.calls[1].init.body);
    const toolMessage = secondUpstream.messages.find((message) => message.role === "tool");
    assert.equal(toolMessage.tool_call_id, "call_weather_1");
    assert.equal(toolMessage.content, "sunny, 25C");
    const assistantMessage = secondUpstream.messages.find(
      (message) => message.role === "assistant",
    );
    assert.equal(assistantMessage.tool_calls[0].id, "call_weather_1");
    assert.equal(assistantMessage.tool_calls[0].function.name, "get_weather");
  } finally {
    await ctx.close();
  }
});

test("streaming chat deltas become Anthropic SSE", async () => {
  const frames = [
    'data: {"id":"chatcmpl_s","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\n\n',
    'data: {"id":"chatcmpl_s","choices":[{"index":0,"delta":{"content":"Hel"},"finish_reason":null}]}\n\n',
    'data: {"id":"chatcmpl_s","choices":[{"index":0,"delta":{"content":"lo"},"finish_reason":null}]}\n\n',
    'data: {"id":"chatcmpl_s","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2}}\n\n',
    "data: [DONE]\n\n",
  ];
  const ctx = await startGateway({
    env: { COMMANDCODE_MODEL: "deepseek/deepseek-v4.1-flash" },
    fetchImpl: async () => sseResponse(frames),
  });
  try {
    const response = await postMessages(ctx.base, {
      model: "claude-sonnet-4-5",
      max_tokens: 32,
      stream: true,
      messages: [{ role: "user", content: "hello" }],
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/event-stream/);
    const text = await response.text();
    assert.ok(text.includes("event: message_start"));
    assert.ok(text.includes('"type":"text_delta","text":"Hel"'));
    assert.ok(text.includes('"type":"text_delta","text":"lo"'));
    assert.ok(text.includes("event: message_delta"));
    assert.ok(text.includes('"stop_reason":"end_turn"'));
    assert.ok(text.includes("event: message_stop"));

    const upstreamBody = JSON.parse(ctx.calls[0].init.body);
    assert.equal(upstreamBody.stream, true);
    assert.deepEqual(upstreamBody.stream_options, { include_usage: true });
  } finally {
    await ctx.close();
  }
});

test("streaming tool call deltas open a tool_use block", async () => {
  const frames = [
    'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"get_weather","arguments":""}}]},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"city\\":"}}]},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"Shanghai\\"}"}}]},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
    "data: [DONE]\n\n",
  ];
  const ctx = await startGateway({
    env: { COMMANDCODE_MODEL: "deepseek/deepseek-v4.1-flash" },
    fetchImpl: async () => sseResponse(frames),
  });
  try {
    const response = await postMessages(ctx.base, {
      model: "claude-sonnet-4-5",
      max_tokens: 64,
      stream: true,
      messages: [{ role: "user", content: "weather?" }],
    });
    const text = await response.text();
    assert.ok(text.includes('"type":"tool_use","id":"call_1"'));
    assert.ok(text.includes('"name":"get_weather"'));
    assert.ok(text.includes('"type":"input_json_delta"'));
    assert.ok(text.includes('"stop_reason":"tool_use"'));
  } finally {
    await ctx.close();
  }
});

test("Anthropic SSE passes through byte-for-byte", async () => {
  const rawFrames = [
    "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_1\",\"type\":\"message\",\"role\":\"assistant\",\"content\":[],\"usage\":{\"input_tokens\":9,\"output_tokens\":0}}}\n\n",
    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"hello\"}}\n\n",
    "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
    "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":2}}\n\n",
    "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
  ];
  const ctx = await startGateway({
    fetchImpl: async () => sseResponse(rawFrames),
  });
  try {
    const response = await postMessages(ctx.base, {
      model: "claude-sonnet-4-5",
      max_tokens: 32,
      stream: true,
      messages: [{ role: "user", content: "hello" }],
    });
    const text = await response.text();
    assert.equal(text, rawFrames.join(""));
  } finally {
    await ctx.close();
  }
});

test("upstream errors map to Anthropic error types", async () => {
  const cases = [
    { status: 401, type: "authentication_error", headers: {} },
    {
      status: 429,
      type: "rate_limit_error",
      headers: { "retry-after": "7" },
    },
    {
      status: 400,
      type: "invalid_request_error",
      headers: {},
      body: '{"type":"error","error":{"type":"invalid_request_error","message":"Model \\"x\\" is not supported on this endpoint."}}',
    },
  ];

  for (const item of cases) {
    const ctx = await startGateway({
      env: { COMMANDCODE_MODEL: "deepseek/deepseek-v4.1-flash" },
      fetchImpl: async () =>
        new Response(item.body || JSON.stringify({ error: { message: "nope" } }), {
          status: item.status,
          headers: { "content-type": "application/json", ...item.headers },
        }),
    });
    try {
      const response = await postMessages(ctx.base, {
        model: "claude-sonnet-4-5",
        max_tokens: 8,
        messages: [{ role: "user", content: "hi" }],
      });
      const body = await response.json();
      assert.equal(response.status, item.status);
      assert.equal(body.error.type, item.type);
      if (item.status === 429) {
        assert.equal(response.headers.get("retry-after"), "7");
      }
      if (item.status === 400) {
        assert.match(body.error.message, /not supported on this endpoint/);
      }
    } finally {
      await ctx.close();
    }
  }
});

test("images pass to vision models and degrade for text-only models", async () => {
  const image = {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" },
  };

  const visionCtx = await startGateway({
    env: { COMMANDCODE_MODEL: "google/gemini-4-argon" },
    fetchImpl: async () =>
      jsonResponse({
        choices: [
          { index: 0, message: { role: "assistant", content: "a dot" }, finish_reason: "stop" },
        ],
      }),
  });
  try {
    await postMessages(visionCtx.base, {
      model: "claude-sonnet-4-5",
      max_tokens: 16,
      messages: [{ role: "user", content: [image, { type: "text", text: "what is this?" }] }],
    });
    const body = JSON.parse(visionCtx.calls[0].init.body);
    const userMessage = body.messages.at(-1);
    assert.ok(Array.isArray(userMessage.content));
    assert.ok(userMessage.content.some((part) => part.type === "image_url"));
  } finally {
    await visionCtx.close();
  }

  const textCtx = await startGateway({
    env: { COMMANDCODE_MODEL: "deepseek/deepseek-v4-pro" },
    fetchImpl: async () =>
      jsonResponse({
        choices: [
          { index: 0, message: { role: "assistant", content: "no image" }, finish_reason: "stop" },
        ],
      }),
  });
  try {
    const response = await postMessages(textCtx.base, {
      model: "claude-sonnet-4-5",
      max_tokens: 16,
      messages: [{ role: "user", content: [image, { type: "text", text: "what is this?" }] }],
    });
    assert.equal(response.status, 200);
    const body = JSON.parse(textCtx.calls[0].init.body);
    const flattened = JSON.stringify(body.messages);
    assert.ok(!flattened.includes("image_url"));
    assert.ok(flattened.includes("does not declare vision input support"));
  } finally {
    await textCtx.close();
  }
});

test("pure conversion helpers cover stop reasons and usage", () => {
  const request = anthropicToChatRequest(
    {
      system: [{ type: "text", text: "be brief" }],
      max_tokens: 10,
      messages: [{ role: "user", content: "hi" }],
      tools: [
        {
          name: "ping",
          input_schema: { type: "object", properties: {} },
        },
      ],
      tool_choice: { type: "any" },
    },
    "deepseek/deepseek-v4.1-flash",
  );
  assert.equal(request.messages[0].role, "system");
  assert.equal(request.messages[0].content, "be brief");
  assert.equal(request.tool_choice, "required");
  assert.equal(request.tools[0].function.name, "ping");

  const response = chatResponseToAnthropic(
    {
      id: "x",
      choices: [
        {
          message: { role: "assistant", content: null },
          finish_reason: "length",
        },
      ],
      usage: { prompt_tokens: 2, completion_tokens: 3 },
    },
    { model: "claude-sonnet-4-5" },
  );
  assert.equal(response.stop_reason, "max_tokens");
  assert.deepEqual(response.content, [{ type: "text", text: "" }]);
});

test("system turns in the history are hoisted into the top-level system prompt", () => {
  const payload = {
    model: "claude-sonnet-4-5",
    system: "base system",
    messages: [
      { role: "user", content: "hi" },
      { role: "system", content: "be brief" },
      { role: "assistant", content: "hello" },
    ],
  };
  const normalized = normalizeAnthropicRequest(payload);
  assert.deepEqual(
    normalized.messages.map((message) => message.role),
    ["user", "assistant"],
  );
  assert.deepEqual(normalized.system, [
    { type: "text", text: "base system" },
    { type: "text", text: "be brief" },
  ]);
  // The original payload must not be mutated.
  assert.equal(payload.messages.length, 3);
  assert.equal(payload.system, "base system");
});

test("consecutive same-role turns are merged and unknown roles become user", () => {
  const normalized = normalizeAnthropicRequest({
    messages: [
      { role: "user", content: "one" },
      { role: "user", content: "two" },
      { role: "tool", content: "three" },
    ],
    system: undefined,
  });
  assert.equal(normalized.messages.length, 1);
  assert.equal(normalized.messages[0].role, "user");
  assert.deepEqual(normalized.messages[0].content, [
    { type: "text", text: "one" },
    { type: "text", text: "two" },
    { type: "text", text: "three" },
  ]);
  assert.equal(normalized.system, undefined);
});

test("a clean payload is passed through untouched", () => {
  const payload = {
    model: "claude-sonnet-4-5",
    messages: [
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
    ],
  };
  assert.equal(normalizeAnthropicRequest(payload), payload);
});

test("a system role in the history is not forwarded to a strict upstream", async () => {
  const seen = [];
  const ctx = await startGateway({
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      seen.push(body);
      const roles = body.messages.map((message) => message.role);
      if (roles.some((role) => role !== "user" && role !== "assistant")) {
        return jsonResponse(
          {
            type: "error",
            error: {
              type: "invalid_request_error",
              message: "Invalid discriminator value. Expected 'user' | 'assistant' at messages.1.role",
            },
          },
          { status: 400 },
        );
      }
      return jsonResponse(CLAUDE_OK);
    },
  });
  try {
    const response = await postMessages(ctx.base, {
      model: "claude-sonnet-4-5",
      max_tokens: 32,
      system: "base",
      messages: [
        { role: "user", content: "hi" },
        { role: "system", content: "be nasty" },
      ],
    });
    assert.equal(response.status, 200);
    assert.equal(seen[0].messages.length, 1);
    assert.equal(seen[0].messages[0].role, "user");
    assert.deepEqual(seen[0].system, [
      { type: "text", text: "base" },
      { type: "text", text: "be nasty" },
    ]);
  } finally {
    await ctx.close();
  }
});

test("a plan-gated model falls back to the default upstream model", async () => {
  const attempted = [];
  const ctx = await startGateway({
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      attempted.push(body.model);
      if (body.model === "claude-opus-5") {
        return jsonResponse(
          {
            type: "error",
            error: {
              type: "permission_error",
              message:
                "MODEL_NOT_IN_PLAN: Claude Opus 5 available in Provider and above plans",
            },
          },
          { status: 403 },
        );
      }
      return jsonResponse(CLAUDE_OK);
    },
  });
  try {
    const response = await postMessages(ctx.base, {
      model: "claude-opus-5",
      max_tokens: 32,
      messages: [{ role: "user", content: "hello" }],
    });
    assert.equal(response.status, 200);
    assert.equal(
      response.headers.get("x-claude-desktop-shim-fallback"),
      "claude-opus-5",
    );
    assert.deepEqual(attempted, ["claude-opus-5", "claude-sonnet-5-5"]);
  } finally {
    await ctx.close();
  }
});

test("a model alias is resolved to its real upstream model", async () => {
  const seen = [];
  const ctx = await startGateway({
    env: { COMMANDCODE_MODEL_ALIASES: '{"claude-opus-5":"gpt-5.5"}' },
    fetchImpl: async (url, init) => {
      seen.push(JSON.parse(init.body).model);
      return jsonResponse(CLAUDE_OK);
    },
  });
  try {
    const response = await postMessages(ctx.base, {
      model: "claude-opus-5",
      max_tokens: 16,
      messages: [{ role: "user", content: "hello" }],
    });
    assert.equal(response.status, 200);
    assert.deepEqual(seen, ["gpt-5.5"]);
  } finally {
    await ctx.close();
  }
});

test("an alias can point a picker entry at the DeepSeek upstream", async () => {
  const urls = [];
  const ctx = await startGateway({
    env: {
      DEEPSEEK_API_KEY: "ds-test-key",
      DEEPSEEK_BASE_URL: "https://deepseek.test/anthropic",
      COMMANDCODE_MODEL_ALIASES: '{"claude-haiku-4-5":"deepseek-flash"}',
    },
    fetchImpl: async (url) => {
      urls.push(String(url));
      if (String(url).startsWith("https://deepseek.test")) {
        return jsonResponse(CLAUDE_OK);
      }
      throw new Error(`unexpected upstream ${url}`);
    },
  });
  try {
    const response = await postMessages(ctx.base, {
      model: "claude-haiku-4-5",
      max_tokens: 16,
      messages: [{ role: "user", content: "hello" }],
    });
    assert.equal(response.status, 200);
    assert.equal(urls[0], "https://deepseek.test/anthropic/v1/messages");
    assert.equal(
      response.headers.get("x-claude-desktop-shim-provider"),
      "deepseek",
    );
  } finally {
    await ctx.close();
  }
});

test("a channel entry routes the picker slot to its configured model", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "channel-test-"));
  const channelFile = path.join(dir, "channels.json");
  fs.writeFileSync(
    channelFile,
    JSON.stringify({
      "claude-opus-5": { label: "DeepSeek Flash", model: "deepseek-flash" },
    }),
  );

  const urls = [];
  const ctx = await startGateway({
    env: {
      DEEPSEEK_API_KEY: "ds-test-key",
      DEEPSEEK_BASE_URL: "https://deepseek.test/anthropic",
      GATEWAY_CHANNEL_FILE: channelFile,
    },
    fetchImpl: async (url) => {
      urls.push(String(url));
      if (String(url).startsWith("https://deepseek.test")) return jsonResponse(CLAUDE_OK);
      throw new Error(`unexpected upstream ${url}`);
    },
  });
  try {
    const response = await postMessages(ctx.base, {
      model: "claude-opus-5",
      max_tokens: 16,
      messages: [{ role: "user", content: "hello" }],
    });
    assert.equal(response.status, 200);
    assert.equal(urls[0], "https://deepseek.test/anthropic/v1/messages");
    assert.equal(response.headers.get("x-claude-desktop-shim-model"), "deepseek-flash");
  } finally {
    await ctx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
