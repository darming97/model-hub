#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  COMMANDCODE_MODEL_SNAPSHOT,
} from "./commandcode-model-catalog.mjs";
import { defaultCommandCodeAuthFile, defaultDeepSeekAuthFile } from "./platform-paths.mjs";
import { createUsageTracker, normalizeUsage } from "./token-usage.mjs";

const DEFAULT_BASE_URL = "https://api.commandcode.ai/provider";
const DEFAULT_ROUTE_MODEL = "claude-sonnet-4-5";
const DEFAULT_UPSTREAM_MODEL = "claude-sonnet-5-5";
const DEFAULT_DEEPSEEK_BASE_URL = "https://api.deepseek.com/anthropic";
const DEFAULT_DEEPSEEK_MODELS = [
  {
    id: "deepseek-flash",
    name: "DeepSeek-V4.1-Flash",
    context_length: 1_048_576,
    vision: true,
  },
  {
    id: "deepseek-v4-pro",
    name: "DeepSeek-V4-Pro",
    context_length: 1_048_576,
    vision: false,
  },
];
const DEFAULT_CATALOG_TTL_MS = 10 * 60 * 1000;

// Claude Desktop's 3P picker only renders Anthropic-looking names, so these
// three entries act as channels: the picker picks a slot, the gateway decides
// which real model and provider that slot points at right now.
const RECENT_REQUEST_LIMIT = 30;
const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 300_000;
const CATALOG_FETCH_TIMEOUT_MS = 15_000;

const SNAPSHOT_BY_ID = new Map(
  COMMANDCODE_MODEL_SNAPSHOT.map((model) => [model.id, model]),
);

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

function anthropicError(type, message) {
  return { type: "error", error: { type, message } };
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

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

function vendorFor(id) {
  if (typeof id !== "string") return "Command Code";
  const slash = id.indexOf("/");
  if (slash > 0) return id.slice(0, slash);
  if (id.startsWith("claude")) return "Anthropic";
  if (id.startsWith("gpt")) return "OpenAI";
  return "Command Code";
}

function normalizeCatalogEntry(entry) {
  if (!entry || typeof entry !== "object" || typeof entry.id !== "string") {
    return undefined;
  }
  const id = entry.id.trim();
  if (!id) return undefined;
  const known = SNAPSHOT_BY_ID.get(id);
  const endpoints = Array.isArray(entry.supported_endpoints)
    ? entry.supported_endpoints.filter((value) => typeof value === "string")
    : [];

  return {
    id,
    name: typeof entry.name === "string" && entry.name.trim() ? entry.name : id,
    vendor: known?.vendor || vendorFor(id),
    context_length:
      Number.isFinite(Number(entry.context_length)) && Number(entry.context_length) > 0
        ? Number(entry.context_length)
        : known?.context_length || null,
    supported_endpoints: endpoints.length ? endpoints : known?.supported_endpoints || [],
    // The live catalog does not expose capability flags. Capabilities come from
    // the generated snapshot; unknown models are treated as text-only so images
    // degrade to a placeholder instead of failing the request.
    vision: known ? known.vision === true : false,
    reasoning: known ? known.reasoning === true : false,
  };
}

function isEventStream(response) {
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
            `Command Code model ${ctx.model} does not declare vision input; ` +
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
  constructor(res, { model }) {
    this.res = res;
    this.model = model;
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
      error: { type: "api_error", message },
    });
  }
}

async function streamChatAsAnthropic(webStream, res, ctx) {
  const writer = new AnthropicStreamWriter(res, { model: ctx.routeModel });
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
    writer.error(`Command Code stream failed: ${error?.message || String(error)}`);
    res.end();
  }
}

