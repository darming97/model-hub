// Pure Anthropic <-> OpenAI translation and SSE helpers.
// Extracted from the legacy commandcode gateway so the generic gateway can
// reuse the reviewed protocol handling without provider-specific branches.
import crypto from "node:crypto";
import { normalizeUsage } from "../../token-usage.mjs";

function tokenCount(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.trunc(number);
}

const ANTHROPIC_ROLES = new Set(["user", "assistant"]);

function contentBlocks(content) {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (Array.isArray(content)) return content.filter(Boolean);
  return [];
}

function mergeContent(left, right) {
  return [...contentBlocks(left), ...contentBlocks(right)];
}

// Claude Desktop occasionally puts a system/unknown role inside the message
// history. Anthropic's own schema only allows user|assistant there, and
// strict upstreams (Command Code) reject the whole turn with a discriminator
// error, so hoist those turns into the top-level system prompt and merge
// consecutive same-role turns before anything is forwarded.
export function normalizeAnthropicRequest(payload, onNormalize) {
  if (!payload || typeof payload !== "object") return payload;
  const messages = Array.isArray(payload.messages) ? payload.messages : undefined;
  if (!messages) return payload;

  const hoisted = [];
  const normalized = [];
  let changed = false;

  for (const message of messages) {
    if (!message || typeof message !== "object" || typeof message.role !== "string") {
      changed = true;
      continue;
    }
    if (message.role === "system" || message.role === "developer") {
      hoisted.push(...contentBlocks(message.content));
      changed = true;
      continue;
    }
    let role = message.role;
    let entry = message;
    if (!ANTHROPIC_ROLES.has(role)) {
      role = "user";
      entry = { ...message, role };
      changed = true;
    }
    const previous = normalized[normalized.length - 1];
    if (previous && previous.role === role) {
      normalized[normalized.length - 1] = {
        ...previous,
        content: mergeContent(previous.content, entry.content),
      };
      changed = true;
      continue;
    }
    normalized.push(entry);
  }

  if (!changed || normalized.length === 0) return payload;

  if (typeof onNormalize === "function") {
    const dropped = hoisted.length
      ? `, hoisted ${hoisted.length} system block(s)`
      : "";
    onNormalize(
      `normalized messages for upstream: ${messages.length} -> ${normalized.length}${dropped} ` +
        `(roles in: ${messages.map((m) => m?.role ?? "?").join(",")})`,
    );
  }

  const result = { ...payload, messages: normalized };
  if (hoisted.length) {
    const system = [
      ...contentBlocks(payload.system),
      ...hoisted,
    ];
    if (system.length) result.system = system;
  }
  return result;
}

export function isEventStream(response) {
  const contentType = response.headers.get("content-type") || "";
  return contentType.toLowerCase().includes("text/event-stream");
}

function extractUpstreamMessage(text) {
  if (!text) return "";
  try {
    const payload = JSON.parse(text);
    const message =
      payload?.error?.message ||
      payload?.message ||
      payload?.error_description ||
      payload?.detail;
    if (typeof message === "string" && message.trim()) return message.trim();
  } catch {
    // Non-JSON error bodies are surfaced verbatim.
  }
  return String(text).trim();
}

function mapStopReason(finishReason, hasToolCalls) {
  if (hasToolCalls) return "tool_use";
  switch (finishReason) {
    case "tool_calls":
      return "tool_use";
    case "length":
      return "max_tokens";
    case "content_filter":
      return "refusal";
    case "stop":
    case "end_turn":
    case undefined:
    case null:
      return "end_turn";
    default:
      return "end_turn";
  }
}

function usageToAnthropic(usage) {
  if (!usage || typeof usage !== "object") {
    return { input_tokens: 0, output_tokens: 0 };
  }
  const input = tokenCount(usage.prompt_tokens ?? usage.input_tokens);
  const output = tokenCount(usage.completion_tokens ?? usage.output_tokens);
  const cached = tokenCount(
    usage.prompt_tokens_details?.cached_tokens ?? usage.cache_read_input_tokens,
  );
  const result = { input_tokens: input, output_tokens: output };
  if (cached) result.cache_read_input_tokens = cached;
  return result;
}

function flattenText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content == null ? "" : String(content);
  const chunks = [];
  for (const part of content) {
    if (typeof part === "string") chunks.push(part);
    else if (part?.type === "text" && typeof part.text === "string") {
      chunks.push(part.text);
    }
  }
  return chunks.join("");
}

