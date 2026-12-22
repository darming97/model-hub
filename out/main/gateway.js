#!/usr/bin/env node
import http from "node:http";
import { n as buildMessagesUrl, t as buildAuthHeaders } from "./chunks/url-D8JGHMSb.js";
import crypto from "node:crypto";
// src/token-usage.mjs
function tokenCount$1(value) {
	const number = Number(value);
	if (!Number.isFinite(number) || number <= 0) return 0;
	return Math.trunc(number);
}
function normalizeUsage(usage) {
	if (!usage || typeof usage !== "object") return void 0;
	const inputTokens = tokenCount$1(usage.input_tokens ?? usage.prompt_tokens);
	const outputTokens = tokenCount$1(usage.output_tokens ?? usage.completion_tokens);
	const upstreamTotal = tokenCount$1(usage.total_tokens);
	const totalTokens = Math.max(upstreamTotal, inputTokens + outputTokens);
	if (!inputTokens && !outputTokens && !totalTokens) return void 0;
	return {
		input_tokens: inputTokens,
		output_tokens: outputTokens,
		total_tokens: totalTokens
	};
}
function createUsageTracker({ label = "", model = "" } = {}) {
	const startedAt = (/* @__PURE__ */ new Date()).toISOString();
	const total = {
		input_tokens: 0,
		output_tokens: 0,
		total_tokens: 0
	};
	let requests = 0;
	let last = null;
	function snapshot() {
		return {
			started_at: startedAt,
			requests,
			total: { ...total },
			last: last ? { ...last } : null
		};
	}
	function record(usage, meta = {}) {
		const normalized = normalizeUsage(usage);
		if (!normalized) return void 0;
		requests += 1;
		total.input_tokens += normalized.input_tokens;
		total.output_tokens += normalized.output_tokens;
		total.total_tokens += normalized.total_tokens;
		last = {
			at: (/* @__PURE__ */ new Date()).toISOString(),
			request: requests,
			model: meta.model || model,
			...normalized
		};
		const prefix = label ? `${label} ` : "";
		console.error(`${prefix}usage: input_tokens=${normalized.input_tokens} output_tokens=${normalized.output_tokens} total_tokens=${normalized.total_tokens} session_total_tokens=${total.total_tokens}`);
		return last;
	}
	return {
		record,
		snapshot
	};
}
// src/gateway/translate/translate.mjs
function tokenCount(value) {
	const number = Number(value);
	if (!Number.isFinite(number) || number <= 0) return 0;
	return Math.trunc(number);
}
var ANTHROPIC_ROLES = /* @__PURE__ */ new Set(["user", "assistant"]);
function contentBlocks(content) {
	if (typeof content === "string") return content ? [{
		type: "text",
		text: content
	}] : [];
	if (Array.isArray(content)) return content.filter(Boolean);
	return [];
}
function mergeContent(left, right) {
	return [...contentBlocks(left), ...contentBlocks(right)];
}
function normalizeAnthropicRequest(payload, onNormalize) {
	if (!payload || typeof payload !== "object") return payload;
	const messages = Array.isArray(payload.messages) ? payload.messages : void 0;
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
			entry = {
				...message,
				role
			};
			changed = true;
		}
		const previous = normalized[normalized.length - 1];
		if (previous && previous.role === role) {
			normalized[normalized.length - 1] = {
				...previous,
				content: mergeContent(previous.content, entry.content)
			};
			changed = true;
			continue;
		}
		normalized.push(entry);
	}
	if (!changed || normalized.length === 0) return payload;
	if (typeof onNormalize === "function") {
		const dropped = hoisted.length ? `, hoisted ${hoisted.length} system block(s)` : "";
		onNormalize(`normalized messages for upstream: ${messages.length} -> ${normalized.length}${dropped} (roles in: ${messages.map((m) => m?.role ?? "?").join(",")})`);
	}
	const result = {
		...payload,
		messages: normalized
	};
	if (hoisted.length) {
		const system = [...contentBlocks(payload.system), ...hoisted];
		if (system.length) result.system = system;
	}
	return result;
}
function mapStopReason(finishReason, hasToolCalls) {
	if (hasToolCalls) return "tool_use";
	switch (finishReason) {
		case "tool_calls": return "tool_use";
		case "length": return "max_tokens";
		case "content_filter": return "refusal";
		case "stop":
		case "end_turn":
		case void 0:
		case null: return "end_turn";
		default: return "end_turn";
	}
}
function usageToAnthropic(usage) {
	if (!usage || typeof usage !== "object") return {
		input_tokens: 0,
		output_tokens: 0
	};
	const input = tokenCount(usage.prompt_tokens ?? usage.input_tokens);
	const output = tokenCount(usage.completion_tokens ?? usage.output_tokens);
	const cached = tokenCount(usage.prompt_tokens_details?.cached_tokens ?? usage.cache_read_input_tokens);
	const result = {
		input_tokens: input,
		output_tokens: output
	};
	if (cached) result.cache_read_input_tokens = cached;
	return result;
}
function flattenText(content) {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return content == null ? "" : String(content);
	const chunks = [];
	for (const part of content) if (typeof part === "string") chunks.push(part);
	else if (part?.type === "text" && typeof part.text === "string") chunks.push(part.text);
	return chunks.join("");
}
function imagePartToOpenAI(part) {
	const source = part?.source;
	if (!source || typeof source !== "object") return void 0;
	if (source.type === "url" && typeof source.url === "string") return {
		type: "image_url",
		image_url: { url: source.url }
	};
	if (source.type === "base64" && typeof source.data === "string") return {
		type: "image_url",
		image_url: { url: `data:${source.media_type || "image/png"};base64,${source.data}` }
	};
}
function toolResultText(content) {
	if (typeof content === "string") return content;
	if (content == null) return "";
	if (!Array.isArray(content)) return String(content);
	const chunks = [];
	for (const part of content) if (typeof part === "string") chunks.push(part);
	else if (part?.type === "text" && typeof part.text === "string") chunks.push(part.text);
	else if (part?.type === "image") chunks.push("[image omitted: tool results are text-only on this route]");
	return chunks.join("");
}
function toolsToChat(tools) {
	if (!Array.isArray(tools) || !tools.length) return void 0;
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
				parameters: tool.input_schema && typeof tool.input_schema === "object" ? tool.input_schema : {
					type: "object",
					properties: {}
				}
			}
		});
	}
	return converted.length ? converted : void 0;
}
function toolChoiceToChat(toolChoice) {
	if (!toolChoice || typeof toolChoice !== "object") return void 0;
	if (toolChoice.type === "auto") return "auto";
	if (toolChoice.type === "any") return "required";
	if (toolChoice.type === "none") return "none";
	if (toolChoice.type === "tool" && typeof toolChoice.name === "string") return {
		type: "function",
		function: { name: toolChoice.name }
	};
}
function appendUserMessage(messages, content, ctx) {
	if (typeof content === "string") {
		messages.push({
			role: "user",
			content
		});
		return;
	}
	if (!Array.isArray(content)) {
		messages.push({
			role: "user",
			content: content == null ? "" : String(content)
		});
		return;
	}
	let pending = [];
	const flush = () => {
		if (!pending.length) return;
		if (pending.every((part) => part.type === "text")) {
			const text = pending.map((part) => part.text || "").join("");
			if (text) messages.push({
				role: "user",
				content: text
			});
		} else messages.push({
			role: "user",
			content: pending
		});
		pending = [];
	};
	for (const part of content) {
		if (!part || typeof part !== "object") continue;
		if (part.type === "tool_result") {
			flush();
			const toolUseId = typeof part.tool_use_id === "string" ? part.tool_use_id.trim() : "";
			if (toolUseId) messages.push({
				role: "tool",
				tool_call_id: toolUseId,
				content: toolResultText(part.content)
			});
			continue;
		}
		if (part.type === "text" && typeof part.text === "string") {
			pending.push({
				type: "text",
				text: part.text
			});
			continue;
		}
		if (part.type === "image") {
			const image = imagePartToOpenAI(part);
			if (image && ctx.allowVision) pending.push(image);
			else {
				if (!ctx.warnedVision.has(ctx.model)) {
					ctx.warnedVision.add(ctx.model);
					ctx.log(`Model ${ctx.model} is marked as not supporting vision; replacing image blocks with a text placeholder.`);
				}
				pending.push({
					type: "text",
					text: ctx.visionPlaceholder
				});
			}
			continue;
		}
	}
	flush();
}
function appendAssistantMessage(messages, content, ctx) {
	if (typeof content === "string") {
		messages.push({
			role: "assistant",
			content
		});
		return;
	}
	if (!Array.isArray(content)) {
		messages.push({
			role: "assistant",
			content: content == null ? "" : String(content)
		});
		return;
	}
	const texts = [];
	const toolCalls = [];
	for (const part of content) {
		if (!part || typeof part !== "object") continue;
		if (part.type === "text" && typeof part.text === "string") texts.push(part.text);
		else if (part.type === "tool_use") {
			const name = typeof part.name === "string" ? part.name.trim() : "";
			if (!name) continue;
			toolCalls.push({
				id: typeof part.id === "string" && part.id.trim() ? part.id.trim() : `call_${crypto.randomUUID().replace(/-/g, "")}`,
				type: "function",
				function: {
					name,
					arguments: JSON.stringify(part.input && typeof part.input === "object" ? part.input : {})
				}
			});
		}
	}
	const message = { role: "assistant" };
	const text = texts.join("");
	if (text) message.content = text;
	else message.content = toolCalls.length ? null : "";
	if (toolCalls.length) message.tool_calls = toolCalls;
	messages.push(message);
}
function anthropicToChatRequest(payload, model, options = {}) {
	const log = options.log || (() => {});
	const ctx = {
		model,
		allowVision: options.vision === true,
		visionPlaceholder: options.visionPlaceholder || `[image omitted: ${model} does not declare vision input support]`,
		warnedVision: options.warnedVision || /* @__PURE__ */ new Set(),
		log
	};
	const messages = [];
	const systemText = flattenText(payload?.system);
	if (systemText.trim()) messages.push({
		role: "system",
		content: systemText
	});
	const sourceMessages = Array.isArray(payload?.messages) ? payload.messages : [];
	for (const message of sourceMessages) {
		if (!message || typeof message !== "object") continue;
		if (message.role === "user") appendUserMessage(messages, message.content, ctx);
		else if (message.role === "assistant") appendAssistantMessage(messages, message.content, ctx);
	}
	if (!messages.some((message) => message.role !== "system")) messages.push({
		role: "user",
		content: ""
	});
	const body = {
		model,
		messages
	};
	if (payload?.max_tokens != null) body.max_tokens = payload.max_tokens;
	if (payload?.temperature != null) body.temperature = payload.temperature;
	if (payload?.top_p != null) body.top_p = payload.top_p;
	if (Array.isArray(payload?.stop_sequences) && payload.stop_sequences.length) body.stop = payload.stop_sequences;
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
	for (const part of content) if (typeof part === "string") chunks.push(part);
	else if (part?.type === "text" && typeof part.text === "string") chunks.push(part.text);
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
function chatResponseToAnthropic(payload, { model } = {}) {
	const choice = payload?.choices?.[0] || {};
	const message = choice.message || {};
	const content = [];
	const reasoning = message.reasoning_content ?? message.reasoning;
	if (typeof reasoning === "string" && reasoning.trim()) content.push({
		type: "thinking",
		thinking: reasoning,
		signature: ""
	});
	const text = messageText(message.content);
	if (text) content.push({
		type: "text",
		text
	});
	const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
	const toolUses = [];
	for (const call of toolCalls) {
		const name = typeof call?.function?.name === "string" ? call.function.name.trim() : "";
		if (!name) continue;
		toolUses.push({
			type: "tool_use",
			id: typeof call.id === "string" && call.id.trim() ? call.id.trim() : `call_${crypto.randomUUID().replace(/-/g, "")}`,
			name,
			input: parseToolArguments(call.function?.arguments)
		});
	}
	content.push(...toolUses);
	if (!content.length) content.push({
		type: "text",
		text: ""
	});
	return {
		id: typeof payload?.id === "string" && payload.id.trim() ? payload.id : `msg_${crypto.randomUUID().replace(/-/g, "")}`,
		type: "message",
		role: "assistant",
		model: model || payload?.model || "commandcode",
		content,
		stop_reason: mapStopReason(choice.finish_reason, toolUses.length > 0),
		stop_sequence: null,
		usage: usageToAnthropic(payload?.usage)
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
		if (line.startsWith("event:")) event = line.slice(6).trim();
		else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
	}
	return {
		event,
		data: data.join("\n")
	};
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
var AnthropicStreamWriter = class {
	constructor(res, { model }) {
		this.res = res;
		this.model = model;
		this.messageId = `msg_${crypto.randomUUID().replace(/-/g, "")}`;
		this.nextIndex = 0;
		this.started = false;
		this.thinkingOpen = false;
		this.thinkingIndex = void 0;
		this.textOpen = false;
		this.textIndex = void 0;
		this.textChars = 0;
		this.tools = /* @__PURE__ */ new Map();
		this.openBlocks = /* @__PURE__ */ new Set();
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
				usage: {
					input_tokens: 0,
					output_tokens: 0
				}
			}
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
			content_block: {
				type: "thinking",
				thinking: "",
				signature: ""
			}
		});
	}
	thinking(delta) {
		if (!delta) return;
		this.ensureThinkingBlock();
		writeSse(this.res, "content_block_delta", {
			type: "content_block_delta",
			index: this.thinkingIndex,
			delta: {
				type: "thinking_delta",
				thinking: delta
			}
		});
	}
	closeThinkingBlock() {
		if (!this.thinkingOpen) return;
		writeSse(this.res, "content_block_stop", {
			type: "content_block_stop",
			index: this.thinkingIndex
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
			content_block: {
				type: "text",
				text: ""
			}
		});
	}
	text(delta) {
		if (!delta) return;
		this.ensureTextBlock();
		this.textChars += delta.length;
		writeSse(this.res, "content_block_delta", {
			type: "content_block_delta",
			index: this.textIndex,
			delta: {
				type: "text_delta",
				text: delta
			}
		});
	}
	closeTextBlock() {
		if (!this.textOpen) return;
		writeSse(this.res, "content_block_stop", {
			type: "content_block_stop",
			index: this.textIndex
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
				id: void 0,
				name: void 0,
				buffered: "",
				opened: false,
				blockIndex: void 0
			};
			this.tools.set(index, state);
		}
		if (typeof call?.id === "string" && call.id.trim() && !state.id) state.id = call.id.trim();
		if (typeof call?.function?.name === "string" && call.function.name.trim()) state.name = call.function.name.trim();
		const fragment = typeof call?.function?.arguments === "string" ? call.function.arguments : "";
		if (!state.opened && state.name) this.openTool(state);
		if (state.opened) {
			if (fragment) writeSse(this.res, "content_block_delta", {
				type: "content_block_delta",
				index: state.blockIndex,
				delta: {
					type: "input_json_delta",
					partial_json: fragment
				}
			});
		} else state.buffered += fragment;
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
				input: {}
			}
		});
		if (state.buffered) {
			writeSse(this.res, "content_block_delta", {
				type: "content_block_delta",
				index: state.blockIndex,
				delta: {
					type: "input_json_delta",
					partial_json: state.buffered
				}
			});
			state.buffered = "";
		}
	}
	finish({ stopReason, usage } = {}) {
		this.start();
		for (const state of this.tools.values()) if (!state.opened) this.openTool(state);
		this.closeThinkingBlock();
		this.closeTextBlock();
		for (const index of [...this.openBlocks]) {
			writeSse(this.res, "content_block_stop", {
				type: "content_block_stop",
				index
			});
			this.openBlocks.delete(index);
		}
		if (!this.textChars && this.tools.size === 0) {
			this.ensureTextBlock();
			writeSse(this.res, "content_block_stop", {
				type: "content_block_stop",
				index: this.textIndex
			});
			this.openBlocks.delete(this.textIndex);
			this.textOpen = false;
		}
		const finalStop = this.tools.size > 0 && (!stopReason || stopReason === "end_turn") ? "tool_use" : stopReason || "end_turn";
		writeSse(this.res, "message_delta", {
			type: "message_delta",
			delta: {
				stop_reason: finalStop,
				stop_sequence: null
			},
			usage: usageToAnthropic(usage)
		});
		writeSse(this.res, "message_stop", { type: "message_stop" });
	}
	error(message) {
		this.start();
		this.closeThinkingBlock();
		this.closeTextBlock();
		writeSse(this.res, "error", {
			type: "error",
			error: {
				type: "api_error",
				message
			}
		});
	}
};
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
				const message = typeof payload.error === "string" ? payload.error : payload.error.message || JSON.stringify(payload.error);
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
			if (typeof delta.content === "string" && delta.content) writer.text(delta.content);
			else if (Array.isArray(delta.content)) {
				const text = messageText(delta.content);
				if (text) writer.text(text);
			}
			if (Array.isArray(delta.tool_calls)) for (const call of delta.tool_calls) writer.toolCallDelta(call);
			if (choice.finish_reason) finishReason = choice.finish_reason;
		}
		ctx.usageTracker.record(usage, { model: ctx.upstreamModel });
		writer.finish({
			stopReason: mapStopReason(finishReason, writer.tools.size > 0),
			usage
		});
		res.end();
	} catch (error) {
		if (res.writableEnded) return;
		writer.error(`Upstream stream failed: ${error?.message || String(error)}`);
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
		} catch {}
		if (!res.writableEnded) res.end();
		ctx.usageTracker.record(usage, { model: ctx.upstreamModel });
	}
}
function usageFromFrame(frame) {
	for (const rawLine of String(frame).split("\n")) {
		const line = rawLine.trim();
		if (!line.startsWith("data:")) continue;
		const body = line.slice(5).trim();
		if (!body || body === "[DONE]") continue;
		try {
			const payload = JSON.parse(body);
			const usage = payload?.usage || payload?.message?.usage;
			if (usage) return usage;
		} catch {}
	}
}
// src/gateway/server.ts
var MAX_BODY_BYTES = 16777216;
function anthropicError(type, message) {
	return {
		type: "error",
		error: {
			type,
			message
		}
	};
}
function sendJson(res, status, body, extraHeaders = {}) {
	if (res.headersSent || res.writableEnded) return;
	const payload = JSON.stringify(body);
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
		"content-length": String(Buffer.byteLength(payload)),
		...extraHeaders
	});
	res.end(payload);
}
function errorTypeForStatus(status) {
	switch (status) {
		case 400: return "invalid_request_error";
		case 401: return "authentication_error";
		case 403: return "permission_error";
		case 404: return "not_found_error";
		case 413: return "request_too_large";
		case 429: return "rate_limit_error";
		case 529: return "overloaded_error";
		default: return "api_error";
	}
}
async function readBody(req) {
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		size += buf.length;
		if (size > MAX_BODY_BYTES) throw new Error("BODY_TOO_LARGE");
		chunks.push(buf);
	}
	return Buffer.concat(chunks).toString("utf8");
}
function redactSecrets(text, secrets) {
	let result = text;
	for (const secret of secrets) if (secret && secret.length >= 3) result = result.split(secret).join("[redacted]");
	result = result.replace(/Bearer\s+[A-Za-z0-9._\-~+/=]+/gi, "Bearer [redacted]");
	result = result.replace(/\bsk-[A-Za-z0-9._\-]{6,}\b/g, "[redacted]");
	return result;
}
function upstreamErrorMessage(text) {
	try {
		const parsed = JSON.parse(text);
		const error = parsed.error;
		if (typeof error === "string" && error.trim()) return error.trim();
		if (error && typeof error === "object" && typeof error.message === "string") return error.message.trim();
		if (typeof parsed.message === "string" && parsed.message.trim()) return parsed.message.trim();
		if (typeof parsed.detail === "string" && parsed.detail.trim()) return parsed.detail.trim();
	} catch {}
	return text.trim().slice(0, 600) || "Upstream request failed";
}
function extractUsage(payload) {
	if (!payload || typeof payload !== "object") return void 0;
	const record = payload;
	return record.usage ?? record.message?.usage;
}
function recordJsonUsage(route, tracker, payload) {
	tracker.record(extractUsage(payload), {
		model: route.modelId,
		route: route.routeName
	});
}
function isEventStreamResponse(response) {
	return (response.headers.get("content-type") || "").toLowerCase().includes("text/event-stream");
}
function createGatewayServer(options = {}) {
	const host = options.host ?? "127.0.0.1";
	const initialRoutes = options.routes ?? [];
	let revision = initialRoutes.length ? 1 : 0;
	let routes = new Map(initialRoutes.map((route) => [route.routeName, route]));
	const fetchImpl = options.fetchImpl ?? fetch;
	const log = options.log ?? (() => {});
	const usageTracker = createUsageTracker({ label: "Model Hub" });
	const controllers = /* @__PURE__ */ new Set();
	let server;
	let address;
	let closing = false;
	function health() {
		return {
			ok: true,
			revision,
			routeCount: routes.size,
			usage: usageTracker.snapshot()
		};
	}
	function configure(nextRevision, nextRoutes) {
		routes = new Map(nextRoutes.map((route) => [route.routeName, route]));
		revision = nextRevision;
		log(`routes configured: revision=${revision} routes=${routes.size}`);
	}
	async function fetchUpstream(route, url, init) {
		return fetchImpl(url, init);
	}
	async function relayUpstreamFailure(res, route, upstream) {
		const raw = await upstream.text().catch(() => "");
		const secretList = [route.upstream.apiKey];
		const safeMessage = redactSecrets(upstreamErrorMessage(raw), secretList);
		const headers = {};
		const retryAfter = upstream.headers.get("retry-after");
		if (retryAfter) headers["retry-after"] = retryAfter;
		sendJson(res, upstream.status, anthropicError(errorTypeForStatus(upstream.status), safeMessage), headers);
	}
	async function handleMessages(req, res) {
		let rawBody;
		try {
			rawBody = await readBody(req);
		} catch (error) {
			const tooLarge = error instanceof Error && error.message === "BODY_TOO_LARGE";
			sendJson(res, tooLarge ? 413 : 400, anthropicError(tooLarge ? "request_too_large" : "invalid_request_error", tooLarge ? "Request body is too large." : "Could not read request body."));
			return;
		}
		let payload;
		try {
			const parsed = JSON.parse(rawBody);
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
			payload = parsed;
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
			usageTracker
		};
		try {
			const url = buildMessagesUrl({
				protocol: route.protocol,
				baseUrl: route.upstream.baseUrl
			});
			const headers = {
				"content-type": "application/json",
				accept: wantsStream ? "text/event-stream" : "application/json",
				...buildAuthHeaders(route.upstream.auth, route.upstream.apiKey)
			};
			if (route.protocol === "anthropic") {
				headers["anthropic-version"] = typeof req.headers["anthropic-version"] === "string" && req.headers["anthropic-version"].trim() ? req.headers["anthropic-version"] : "2023-06-01";
				if (typeof req.headers["anthropic-beta"] === "string" && req.headers["anthropic-beta"]) headers["anthropic-beta"] = req.headers["anthropic-beta"];
			}
			let upstreamBody;
			if (route.protocol === "anthropic") {
				const normalized = normalizeAnthropicRequest(payload, (message) => log(message));
				upstreamBody = JSON.stringify({
					...normalized,
					model: route.modelId
				});
			} else {
				const vision = route.capabilities?.vision !== false;
				const chat = anthropicToChatRequest(payload, route.modelId, {
					vision,
					log
				});
				upstreamBody = JSON.stringify(chat);
			}
			let upstream;
			try {
				upstream = await fetchUpstream(route, url, {
					method: "POST",
					headers,
					body: upstreamBody,
					signal: controller.signal
				});
			} catch {
				if (!controller.signal.aborted && !res.writableEnded) sendJson(res, 502, anthropicError("api_error", "Could not reach the configured model provider."));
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
						connection: "keep-alive"
					});
					await pipeAnthropicSse(upstream.body, res, ctx);
					return;
				}
				const text = await upstream.text();
				let parsed;
				try {
					parsed = text ? JSON.parse(text) : void 0;
				} catch {
					parsed = void 0;
				}
				if (parsed !== void 0) recordJsonUsage(route, usageTracker, parsed);
				if (!res.writableEnded) {
					res.writeHead(upstream.status, {
						"content-type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					res.end(text);
				}
				return;
			}
			if (wantsStream) {
				if (!upstream.body) {
					sendJson(res, 502, anthropicError("api_error", "Upstream returned an empty stream."));
					return;
				}
				res.writeHead(200, {
					"content-type": "text/event-stream; charset=utf-8",
					"cache-control": "no-cache, no-transform",
					connection: "keep-alive"
				});
				await streamChatAsAnthropic(upstream.body, res, ctx);
				return;
			}
			const text = await upstream.text();
			let parsed;
			try {
				parsed = text ? JSON.parse(text) : void 0;
			} catch {
				parsed = void 0;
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
	async function handle(req, res) {
		const url = new URL(req.url || "/", `http://${req.headers.host || host}`);
		if (req.method === "GET" && url.pathname === "/health") {
			sendJson(res, 200, health());
			return;
		}
		if (req.method === "GET" && url.pathname === "/v1/models") {
			sendJson(res, 200, { data: [...routes.values()].map((route) => ({
				id: route.routeName,
				type: "model"
			})) });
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
				handle(req, res).catch((error) => {
					log(`request handling error: ${error instanceof Error ? error.message : String(error)}`);
					if (!res.headersSent && !res.writableEnded) sendJson(res, 500, anthropicError("api_error", "Internal gateway error."));
					else if (!res.writableEnded) res.end();
				});
			});
			await new Promise((resolve, reject) => {
				server.once("error", reject);
				server.listen(options.port ?? 8787, host, () => {
					server.off("error", reject);
					resolve();
				});
			});
			const info = server.address();
			address = {
				host,
				port: info.port
			};
			log(`gateway listening on http://${address.host}:${address.port}`);
			return address;
		},
		async close() {
			closing = true;
			for (const controller of controllers) controller.abort();
			controllers.clear();
			if (!server) return;
			await new Promise((resolve) => {
				server.closeAllConnections?.();
				server.close(() => resolve());
			});
			server = void 0;
			address = void 0;
			closing = false;
		},
		configure,
		health,
		url() {
			return address ? `http://${address.host}:${address.port}` : void 0;
		}
	};
}
// src/gateway/index.ts
var port = process.parentPort;
if (!port) {
	console.error("model-hub gateway is started by the desktop app (Electron utilityProcess).");
	process.exitCode = 1;
} else {
	const args = process.argv.slice(2);
	const argValue = (flag) => {
		const index = args.indexOf(flag);
		return index >= 0 ? args[index + 1] : void 0;
	};
	const listenPort = Number(argValue("--port") ?? 8787);
	const gateway = createGatewayServer({
		host: argValue("--host") ?? "127.0.0.1",
		port: Number.isInteger(listenPort) && listenPort >= 0 ? listenPort : 8787,
		log: (message) => send({
			type: "log",
			level: "info",
			message
		})
	});
	function send(message) {
		try {
			port.postMessage(message);
		} catch {}
	}
	port.on("message", (event) => {
		const message = event?.data ?? event;
		if (!message || typeof message !== "object" || message.type !== "configure") return;
		try {
			if (!Array.isArray(message.routes)) throw new Error("routes missing");
			typeof message.port === "number" && gateway.url();
			gateway.configure(message.revision, message.routes);
			send({
				type: "configured",
				revision: message.revision
			});
		} catch (error) {
			send({
				type: "fatal",
				message: error instanceof Error ? error.message : String(error)
			});
		}
	});
	gateway.start().then((address) => {
		send({
			type: "ready",
			host: address.host,
			port: address.port
		});
	}).catch((error) => {
		send({
			type: "fatal",
			message: `gateway listen failed: ${error instanceof Error ? error.message : String(error)}`
		});
		process.exitCode = 1;
	});
	process.on("SIGTERM", () => {
		gateway.close().finally(() => process.exit(0));
	});
	process.on("disconnect", () => {
		gateway.close().finally(() => process.exit(0));
	});
}
export {};