async function pipeAnthropicSse(webStream, res, ctx) {
  if (!webStream) {
    res.end();
    return;
  }
  const reader = webStream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let usage;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value));
      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      let index;
      while ((index = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const merged = normalizeUsage(usageFromFrame(frame));
        if (merged) usage = merged;
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      const merged = normalizeUsage(usageFromFrame(buffer));
      if (merged) usage = merged;
    }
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

// Claude Desktop's 3P picker only renders Anthropic-looking model names, so
// third-party backends (DeepSeek direct, GLM, ...) stay unreachable from the
// UI. A JSON alias map lets a picker entry point at any real upstream model.
export function loadModelAliases(rawEnvValue, filePath) {
  const aliases = new Map();

  const absorb = (value) => {
    if (!value || typeof value !== "object") return;
    const source =
      value.aliases && typeof value.aliases === "object" ? value.aliases : value;
    for (const [from, to] of Object.entries(source)) {
      if (typeof from !== "string" || typeof to !== "string") continue;
      const key = from.trim();
      const target = to.trim();
      if (key && target && key !== target) aliases.set(key, target);
    }
  };

  if (typeof rawEnvValue === "string" && rawEnvValue.trim()) {
    try {
      absorb(JSON.parse(rawEnvValue));
    } catch {
      // A malformed inline map is ignored; the file below can still apply.
    }
  }

  try {
    absorb(JSON.parse(fs.readFileSync(filePath, "utf8")));
  } catch {
    // No alias file is a normal configuration.
  }

  return aliases;
}

export function parseDeepSeekModels(raw) {
  const known = new Map(DEFAULT_DEEPSEEK_MODELS.map((model) => [model.id, model]));
  const configured =
    typeof raw === "string"
      ? raw
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean)
      : [];
  const ids = configured.length
    ? configured
    : DEFAULT_DEEPSEEK_MODELS.map((model) => model.id);
  return ids.map(
    (id) => known.get(id) || { id, name: id, context_length: null, vision: false },
  );
}