function imagePartToOpenAI(part) {
  const source = part?.source;
  if (!source || typeof source !== "object") return undefined;
  if (source.type === "url" && typeof source.url === "string") {
    return { type: "image_url", image_url: { url: source.url } };
  }
  if (source.type === "base64" && typeof source.data === "string") {
    const mediaType = source.media_type || "image/png";
    return {
      type: "image_url",
      image_url: { url: `data:${mediaType};base64,${source.data}` },
    };
  }
  return undefined;
}

function toolResultText(content) {
  if (typeof content === "string") return content;
  if (content == null) return "";
  if (!Array.isArray(content)) return String(content);
  const chunks = [];
  for (const part of content) {
    if (typeof part === "string") chunks.push(part);
    else if (part?.type === "text" && typeof part.text === "string") {
      chunks.push(part.text);
    } else if (part?.type === "image") {
      chunks.push("[image omitted: tool results are text-only on this route]");
    }
  }
  return chunks.join("");
}

function toolsToChat(tools) {
  if (!Array.isArray(tools) || !tools.length) return undefined;
  const converted = [];
  for (const tool of tools) {
    if (!tool || typeof tool !== "object") continue;
    const name = typeof tool.name === "string" ? tool.name.trim() : "";
    if (!name) continue;
    converted.push({
      type: "function",
      function: {
        name,
        description: typeof tool.description === "string" ? tool.description : "",
        parameters:
          tool.input_schema && typeof tool.input_schema === "object"
            ? tool.input_schema
            : { type: "object", properties: {} },
      },
    });
  }
  return converted.length ? converted : undefined;
}

function toolChoiceToChat(toolChoice) {
  if (!toolChoice || typeof toolChoice !== "object") return undefined;
  if (toolChoice.type === "auto") return "auto";
  if (toolChoice.type === "any") return "required";
  if (toolChoice.type === "none") return "none";
  if (toolChoice.type === "tool" && typeof toolChoice.name === "string") {
    return { type: "function", function: { name: toolChoice.name } };
  }
  return undefined;
}

function appendUserMessage(messages, content, ctx) {
  if (typeof content === "string") {
    messages.push({ role: "user", content });
    return;
  }
  if (!Array.isArray(content)) {
    messages.push({ role: "user", content: content == null ? "" : String(content) });
    return;
  }

  let pending = [];
  const flush = () => {
    if (!pending.length) return;
    if (pending.every((part) => part.type === "text")) {
      const text = pending.map((part) => part.text || "").join("");
      if (text) messages.push({ role: "user", content: text });
    } else {
      messages.push({ role: "user", content: pending });
    }
    pending = [];
  };

  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "tool_result") {
      flush();
      const toolUseId =
        typeof part.tool_use_id === "string" ? part.tool_use_id.trim() : "";
      if (toolUseId) {
        messages.push({
          role: "tool",
          tool_call_id: toolUseId,
          content: toolResultText(part.content),
        });
      }
      continue;
    }
    if (part.type === "text" && typeof part.text === "string") {
      pending.push({ type: "text", text: part.text });
      continue;
    }
    if (part.type === "image") {
      const image = imagePartToOpenAI(part);
      if (image && ctx.allowVision) {
        pending.push(image);
      } else {
        if (!ctx.warnedVision.has(ctx.model)) {
          ctx.warnedVision.add(ctx.model);
          ctx.log(
            `Model ${ctx.model} is marked as not supporting vision; ` +
              "replacing image blocks with a text placeholder.",
          );
        }
        pending.push({ type: "text", text: ctx.visionPlaceholder });
      }
      continue;
    }
    // thinking / document / other block types are not representable on this route.
  }
  flush();
}

function appendAssistantMessage(messages, content, ctx) {
  if (typeof content === "string") {
    messages.push({ role: "assistant", content });
    return;
  }
  if (!Array.isArray(content)) {
    messages.push({
      role: "assistant",
      content: content == null ? "" : String(content),
    });
    return;
  }

  const texts = [];
  const toolCalls = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "text" && typeof part.text === "string") {
      texts.push(part.text);
    } else if (part.type === "tool_use") {
      const name = typeof part.name === "string" ? part.name.trim() : "";
      if (!name) continue;
      toolCalls.push({
        id:
          typeof part.id === "string" && part.id.trim()
            ? part.id.trim()
            : `call_${crypto.randomUUID().replace(/-/g, "")}`,
        type: "function",
        function: {
          name,
          arguments: JSON.stringify(part.input && typeof part.input === "object" ? part.input : {}),
        },
      });
    }
    // Anthropic thinking blocks are intentionally dropped: they are not
    // replayable to an OpenAI-compatible upstream.
  }

  const message = { role: "assistant" };
  const text = texts.join("");
  if (text) message.content = text;
  else message.content = toolCalls.length ? null : "";
  if (toolCalls.length) message.tool_calls = toolCalls;
  messages.push(message);
}

export function anthropicToChatRequest(payload, model, options = {}) {
  const log = options.log || (() => {});
  const vision = options.vision === true;
  const ctx = {
    model,
    allowVision: vision,
    visionPlaceholder:
      options.visionPlaceholder ||
      `[image omitted: ${model} does not declare vision input support]`,
    warnedVision: options.warnedVision || new Set(),
    log,
  };

  const messages = [];
  const systemText = flattenText(payload?.system);
  if (systemText.trim()) {
    messages.push({ role: "system", content: systemText });
  }

  const sourceMessages = Array.isArray(payload?.messages) ? payload.messages : [];
  for (const message of sourceMessages) {
    if (!message || typeof message !== "object") continue;
    if (message.role === "user") {
      appendUserMessage(messages, message.content, ctx);
    } else if (message.role === "assistant") {
      appendAssistantMessage(messages, message.content, ctx);
    }
  }
  if (!messages.some((message) => message.role !== "system")) {
    messages.push({ role: "user", content: "" });
  }

  const body = { model, messages };
  if (payload?.max_tokens != null) body.max_tokens = payload.max_tokens;
  if (payload?.temperature != null) body.temperature = payload.temperature;
  if (payload?.top_p != null) body.top_p = payload.top_p;
  if (Array.isArray(payload?.stop_sequences) && payload.stop_sequences.length) {
    body.stop = payload.stop_sequences;
  }

  const tools = toolsToChat(payload?.tools);
  if (tools) {
    body.tools = tools;
    const choice = toolChoiceToChat(payload?.tool_choice);
    if (choice) body.tool_choice = choice;
    body.parallel_tool_calls = true;
  }

  if (payload?.stream === true) {
    body.stream = true;
    body.stream_options = { include_usage: true };
  }

  return body;
}

function messageText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content == null ? "" : String(content);
  const chunks = [];
  for (const part of content) {
    if (typeof part === "string") chunks.push(part);
    else if (part?.type === "text" && typeof part.text === "string") {
      chunks.push(part.text);
    }
  }
  return chunks.join("");
}