export function createCommandCodeGateway(options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const log = options.log || ((...args) => console.error(...args));
  const now = options.now || (() => Date.now());

  const listenHost = env.COMMANDCODE_GATEWAY_HOST || "127.0.0.1";
  const listenPort = Number(env.COMMANDCODE_GATEWAY_PORT || "8787");
  const baseUrl = (env.COMMANDCODE_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const explicitModel =
    typeof env.COMMANDCODE_MODEL === "string" && env.COMMANDCODE_MODEL.trim()
      ? env.COMMANDCODE_MODEL.trim()
      : undefined;
  const routeModel = env.CLAUDE_ROUTE_MODEL || DEFAULT_ROUTE_MODEL;
  const defaultUpstreamModel = explicitModel || DEFAULT_UPSTREAM_MODEL;
  const requestTimeoutMs = Number(
    env.COMMANDCODE_TIMEOUT_MS || String(DEFAULT_REQUEST_TIMEOUT_MS),
  );
  const connectTimeoutMs = Number(
    env.COMMANDCODE_CONNECT_TIMEOUT_MS || String(DEFAULT_CONNECT_TIMEOUT_MS),
  );
  const catalogTtlMs = Number(
    env.COMMANDCODE_MODELS_TTL_MS || String(DEFAULT_CATALOG_TTL_MS),
  );
  const authFile =
    options.authFile ||
    (env.COMMANDCODE_AUTH_FILE
      ? path.resolve(env.COMMANDCODE_AUTH_FILE)
      : defaultCommandCodeAuthFile());
  const deepseekBaseUrl = (
    env.DEEPSEEK_BASE_URL || DEFAULT_DEEPSEEK_BASE_URL
  ).replace(/\/+$/, "");
  const deepseekAuthFile =
    options.deepseekAuthFile ||
    (env.DEEPSEEK_AUTH_FILE
      ? path.resolve(env.DEEPSEEK_AUTH_FILE)
      : defaultDeepSeekAuthFile());
  const deepseekModels = parseDeepSeekModels(env.DEEPSEEK_MODELS);
  const deepseekModelIds = new Set(deepseekModels.map((model) => model.id));
  const modelAliases = loadModelAliases(
    env.COMMANDCODE_MODEL_ALIASES,
    path.join(path.dirname(authFile), "model-aliases.json"),
  );
  const announcedAliases = new Set();
  const channelFile =
    typeof env.GATEWAY_CHANNEL_FILE === "string" && env.GATEWAY_CHANNEL_FILE.trim()
      ? path.resolve(env.GATEWAY_CHANNEL_FILE)
      : path.join(path.dirname(authFile), "channels.json");
  let channelCache = { mtime: -1, data: new Map() };
  const recentRequests = [];
  let quotaState = null;

  function readChannels() {
    let stat;
    try {
      stat = fs.statSync(channelFile);
    } catch {
      // No channels file: fall back to plain aliases instead of inventing
      // routing the user never configured.
      channelCache = { mtime: -1, data: new Map() };
      return channelCache.data;
    }
    if (channelCache.data.size && channelCache.mtime === stat.mtimeMs) {
      return channelCache.data;
    }
    const data = new Map();
    try {
      const parsed = JSON.parse(fs.readFileSync(channelFile, "utf8"));
      for (const [id, value] of Object.entries(parsed)) {
        if (!value || typeof value !== "object") continue;
        if (typeof value.model !== "string" || !value.model.trim()) continue;
        data.set(id, {
          label: typeof value.label === "string" && value.label ? value.label : id,
          model: value.model.trim(),
        });
      }
    } catch {
      // A malformed channels file keeps the previous state; empty falls back.
    }
    if (!data.size) {
      channelCache = { mtime: stat.mtimeMs, data };
      return data;
    }
    channelCache = { mtime: stat.mtimeMs, data };
    return data;
  }

  function writeChannels(map) {
    const payload = {};
    for (const [id, value] of map) {
      payload[id] = { label: value.label, model: value.model };
    }
    fs.mkdirSync(path.dirname(channelFile), { recursive: true });
    fs.writeFileSync(channelFile, `${JSON.stringify(payload, null, 2)}\n`, {
      mode: 0o600,
    });
    channelCache = { mtime: fs.statSync(channelFile).mtimeMs, data: map };
  }

  function providerFor(model) {
    return isDeepSeekModel(String(model)) ? "deepseek" : "commandcode";
  }

  function recordRequest(entry) {
    recentRequests.unshift(entry);
    if (recentRequests.length > RECENT_REQUEST_LIMIT) {
      recentRequests.length = RECENT_REQUEST_LIMIT;
    }
  }

  function channelState() {
    return [...readChannels().entries()].map(([id, value]) => ({
      id,
      label: value.label,
      model: value.model,
      provider: providerFor(value.model),
    }));
  }

  const usageTracker =
    options.usageTracker || createUsageTracker({ label: "Command Code", model: defaultUpstreamModel });
  const warnedVision = new Set();

  let catalogCache = { at: 0, models: undefined, source: "snapshot" };

  function loadApiKey() {
    if (typeof env.COMMANDCODE_API_KEY === "string" && env.COMMANDCODE_API_KEY.trim()) {
      return env.COMMANDCODE_API_KEY.trim();
    }
    try {
      const auth = JSON.parse(fs.readFileSync(authFile, "utf8"));
      if (typeof auth.key === "string" && auth.key.trim()) return auth.key.trim();
      if (typeof auth.apiKey === "string" && auth.apiKey.trim()) {
        return auth.apiKey.trim();
      }
    } catch {
      // Missing or invalid credential files are a normal configuration error.
    }
    return undefined;
  }

  function loadDeepSeekKey() {
    if (typeof env.DEEPSEEK_API_KEY === "string" && env.DEEPSEEK_API_KEY.trim()) {
      return env.DEEPSEEK_API_KEY.trim();
    }
    try {
      const auth = JSON.parse(fs.readFileSync(deepseekAuthFile, "utf8"));
      if (typeof auth.key === "string" && auth.key.trim()) return auth.key.trim();
      if (typeof auth.apiKey === "string" && auth.apiKey.trim()) {
        return auth.apiKey.trim();
      }
    } catch {
      // Missing or invalid credential files are a normal configuration error.
    }
    return undefined;
  }

  function isDeepSeekModel(model) {
    return deepseekModelIds.has(String(model));
  }

  async function fetchLiveCatalog() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CATALOG_FETCH_TIMEOUT_MS);
    try {
      const response = await fetchImpl(`${baseUrl}/v1/models`, {
        method: "GET",
        headers: { accept: "application/json" },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const payload = await response.json();
      const rows = Array.isArray(payload?.data) ? payload.data : [];
      return rows.map(normalizeCatalogEntry).filter(Boolean);
    } finally {
      clearTimeout(timer);
    }
  }

  async function getCatalog() {
    const stamp = now();
    if (catalogCache.models && stamp - catalogCache.at < catalogTtlMs) {
      return catalogCache;
    }
    try {
      const models = await fetchLiveCatalog();
      if (!models.length) throw new Error("catalog was empty");
      catalogCache = { at: stamp, models, source: "live" };
    } catch (error) {
      if (catalogCache.models) {
        log(
          `Command Code catalog refresh failed: ${error?.message || String(error)}; ` +
            "using the cached catalog.",
        );
        catalogCache = { ...catalogCache, source: "cache" };
      } else {
        log(
          `Command Code catalog fetch failed: ${error?.message || String(error)}; ` +
            "using the built-in snapshot.",
        );
        catalogCache = {
          at: 0,
          models: COMMANDCODE_MODEL_SNAPSHOT,
          source: "snapshot",
        };
      }
    }
    return catalogCache;
  }

  function resolveUpstreamModel(requestedModel) {
    const requested =
      typeof requestedModel === "string" ? requestedModel.trim() : "";
    // A channel entry wins: the picker names the slot, the gateway decides the
    // real model behind it (switchable at runtime, no Claude restart).
    const channel = requested ? readChannels().get(requested) : undefined;
    if (channel) {
      if (!announcedAliases.has(requested)) {
        announcedAliases.add(requested);
        log(`channel ${requested} -> ${channel.model}`);
      }
      return channel.model;
    }
    // An alias wins over everything: it is how a picker entry is pointed at a
    // backend the picker itself cannot name (DeepSeek direct, GLM, ...).
    if (requested && modelAliases.has(requested)) {
      const target = modelAliases.get(requested);
      if (!announcedAliases.has(requested)) {
        announcedAliases.add(requested);
        log(`model alias: ${requested} -> ${target}`);
      }
      return target;
    }
    // A concrete catalog id chosen in Claude Desktop's model picker wins;
    // COMMANDCODE_MODEL / the default only applies to the generic route label.
    if (requested && requested !== routeModel) {
      if (
        isDeepSeekModel(requested) ||
        SNAPSHOT_BY_ID.has(requested) ||
        requested.startsWith("claude-") ||
        requested.includes("/")
      ) {
        return requested;
      }
    }
    return explicitModel || defaultUpstreamModel;
  }

  function endpointFor(model) {
    if (isDeepSeekModel(model)) return "messages";
    const entry = SNAPSHOT_BY_ID.get(model);
    const endpoints = entry?.supported_endpoints || [];
    if (endpoints.includes("/messages")) return "messages";
    if (endpoints.includes("/chat/completions")) return "chat";
    return String(model).startsWith("claude-") ? "messages" : "chat";
  }

  function visionFor(model) {
    const entry = SNAPSHOT_BY_ID.get(model);
    return entry ? entry.vision === true : false;
  }

  function requestController(req, res) {
    const controller = new AbortController();
    let clientClosed = false;
    let connectTimedOut = false;
    let requestTimedOut = false;

    const onClose = () => {
      if (res.writableEnded) return;
      clientClosed = true;
      controller.abort();
    };
    res.on("close", onClose);

    const connectTimer = setTimeout(() => {
      connectTimedOut = true;
      controller.abort();
    }, connectTimeoutMs);
    const requestTimer = setTimeout(() => {
      requestTimedOut = true;
      controller.abort();
    }, requestTimeoutMs);

    return {
      controller,
      get clientClosed() {
        return clientClosed;
      },
      get connectTimedOut() {
        return connectTimedOut;
      },
      get requestTimedOut() {
        return requestTimedOut;
      },
      headersReceived() {
        clearTimeout(connectTimer);
      },
      cleanup() {
        clearTimeout(connectTimer);
        clearTimeout(requestTimer);
        res.removeListener("close", onClose);
      },
    };
  }

  async function relayUpstreamError(upstream, res, label = "Command Code") {
    let text = "";
    try {
      text = await upstream.text();
    } catch {
      text = "";
    }
    const status = upstream.status;
    const retryAfter = upstream.headers.get("retry-after");
    if (retryAfter) res.setHeader("retry-after", retryAfter);

    let type = "upstream_error";
    if (status === 401) type = "authentication_error";
    else if (status === 403) type = "permission_error";
    else if (status === 404) type = "not_found_error";
    else if (status === 429) type = "rate_limit_error";
    else if (status === 400 || (status >= 400 && status < 500)) {
      type = "invalid_request_error";
    }

    // Keep the raw 400 body: upstream detail is the most useful diagnostic.
    const message =
      status === 400
        ? String(text).slice(0, 2000) || `${label} rejected the request.`
        : extractUpstreamMessage(text) ||
          `${label} upstream returned HTTP ${status}.`;
    log(`upstream ${label} HTTP ${status}: ${String(message).slice(0, 400)}`);
    if (res.__shim) {
      res.__shim.status = status;
      res.__shim.error = String(message).slice(0, 300);
    }
    if (status === 429) {
      const reset = /resets at ([0-9T:.Z-]+)/i.exec(String(text));
      quotaState = {
        provider: label,
        limited: true,
        resetAt: reset ? reset[1] : null,
        detail: String(message).slice(0, 200),
        at: new Date().toISOString(),
      };
      log(`quota: ${label} rate limited${reset ? `, resets at ${reset[1]}` : ""}`);
    }
    json(res, status, anthropicError(type, message));
  }

  async function handleAnthropicPassthrough(req, res, ctx, upstreamConfig = {}) {
    const upstreamBaseUrl = upstreamConfig.baseUrl || baseUrl;
    const upstreamKey = upstreamConfig.apiKey || ctx.apiKey;
    const provider = upstreamConfig.provider || "commandcode";
    const label = upstreamConfig.label || "Command Code";
    const forwardBetas = upstreamConfig.forwardBetas !== false;
    const body = { ...ctx.payload, model: ctx.upstreamModel };
    const headers = {
      authorization: `Bearer ${upstreamKey}`,
      "content-type": "application/json",
      accept: ctx.wantsStream ? "text/event-stream" : "application/json",
      "anthropic-version":
        req.headers["anthropic-version"]?.toString() || "2023-06-01",
    };
    const beta = req.headers["anthropic-beta"];
    if (beta && forwardBetas) headers["anthropic-beta"] = beta.toString();

    try {
      let upstream = await fetchImpl(`${upstreamBaseUrl}/v1/messages`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: ctx.lifecycle.controller.signal,
      });
      ctx.lifecycle.headersReceived();

      // Plan-gated model: Command Code answers 403 MODEL_NOT_IN_PLAN instead of
      // serving something usable. Fall back to the default route model so the
      // turn still completes, and advertise the substitution in a header.
      if (
        !upstream.ok &&
        (upstream.status === 403 || upstream.status === 404) &&
        ctx.upstreamModel !== defaultUpstreamModel
      ) {
        const failureBody = await upstream
          .clone()
          .text()
          .catch(() => "");
        if (/MODEL_NOT_IN_PLAN|not found|no available providers/i.test(failureBody)) {
          log(
            `model ${ctx.upstreamModel} unavailable upstream (${
              upstream.status
            }); falling back to ${defaultUpstreamModel}`,
          );
          const fallback = await fetchImpl(`${upstreamBaseUrl}/v1/messages`, {
            method: "POST",
            headers,
            body: JSON.stringify({ ...body, model: defaultUpstreamModel }),
            signal: ctx.lifecycle.controller.signal,
          });
          if (fallback.ok) {
            res.setHeader("x-claude-desktop-shim-fallback", ctx.upstreamModel);
            ctx.upstreamModel = defaultUpstreamModel;
            upstream = fallback;
            if (res.__shim) {
              res.__shim.model = defaultUpstreamModel;
              res.__shim.provider = providerFor(defaultUpstreamModel);
              res.__shim.fallbackFrom = res.getHeader(
                "x-claude-desktop-shim-fallback",
              );
            }
          }
        }
      }

      if (!upstream.ok) {
        await relayUpstreamError(upstream, res, label);
        return;
      }

      const outHeaders = {};
      for (const name of ["content-type", "cache-control", "x-request-id"]) {
        const value = upstream.headers.get(name);
        if (value) outHeaders[name] = value;
      }
      outHeaders["x-claude-desktop-shim-provider"] = provider;
      outHeaders["x-claude-desktop-shim-model"] = ctx.upstreamModel;
      if (ctx.originalModel) {
        outHeaders["x-claude-desktop-shim-route-model"] = ctx.originalModel;
      }

      if (isEventStream(upstream)) {
        res.writeHead(upstream.status, outHeaders);
        await pipeAnthropicSse(upstream.body, res, {
          upstreamModel: ctx.upstreamModel,
          usageTracker,
        });
        return;
      }

      const text = await upstream.text();
      usageTracker.record(usageFromJsonText(text), { model: ctx.upstreamModel });
      outHeaders["content-length"] = Buffer.byteLength(text);
      res.writeHead(upstream.status, outHeaders);
      res.end(text);
    } catch (error) {
      handleRequestFailure(error, res, ctx);
    }
  }

  async function handleChatTranslation(req, res, ctx) {
    const requestBody = anthropicToChatRequest(ctx.payload, ctx.upstreamModel, {
      log,
      vision: visionFor(ctx.upstreamModel),
      warnedVision,
    });

    try {
      const upstream = await fetchImpl(`${baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${ctx.apiKey}`,
          "content-type": "application/json",
          accept: ctx.wantsStream ? "text/event-stream" : "application/json",
        },
        body: JSON.stringify(requestBody),
        signal: ctx.lifecycle.controller.signal,
      });
      ctx.lifecycle.headersReceived();

      if (!upstream.ok) {
        await relayUpstreamError(upstream, res);
        return;
      }

      res.setHeader("x-claude-desktop-shim-provider", "commandcode");
      res.setHeader("x-claude-desktop-shim-model", ctx.upstreamModel);
      if (ctx.originalModel) {
        res.setHeader("x-claude-desktop-shim-route-model", ctx.originalModel);
      }

      if (ctx.wantsStream) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        });
        await streamChatAsAnthropic(upstream.body, res, {
          routeModel,
          upstreamModel: ctx.upstreamModel,
          usageTracker,
        });
        return;
      }

      const text = await upstream.text();
      let payload;
      try {
        payload = text ? JSON.parse(text) : {};
      } catch {
        if (!res.headersSent) {
          json(
            res,
            502,
            anthropicError(
              "upstream_error",
              `Command Code returned a non-JSON response: ${text.slice(0, 500)}`,
            ),
          );
        }
        return;
      }
      usageTracker.record(payload?.usage, { model: ctx.upstreamModel });
      json(res, 200, chatResponseToAnthropic(payload, { model: ctx.routeModel }));
    } catch (error) {
      handleRequestFailure(error, res, ctx);
    }
  }

  function handleRequestFailure(error, res, ctx) {
    if (res.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }
    if (ctx.lifecycle.clientClosed) {
      if (!res.writableEnded) res.end();
      return;
    }
    const aborted = error?.name === "AbortError";
    if (aborted) {
      const message = ctx.lifecycle.connectTimedOut
        ? `Could not connect to Command Code within ${connectTimeoutMs}ms.`
        : `Command Code request timed out after ${requestTimeoutMs}ms.`;
      json(res, 504, anthropicError("timeout_error", message));
      return;
    }
    json(
      res,
      502,
      anthropicError(
        "upstream_error",
        `Command Code request failed: ${error?.message || String(error)}`,
      ),
    );
  }

  async function handleMessages(req, res) {
    const apiKey = loadApiKey();
    if (!apiKey) {
      json(
        res,
        401,
        anthropicError(
          "authentication_error",
          "No Command Code credential found. Set COMMANDCODE_API_KEY, or open " +
            "the desktop app's Command Code page and save an API key " +
            `(${authFile}).`,
        ),
      );
      return;
    }

    let payload;
    try {
      payload = JSON.parse((await readBody(req)).toString("utf8"));
    } catch {
      json(res, 400, anthropicError("invalid_request_error", "Invalid JSON body."));
      return;
    }

    const originalModel =
      typeof payload?.model === "string" ? payload.model : undefined;
    const upstreamModel = resolveUpstreamModel(originalModel);
    const wantsStream = payload?.stream === true;
    const lifecycle = requestController(req, res);
    payload = normalizeAnthropicRequest(payload, (message) => log(message));
    res.__shim = {
      requested: originalModel,
      model: upstreamModel,
      provider: providerFor(upstreamModel),
      stream: wantsStream,
    };
    const ctx = {
      payload,
      apiKey,
      originalModel,
      upstreamModel,
      wantsStream,
      routeModel,
      lifecycle,
    };

    try {
      if (isDeepSeekModel(upstreamModel)) {
        const deepseekKey = loadDeepSeekKey();
        if (!deepseekKey) {
          json(
            res,
            401,
            anthropicError(
              "authentication_error",
              `No DeepSeek API key found. Set DEEPSEEK_API_KEY or save {"key":"..."} in ${deepseekAuthFile}.`,
            ),
          );
          return;
        }
        await handleAnthropicPassthrough(req, res, ctx, {
          baseUrl: deepseekBaseUrl,
          apiKey: deepseekKey,
          provider: "deepseek",
          label: "DeepSeek",
          forwardBetas: false,
        });
      } else if (endpointFor(upstreamModel) === "messages") {
        await handleAnthropicPassthrough(req, res, ctx);
      } else {
        await handleChatTranslation(req, res, ctx);
      }
    } finally {
      lifecycle.cleanup();
    }
  }

  async function handleModels(res) {
    const catalog = await getCatalog();
    const commandCodeData = catalog.models.map((model) => ({
      id: model.id,
      type: "model",
      display_name:
        model.name && model.name !== model.id
          ? `${model.name} (${model.id})`
          : model.id,
      created_at: 0,
      context_length: model.context_length ?? null,
      supported_endpoints: model.supported_endpoints || [],
      vision: model.vision === true,
      reasoning: model.reasoning === true,
      vendor: model.vendor || vendorFor(model.id),
    }));
    // Only advertise DeepSeek models once a key is configured, so the picker
    // never offers a model the gateway cannot serve.
    const deepseekData = loadDeepSeekKey()
      ? deepseekModels.map((model) => ({
          id: model.id,
          type: "model",
          display_name:
            model.name && model.name !== model.id
              ? `${model.name} (${model.id})`
              : model.id,
          created_at: 0,
          context_length: model.context_length ?? null,
          supported_endpoints: ["/v1/messages"],
          vision: model.vision === true,
          reasoning: true,
          vendor: "DeepSeek",
        }))
      : [];
    const data = [...commandCodeData, ...deepseekData];
    res.setHeader("x-claude-desktop-shim-catalog", catalog.source);
    json(res, 200, {
      object: "list",
      data,
      has_more: false,
      first_id: data[0]?.id ?? routeModel,
      last_id: data[data.length - 1]?.id ?? routeModel,
    });
  }

  async function handleCountTokens(req, res) {
    let payload;
    try {
      payload = JSON.parse((await readBody(req)).toString("utf8"));
    } catch {
      json(res, 400, anthropicError("invalid_request_error", "Invalid JSON body."));
      return;
    }
    const text = JSON.stringify({
      system: payload.system || "",
      messages: payload.messages || [],
      tools: payload.tools || [],
    });
    json(res, 200, { input_tokens: Math.max(1, Math.ceil(text.length / 4)) });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

    if (req.method === "GET" && url.pathname === "/health") {
      json(res, 200, {
        ok: true,
        source: "commandcode",
        routeModel,
        upstreamModel: defaultUpstreamModel,
        commandCodeBaseUrl: baseUrl,
        hasAuth: Boolean(loadApiKey()),
        deepseek: {
          baseUrl: deepseekBaseUrl,
          models: deepseekModels.map((model) => model.id),
          hasAuth: Boolean(loadDeepSeekKey()),
          authFile: deepseekAuthFile,
        },
        aliases: Object.fromEntries(modelAliases),
        usage: usageTracker.snapshot(),
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/models") {
      await handleModels(res);
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/messages/count_tokens") {
      await handleCountTokens(req, res);
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/messages") {
      await handleMessages(req, res);
      return;
    }

    json(res, 404, anthropicError("not_found_error", "Route not found."));
  });

  server.on("clientError", (_error, socket) => {
    socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
  });

  return {
    server,
    config: {
      listenHost,
      listenPort,
      baseUrl,
      routeModel,
      defaultUpstreamModel,
      authFile,
      deepseekBaseUrl,
      deepseekAuthFile,
      deepseekModels,
    },
    getCatalog,
    resolveUpstreamModel,
    endpointFor,
    loadApiKey,
    loadDeepSeekKey,
    isDeepSeekModel,
    start() {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(listenPort, listenHost, () => {
          server.removeListener("error", reject);
          resolve(server.address());
        });
      });
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function usageFromJsonText(text) {
  try {
    return JSON.parse(text)?.usage;
  } catch {
    return undefined;
  }
}

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(entry).href;
  } catch {
    return false;
  }
}

export function startCommandCodeGateway(options = {}) {
  const gateway = createCommandCodeGateway(options);
  const {
    listenHost,
    listenPort,
    routeModel,
    defaultUpstreamModel,
    baseUrl,
    authFile,
    deepseekBaseUrl,
    deepseekAuthFile,
    deepseekModels,
  } = gateway.config;

  gateway.start().then(
    () => {
      console.error(
        `Command Code gateway listening on http://${listenHost}:${listenPort}`,
      );
      console.error(`Claude Desktop route model label: ${routeModel}`);
      console.error(`Command Code upstream model: ${defaultUpstreamModel}`);
      console.error(`Command Code upstream base: ${baseUrl}`);
      console.error(
        process.env.COMMANDCODE_API_KEY
          ? "Command Code auth: COMMANDCODE_API_KEY"
          : `Command Code auth: ${authFile}`,
      );
      console.error(
        `DeepSeek upstream base: ${deepseekBaseUrl} (${deepseekModels
          .map((model) => model.id)
          .join(", ")})`,
      );
      console.error(
        process.env.DEEPSEEK_API_KEY
          ? "DeepSeek auth: DEEPSEEK_API_KEY"
          : `DeepSeek auth: ${deepseekAuthFile}`,
      );
    },
    (error) => {
      console.error(
        `Command Code gateway failed to listen on ${listenHost}:${listenPort}: ${
          error?.message || String(error)
        }`,
      );
      process.exit(1);
    },
  );

  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, async () => {
      gateway.server.close();
      await delay(25);
      process.exit(0);
    });
  }

  return gateway;
}

if (isMainModule()) startCommandCodeGateway();