function parseToolArguments(value) {
  if (value && typeof value === "object") return value;
  if (typeof value !== "string" || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function chatResponseToAnthropic(payload, { model } = {}) {
  const choice = payload?.choices?.[0] || {};
  const message = choice.message || {};
  const content = [];

  const reasoning = message.reasoning_content ?? message.reasoning;
  if (typeof reasoning === "string" && reasoning.trim()) {
    content.push({ type: "thinking", thinking: reasoning, signature: "" });
  }

  const text = messageText(message.content);
  if (text) content.push({ type: "text", text });

  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const toolUses = [];
  for (const call of toolCalls) {
    const name =
      typeof call?.function?.name === "string" ? call.function.name.trim() : "";
    if (!name) continue;
    toolUses.push({
      type: "tool_use",
      id:
        typeof call.id === "string" && call.id.trim()
          ? call.id.trim()
          : `call_${crypto.randomUUID().replace(/-/g, "")}`,
      name,
      input: parseToolArguments(call.function?.arguments),
    });
  }
  content.push(...toolUses);
  if (!content.length) content.push({ type: "text", text: "" });

  return {
    id:
      typeof payload?.id === "string" && payload.id.trim()
        ? payload.id
        : `msg_${crypto.randomUUID().replace(/-/g, "")}`,
    type: "message",
    role: "assistant",
    model: model || payload?.model || "commandcode",
    content,
    stop_reason: mapStopReason(choice.finish_reason, toolUses.length > 0),
    stop_sequence: null,
    usage: usageToAnthropic(payload?.usage),
  };
}

function writeSse(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function parseSseFrame(frame) {
  let event = "";
  const data = [];
  for (const rawLine of String(frame).split("\n")) {
    const line = rawLine.trimEnd();
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      event = line.slice("event:".length).trim();
    } else if (line.startsWith("data:")) {
      data.push(line.slice("data:".length).trimStart());
    }
  }
  return { event, data: data.join("\n") };
}

async function* parseSseStream(webStream) {
  if (!webStream) return;
  const reader = webStream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      let index;
      while ((index = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (frame.trim()) yield parseSseFrame(frame);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) yield parseSseFrame(buffer);
  } finally {
    reader.releaseLock();
  }
}

class AnthropicStreamWriter {
  constructor(res, { model, sanitize }) {
    this.res = res;
    this.model = model;
    this.sanitize = typeof sanitize === "function" ? sanitize : (value) => value;
    this.messageId = `msg_${crypto.randomUUID().replace(/-/g, "")}`;
    this.nextIndex = 0;
    this.started = false;
    this.thinkingOpen = false;
    this.thinkingIndex = undefined;
    this.textOpen = false;
    this.textIndex = undefined;
    this.textChars = 0;
    this.tools = new Map();
    this.openBlocks = new Set();
  }

  start() {
    if (this.started) return;
    this.started = true;
    writeSse(this.res, "message_start", {
      type: "message_start",
      message: {
        id: this.messageId,
        type: "message",
        role: "assistant",
        model: this.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    });
  }

  ensureThinkingBlock() {
    this.start();
    if (this.thinkingOpen) return;
    this.thinkingIndex = this.nextIndex++;
    this.thinkingOpen = true;
    this.openBlocks.add(this.thinkingIndex);
    writeSse(this.res, "content_block_start", {
      type: "content_block_start",
      index: this.thinkingIndex,
      content_block: { type: "thinking", thinking: "", signature: "" },
    });
  }

  thinking(delta) {
    if (!delta) return;
    this.ensureThinkingBlock();
    writeSse(this.res, "content_block_delta", {
      type: "content_block_delta",
      index: this.thinkingIndex,
      delta: { type: "thinking_delta", thinking: delta },
    });
  }

  closeThinkingBlock() {
    if (!this.thinkingOpen) return;
    writeSse(this.res, "content_block_stop", {
      type: "content_block_stop",
      index: this.thinkingIndex,
    });
    this.openBlocks.delete(this.thinkingIndex);
    this.thinkingOpen = false;
  }

  ensureTextBlock() {
    this.start();
    this.closeThinkingBlock();
    if (this.textOpen) return;
    this.textIndex = this.nextIndex++;
    this.textOpen = true;
    this.openBlocks.add(this.textIndex);
    writeSse(this.res, "content_block_start", {
      type: "content_block_start",
      index: this.textIndex,
      content_block: { type: "text", text: "" },
    });
  }

  text(delta) {
    if (!delta) return;
    this.ensureTextBlock();
    this.textChars += delta.length;
    writeSse(this.res, "content_block_delta", {
      type: "content_block_delta",
      index: this.textIndex,
      delta: { type: "text_delta", text: delta },
    });
  }

  closeTextBlock() {
    if (!this.textOpen) return;
    writeSse(this.res, "content_block_stop", {
      type: "content_block_stop",
      index: this.textIndex,
    });
    this.openBlocks.delete(this.textIndex);
    this.textOpen = false;
  }

  toolCallDelta(call) {
    this.start();
    const index = Number.isInteger(call?.index) ? call.index : 0;
    let state = this.tools.get(index);
    if (!state) {
      state = {
        id: undefined,
        name: undefined,
        buffered: "",
        opened: false,
        blockIndex: undefined,
      };
      this.tools.set(index, state);
    }
    if (typeof call?.id === "string" && call.id.trim() && !state.id) {
      state.id = call.id.trim();
    }
    if (typeof call?.function?.name === "string" && call.function.name.trim()) {
      state.name = call.function.name.trim();
    }
    const fragment =
      typeof call?.function?.arguments === "string" ? call.function.arguments : "";

    if (!state.opened && state.name) this.openTool(state);
    if (state.opened) {
      if (fragment) {
        writeSse(this.res, "content_block_delta", {
          type: "content_block_delta",
          index: state.blockIndex,
          delta: { type: "input_json_delta", partial_json: fragment },
        });
      }
    } else {
      state.buffered += fragment;
    }
  }

  openTool(state) {
    this.start();
    this.closeThinkingBlock();
    this.closeTextBlock();
    state.blockIndex = this.nextIndex++;
    state.opened = true;
    this.openBlocks.add(state.blockIndex);
    writeSse(this.res, "content_block_start", {
      type: "content_block_start",
      index: state.blockIndex,
      content_block: {
        type: "tool_use",
        id: state.id || `call_${crypto.randomUUID().replace(/-/g, "")}`,
        name: state.name || "unknown_tool",
        input: {},
      },
    });
    if (state.buffered) {
      writeSse(this.res, "content_block_delta", {
        type: "content_block_delta",
        index: state.blockIndex,
        delta: { type: "input_json_delta", partial_json: state.buffered },
      });
      state.buffered = "";
    }
  }

  finish({ stopReason, usage } = {}) {
    this.start();
    for (const state of this.tools.values()) {
      if (!state.opened) this.openTool(state);
    }
    this.closeThinkingBlock();
    this.closeTextBlock();
    for (const index of [...this.openBlocks]) {
      writeSse(this.res, "content_block_stop", {
        type: "content_block_stop",
        index,
      });
      this.openBlocks.delete(index);
    }
    if (!this.textChars && this.tools.size === 0) {
      // Empty completions still need a content block for strict clients.
      this.ensureTextBlock();
      writeSse(this.res, "content_block_stop", {
        type: "content_block_stop",
        index: this.textIndex,
      });
      this.openBlocks.delete(this.textIndex);
      this.textOpen = false;
    }
    const finalStop =
      this.tools.size > 0 && (!stopReason || stopReason === "end_turn")
        ? "tool_use"
        : stopReason || "end_turn";
    writeSse(this.res, "message_delta", {
      type: "message_delta",
      delta: { stop_reason: finalStop, stop_sequence: null },
      usage: usageToAnthropic(usage),
    });
    writeSse(this.res, "message_stop", { type: "message_stop" });
  }

  error(message) {
    this.start();
    this.closeThinkingBlock();
    this.closeTextBlock();
    writeSse(this.res, "error", {
      type: "error",
      error: { type: "api_error", message: this.sanitize(String(message)) },
    });
  }
}

export async function streamChatAsAnthropic(webStream, res, ctx) {
  const writer = new AnthropicStreamWriter(res, {
    model: ctx.routeModel,
    sanitize: ctx.sanitize,
  });
  let usage;
  let finishReason;

  try {
    for await (const frame of parseSseStream(webStream)) {
      if (!frame.data || frame.data === "[DONE]") continue;
      let payload;
      try {
        payload = JSON.parse(frame.data);
      } catch {
        continue;
      }
      if (payload?.error) {
        const message =
          typeof payload.error === "string"
            ? payload.error
            : payload.error.message || JSON.stringify(payload.error);
        writer.error(message);
        res.end();
        return;
      }
      if (payload?.usage) usage = payload.usage;

      const choice = payload?.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta || {};
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (typeof reasoning === "string" && reasoning) writer.thinking(reasoning);
      if (typeof delta.content === "string" && delta.content) {
        writer.text(delta.content);
      } else if (Array.isArray(delta.content)) {
        const text = messageText(delta.content);
        if (text) writer.text(text);
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const call of delta.tool_calls) writer.toolCallDelta(call);
      }
      if (choice.finish_reason) finishReason = choice.finish_reason;
    }

    ctx.usageTracker.record(usage, { model: ctx.upstreamModel });
    writer.finish({
      stopReason: mapStopReason(finishReason, writer.tools.size > 0),
      usage,
    });
    res.end();
  } catch (error) {
    if (res.writableEnded) return;
    writer.error(`Upstream stream failed: ${error?.message || String(error)}`);
    res.end();
  }
}

export async function pipeAnthropicSse(webStream, res, ctx) {
  if (!webStream) {
    res.end();
    return;
  }
  const reader = webStream.getReader();
  const decoder = new TextDecoder();
  const sanitize = typeof ctx.sanitize === "function" ? ctx.sanitize : (value) => value;
  let buffer = "";
  let usage;

  function forwardFrame(frame) {
    const merged = normalizeUsage(usageFromFrame(frame));
    if (merged) usage = merged;
    if (!res.writableEnded) {
      res.write(`${sanitize(frame)}\n\n`);
    }
  }

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      let index;
      while ((index = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        forwardFrame(frame);
      }
    }
    buffer += decoder.decode();
    buffer = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (buffer.trim()) forwardFrame(buffer);
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The reader may already be released after an abort.
    }
    if (!res.writableEnded) res.end();
    ctx.usageTracker.record(usage, { model: ctx.upstreamModel });
  }
}

function usageFromFrame(frame) {
  for (const rawLine of String(frame).split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) continue;
    const body = line.slice("data:".length).trim();
    if (!body || body === "[DONE]") continue;
    try {
      const payload = JSON.parse(body);
      const usage = payload?.usage || payload?.message?.usage;
      if (usage) return usage;
    } catch {
      // Ignore non-JSON frames.
    }
  }
  return undefined;
}
