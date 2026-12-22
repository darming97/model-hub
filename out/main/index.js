import { BrowserWindow, Menu, Tray, app, ipcMain, nativeImage, safeStorage, utilityProcess } from "electron";
import { appendFileSync, mkdirSync } from "node:fs";
import path, { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { a as validateModelListUrl, i as normalizeBaseUrl, r as buildModelsUrl, t as buildAuthHeaders } from "./chunks/url-D8JGHMSb.js";
import { execFile } from "node:child_process";
import { chmod, mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { promisify } from "node:util";
// src/main/ipc.ts
function registerIpc(service, getWindow) {
	ipcMain.handle("modelDock:getSnapshot", () => service.getSnapshot());
	ipcMain.handle("modelDock:testProvider", (_event, draft) => service.testProvider(draft));
	ipcMain.handle("modelDock:saveProvider", (_event, draft, selectedModels) => service.saveProvider(draft, selectedModels));
	ipcMain.handle("modelDock:refreshProvider", (_event, id) => service.refreshProvider(id));
	ipcMain.handle("modelDock:removeProvider", (_event, id) => service.removeProvider(id));
	ipcMain.handle("modelDock:removeModel", (_event, providerId, modelId) => service.removeModel(providerId, modelId));
	ipcMain.handle("modelDock:applySlots", (_event, nextSlots) => service.applySlots(nextSlots));
	ipcMain.handle("modelDock:openClaude", () => service.openClaude());
	ipcMain.handle("modelDock:restoreOfficial", () => service.restoreOfficial());
	return service.subscribe((snapshot) => {
		const window = getWindow();
		if (window && !window.isDestroyed()) window.webContents.send("modelDock:snapshot", snapshot);
	});
}
// src/shared/contracts.ts
var SLOT_IDS = [
	"opus",
	"sonnet",
	"haiku"
];
var SLOT_ROUTE_NAMES = {
	opus: "claude-opus-5",
	sonnet: "claude-sonnet-5-5",
	haiku: "claude-haiku-5-5"
};
function buildDefaultSlots() {
	return {
		opus: {
			routeName: SLOT_ROUTE_NAMES.opus,
			modelRef: null
		},
		sonnet: {
			routeName: SLOT_ROUTE_NAMES.sonnet,
			modelRef: null
		},
		haiku: {
			routeName: SLOT_ROUTE_NAMES.haiku,
			modelRef: null
		}
	};
}
function createDefaultState() {
	return {
		schemaVersion: 1,
		providers: [],
		slots: buildDefaultSlots(),
		settings: {
			host: "127.0.0.1",
			port: 8787,
			launchAtLogin: false
		}
	};
}
z.enum([
	"opus",
	"sonnet",
	"haiku"
]);
var providerProtocolSchema = z.enum(["anthropic", "openai"]);
var providerAuthSchema = z.discriminatedUnion("kind", [z.object({ kind: z.literal("none") }).strict(), z.object({
	kind: z.literal("apiKey"),
	style: z.enum(["bearer", "x-api-key"])
}).strict()]);
var modelCapabilitiesSchema = z.object({
	vision: z.boolean().optional(),
	reasoning: z.boolean().optional(),
	contextLength: z.number().int().positive().optional()
}).strict();
var storedModelSchema = z.object({
	id: z.string().trim().min(1),
	displayName: z.string().trim().min(1).optional(),
	origin: z.enum(["discovered", "manual"]),
	protocol: providerProtocolSchema.optional(),
	capabilities: modelCapabilitiesSchema.optional()
}).strict();
storedModelSchema.omit({ origin: true }).extend({ origin: z.literal("discovered").optional() }).strict();
var credentialInputSchema = z.discriminatedUnion("action", [
	z.object({ action: z.literal("keep") }).strict(),
	z.object({
		action: z.literal("set"),
		apiKey: z.string().trim().min(1)
	}).strict(),
	z.object({ action: z.literal("clear") }).strict()
]);
var providerDraftSchema = z.object({
	providerId: z.string().trim().min(1).optional(),
	name: z.string().trim().min(1).max(80),
	protocol: providerProtocolSchema,
	baseUrl: z.string().trim().min(1).max(2048),
	auth: providerAuthSchema,
	modelListUrl: z.string().trim().min(1).max(2048).optional(),
	note: z.string().trim().max(200).optional(),
	discoveryParser: z.enum(["commandcode"]).optional(),
	credential: credentialInputSchema.optional()
}).strict();
var providerValidationSchema = z.object({
	ok: z.boolean(),
	checkedAt: z.string().min(1),
	code: z.string().optional(),
	message: z.string().optional()
}).strict();
var providerSchema = z.object({
	id: z.string().trim().min(1),
	name: z.string().trim().min(1).max(80),
	protocol: providerProtocolSchema,
	baseUrl: z.string().trim().min(1).max(2048),
	auth: providerAuthSchema,
	modelListUrl: z.string().trim().min(1).max(2048).optional(),
	note: z.string().trim().max(200).optional(),
	discoveryParser: z.enum(["commandcode"]).optional(),
	models: z.array(storedModelSchema),
	lastValidation: providerValidationSchema.optional(),
	createdAt: z.string().min(1),
	updatedAt: z.string().min(1)
}).strict();
var modelRefSchema = z.object({
	providerId: z.string().trim().min(1),
	modelId: z.string().trim().min(1)
}).strict();
var slotStateSchema = z.object({
	routeName: z.string().trim().min(1),
	modelRef: modelRefSchema.nullable()
}).strict();
var slotsSchema = z.object({
	opus: slotStateSchema,
	sonnet: slotStateSchema,
	haiku: slotStateSchema
}).strict();
var appSettingsSchema = z.object({
	host: z.literal("127.0.0.1"),
	port: z.number().int().min(1024).max(65535),
	launchAtLogin: z.boolean()
}).strict();
var appStateSchema = z.object({
	schemaVersion: z.literal(1),
	providers: z.array(providerSchema),
	slots: slotsSchema,
	settings: appSettingsSchema
}).strict();
z.object({
	status: z.enum([
		"applied",
		"applied_restart_pending",
		"applied_claude_not_running",
		"failed"
	]),
	slots: slotsSchema.optional(),
	appliedAt: z.string().optional(),
	warnings: z.array(z.object({
		code: z.string(),
		message: z.string(),
		details: z.string().optional()
	}).strict()).optional(),
	error: z.object({
		code: z.string(),
		message: z.string(),
		details: z.string().optional()
	}).strict().optional()
}).strict();
// src/main/providers/commandcode.ts
var FALLBACK_SNAPSHOT = [
	{
		"id": "claude-sonnet-5-5",
		"name": "Claude Sonnet 5.5",
		"vendor": "Anthropic",
		"context_length": 1e6,
		"supported_endpoints": ["/messages"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "claude-sonnet-5",
		"name": "Claude Sonnet 5",
		"vendor": "Anthropic",
		"context_length": 1e6,
		"supported_endpoints": ["/messages"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "claude-sonnet-4-6",
		"name": "Claude Sonnet 4.6",
		"vendor": "Anthropic",
		"context_length": 1e6,
		"supported_endpoints": ["/messages"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "claude-fable-5-1",
		"name": "Claude Fable 5.1",
		"vendor": "Anthropic",
		"context_length": 1e6,
		"supported_endpoints": ["/messages"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "claude-fable-5",
		"name": "Claude Fable 5",
		"vendor": "Anthropic",
		"context_length": 1e6,
		"supported_endpoints": ["/messages"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "claude-opus-5-5",
		"name": "Claude Opus 5.5",
		"vendor": "Anthropic",
		"context_length": 1e6,
		"supported_endpoints": ["/messages"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "claude-opus-5",
		"name": "Claude Opus 5",
		"vendor": "Anthropic",
		"context_length": 1e6,
		"supported_endpoints": ["/messages"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "claude-opus-4-8",
		"name": "Claude Opus 4.8",
		"vendor": "Anthropic",
		"context_length": 1e6,
		"supported_endpoints": ["/messages"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "claude-opus-4-7",
		"name": "Claude Opus 4.7",
		"vendor": "Anthropic",
		"context_length": 1e6,
		"supported_endpoints": ["/messages"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "claude-haiku-5-5",
		"name": "Claude Haiku 5.5",
		"vendor": "Anthropic",
		"context_length": 1e6,
		"supported_endpoints": ["/messages"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "claude-haiku-4-5-20251001",
		"name": "Claude Haiku 4.5",
		"vendor": "Anthropic",
		"context_length": 2e5,
		"supported_endpoints": ["/messages"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "gpt-6-astra",
		"name": "GPT-6 Astra",
		"vendor": "OpenAI",
		"context_length": 105e4,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "gpt-6.1-sol",
		"name": "GPT-6.1 Sol",
		"vendor": "OpenAI",
		"context_length": 105e4,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "gpt-6.1-terra",
		"name": "GPT-6.1 Terra",
		"vendor": "OpenAI",
		"context_length": 105e4,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "gpt-6-sol",
		"name": "GPT-6 Sol",
		"vendor": "OpenAI",
		"context_length": 105e4,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "gpt-6-luna",
		"name": "GPT-6 Luna",
		"vendor": "OpenAI",
		"context_length": 105e4,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "gpt-5.6-sol",
		"name": "GPT-5.6 Sol",
		"vendor": "OpenAI",
		"context_length": 105e4,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "gpt-5.6-terra",
		"name": "GPT-5.6 Terra",
		"vendor": "OpenAI",
		"context_length": 105e4,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "gpt-5.6-luna",
		"name": "GPT-5.6 Luna",
		"vendor": "OpenAI",
		"context_length": 105e4,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "gpt-5.5",
		"name": "GPT-5.5",
		"vendor": "OpenAI",
		"context_length": 4e5,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "gpt-5.4",
		"name": "GPT-5.4",
		"vendor": "OpenAI",
		"context_length": 4e5,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "gpt-5.3-codex",
		"name": "GPT-5.3 Codex",
		"vendor": "OpenAI",
		"context_length": 4e5,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "gpt-5.4-mini",
		"name": "GPT-5.4 Mini",
		"vendor": "OpenAI",
		"context_length": 4e5,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "deepseek/deepseek-v4-pro",
		"name": "DeepSeek V4 Pro (latest)",
		"vendor": "deepseek",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "deepseek/deepseek-v4-flash",
		"name": "DeepSeek V4 Flash (latest)",
		"vendor": "deepseek",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "deepseek/deepseek-v4-flash-vision-exp",
		"name": "DeepSeek V4 Flash Vision (exp)",
		"vendor": "deepseek",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "deepseek/deepseek-v4-flash-fast",
		"name": "DeepSeek V4 Flash Fast",
		"vendor": "deepseek",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions"],
		"vision": false,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "deepseek/deepseek-v4.1-flash",
		"name": "DeepSeek V4.1 Flash (latest)",
		"vendor": "deepseek",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "deepseek/deepseek-v4.1-flash-fast",
		"name": "DeepSeek V4.1 Flash Fast (latest)",
		"vendor": "deepseek",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "moonshotai/Kimi-K3.1-Pro",
		"name": "Kimi K3.1 Pro",
		"vendor": "moonshotai",
		"context_length": 1048576,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "moonshotai/Kimi-K3",
		"name": "Kimi K3",
		"vendor": "moonshotai",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "moonshotai/Kimi-K2.7-Code",
		"name": "Kimi K2.7 Code",
		"vendor": "moonshotai",
		"context_length": 256e3,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "moonshotai/Kimi-K2.7-Code-Highspeed",
		"name": "Kimi K2.7 Code HighSpeed",
		"vendor": "moonshotai",
		"context_length": 262e3,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "moonshotai/Kimi-K2.6",
		"name": "Kimi K2.6",
		"vendor": "moonshotai",
		"context_length": 256e3,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "moonshotai/Kimi-K2.5",
		"name": "Kimi K2.5",
		"vendor": "moonshotai",
		"context_length": 256e3,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "z-ai/glm-5.3-flash",
		"name": "GLM-5.3 Flash",
		"vendor": "z-ai",
		"context_length": 1048576,
		"supported_endpoints": ["/chat/completions"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "z-ai/glm-5.3-flashx",
		"name": "GLM-5.3 FlashX",
		"vendor": "z-ai",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "zai-org/GLM-5.3",
		"name": "GLM-5.3",
		"vendor": "zai-org",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions"],
		"vision": false,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "zai-org/GLM-5.2",
		"name": "GLM-5.2",
		"vendor": "zai-org",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "zai-org/GLM-5.2-Fast",
		"name": "GLM-5.2 Fast",
		"vendor": "zai-org",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "zai-org/GLM-5.1",
		"name": "GLM-5.1",
		"vendor": "zai-org",
		"context_length": 2e5,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "zai-org/GLM-5",
		"name": "GLM-5",
		"vendor": "zai-org",
		"context_length": 2e5,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "minimax/minimax-m3.1-flash",
		"name": "MiniMax M3.1 Flash",
		"vendor": "minimax",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "MiniMaxAI/MiniMax-M3",
		"name": "MiniMax M3",
		"vendor": "MiniMaxAI",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "MiniMaxAI/MiniMax-M2.7",
		"name": "MiniMax M2.7",
		"vendor": "MiniMaxAI",
		"context_length": 2e5,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "MiniMaxAI/MiniMax-M2.5",
		"name": "MiniMax M2.5",
		"vendor": "MiniMaxAI",
		"context_length": 2e5,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "ornith/ornith-1.5-122b",
		"name": "Ornith 1.5 122B",
		"vendor": "ornith",
		"context_length": 262144,
		"supported_endpoints": ["/chat/completions"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "xiaomi/mimo-v2.6-pro",
		"name": "MiMo V2.6 Pro",
		"vendor": "xiaomi",
		"context_length": 1048576,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "xiaomi/mimo-v2.6-pro-ultraspeed",
		"name": "MiMo V2.6 Pro UltraSpeed",
		"vendor": "xiaomi",
		"context_length": 1048576,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "xiaomi/mimo-v2.6-flash",
		"name": "MiMo V2.6 Flash",
		"vendor": "xiaomi",
		"context_length": 1048576,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "Qwen/Qwen3.8-Omni-Flash",
		"name": "Qwen 3.8 Omni Flash",
		"vendor": "Qwen",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "Qwen/Qwen3.8-Max-Prime",
		"name": "Qwen 3.8 Max Prime",
		"vendor": "Qwen",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "Qwen/Qwen3.8-Max-0902",
		"name": "Qwen 3.8 Max 0902",
		"vendor": "Qwen",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "Qwen/Qwen3.8-Max",
		"name": "Qwen 3.8 Max",
		"vendor": "Qwen",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "Qwen/Qwen3.8-27B",
		"name": "Qwen 3.8 27B",
		"vendor": "Qwen",
		"context_length": 262144,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "Qwen/Qwen3.8-Flash",
		"name": "Qwen 3.8 Flash",
		"vendor": "Qwen",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "Qwen/Qwen3.7-Max",
		"name": "Qwen 3.7 Max",
		"vendor": "Qwen",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "Qwen/Qwen3.7-Plus",
		"name": "Qwen 3.7 Plus",
		"vendor": "Qwen",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "Qwen/Qwen3.7-Flash",
		"name": "Qwen 3.7 Flash",
		"vendor": "Qwen",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "Qwen/Qwen3.6-Max-Preview",
		"name": "Qwen 3.6 Max Preview",
		"vendor": "Qwen",
		"context_length": 2e5,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "Qwen/Qwen3.6-Plus",
		"name": "Qwen 3.6 Plus",
		"vendor": "Qwen",
		"context_length": 2e5,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "meituan/LongCat-2.0",
		"name": "LongCat 2.0",
		"vendor": "meituan",
		"context_length": 1048576,
		"supported_endpoints": ["/chat/completions"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "stepfun/Step-5-Preview",
		"name": "Step 5 Preview",
		"vendor": "stepfun",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "stepfun/Step-3.7-Flash",
		"name": "Step 3.7 Flash",
		"vendor": "stepfun",
		"context_length": 256e3,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "stepfun/Step-3.5-Flash",
		"name": "Step 3.5 Flash",
		"vendor": "stepfun",
		"context_length": 262144,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "tencent/hy3-paid",
		"name": "Tencent Hy3",
		"vendor": "tencent",
		"context_length": 262144,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "tencent/hy4-preview",
		"name": "Tencent Hy4 Preview",
		"vendor": "tencent",
		"context_length": 1048576,
		"supported_endpoints": ["/chat/completions"],
		"vision": false,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "google/gemini-4-argon",
		"name": "Gemini 4 Argon",
		"vendor": "google",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "google/gemini-3.8-flash",
		"name": "Gemini 3.8 Flash",
		"vendor": "google",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "google/gemini-3.7-flash",
		"name": "Gemini 3.7 Flash",
		"vendor": "google",
		"context_length": 1048576,
		"supported_endpoints": ["/chat/completions"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "google/gemini-3.6-flash",
		"name": "Gemini 3.6 Flash",
		"vendor": "google",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "google/gemini-3.5-flash",
		"name": "Gemini 3.5 Flash",
		"vendor": "google",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "google/gemini-3.5-flash-lite",
		"name": "Gemini 3.5 Flash Lite",
		"vendor": "google",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "google/gemini-3.1-flash-lite",
		"name": "Gemini 3.1 Flash Lite",
		"vendor": "google",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "sakana/fugu-ultra",
		"name": "Fugu Ultra",
		"vendor": "sakana",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "nvidia/nemotron-3-ultra-550b-a55b",
		"name": "Nemotron 3 Ultra",
		"vendor": "nvidia",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "nvidia/nemotron-3.5-super-vl",
		"name": "Nemotron 3.5 Super VL",
		"vendor": "nvidia",
		"context_length": 262144,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "thinkingmachines/inkling",
		"name": "Inkling",
		"vendor": "thinkingmachines",
		"context_length": 256e3,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "thinkingmachines/inkling-small",
		"name": "Inkling Small",
		"vendor": "thinkingmachines",
		"context_length": 1e6,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "stealth/glyph-cluster:free",
		"name": "Glyph Cluster",
		"vendor": "stealth",
		"context_length": 256e3,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "reflection/beam:free",
		"name": "Beam 1.0",
		"vendor": "reflection",
		"context_length": 1048576,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "poolside/laguna-s-2.1-free",
		"name": "Laguna S 2.1",
		"vendor": "poolside",
		"context_length": 256e3,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "inclusionai/ling-3.1-flash",
		"name": "Ling 3.1 Flash",
		"vendor": "inclusionai",
		"context_length": 262144,
		"supported_endpoints": ["/chat/completions"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "meta/muse-spark-1.1",
		"name": "Muse Spark 1.1",
		"vendor": "meta",
		"context_length": 1048576,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "meta/muse-spark-1.2",
		"name": "Muse Spark 1.2",
		"vendor": "meta",
		"context_length": 1048576,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "meta/muse-spark-1.2-contributor",
		"name": "Muse Spark 1.2 Contributor",
		"vendor": "meta",
		"context_length": 1048576,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "meta/muse-spark-1.3",
		"name": "Muse Spark 1.3",
		"vendor": "meta",
		"context_length": 1048576,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "meta/muse-spark-1.3-contributor",
		"name": "Muse Spark 1.3 Contributor",
		"vendor": "meta",
		"context_length": 1048576,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "meta/muse-spark-open",
		"name": "Muse Spark Open",
		"vendor": "meta",
		"context_length": 1048576,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": false,
		"vision_source": "assumed-no",
		"reasoning": false,
		"reasoning_source": "assumed-no"
	},
	{
		"id": "meta/muse-wonder-1.0",
		"name": "Muse Wonder",
		"vendor": "meta",
		"context_length": 1048576,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "xai/grok-4.5",
		"name": "Grok 4.5",
		"vendor": "xai",
		"context_length": 5e5,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "xai/grok-4.6",
		"name": "Grok 4.6",
		"vendor": "xai",
		"context_length": 5e5,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "xai/grok-4.7",
		"name": "Grok 4.7",
		"vendor": "xai",
		"context_length": 5e5,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	},
	{
		"id": "mistral/mistral-large-4",
		"name": "Mistral Large 4",
		"vendor": "mistral",
		"context_length": 524288,
		"supported_endpoints": ["/chat/completions", "/responses"],
		"vision": true,
		"vision_source": "models.dev",
		"reasoning": true,
		"reasoning_source": "models.dev"
	}
];
function asRecord(value) {
	return value && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function stringList(value) {
	if (!Array.isArray(value)) return [];
	return value.filter((entry) => typeof entry === "string");
}
function positiveInt(value) {
	const number = Number(value);
	return Number.isFinite(number) && number > 0 ? Math.trunc(number) : void 0;
}
function snapshotIdSet(snapshot) {
	return new Map(snapshot.map((model) => [model.id, model]));
}
/**
* Command Code exposes one catalog containing both Anthropic-style Claude
* models and OpenAI-compatible models. The catalog's supported_endpoints is
* authoritative for which transport a model must use.
*/
function parseCommandCodeCatalog(payload, snapshot = FALLBACK_SNAPSHOT) {
	const record = asRecord(payload);
	const entries = Array.isArray(payload) ? payload : Array.isArray(record?.data) ? record.data : void 0;
	if (!entries) throw new Error("Invalid Command Code model list response");
	const known = snapshotIdSet(snapshot);
	const seen = /* @__PURE__ */ new Set();
	const models = [];
	for (const entry of entries) {
		const item = asRecord(entry);
		if (!item) continue;
		const id = typeof item.id === "string" ? item.id.trim() : "";
		if (!id || seen.has(id)) continue;
		const info = known.get(id);
		const endpoints = stringList(item.supported_endpoints);
		const effectiveEndpoints = endpoints.length ? endpoints : stringList(info?.supported_endpoints);
		let protocol;
		if (effectiveEndpoints.includes("/messages")) protocol = void 0;
		else if (effectiveEndpoints.includes("/chat/completions")) protocol = "openai";
		else continue;
		const nameValue = item.name ?? item.display_name ?? info?.name;
		const displayName = typeof nameValue === "string" && nameValue.trim() && nameValue.trim() !== id ? nameValue.trim() : void 0;
		const capabilities = {};
		if (info && typeof info.vision === "boolean") capabilities.vision = info.vision;
		if (info && typeof info.reasoning === "boolean") capabilities.reasoning = info.reasoning;
		const contextLength = positiveInt(item.context_length) ?? positiveInt(info?.context_length);
		if (contextLength) capabilities.contextLength = contextLength;
		const model = { id };
		if (displayName) model.displayName = displayName;
		if (protocol) model.protocol = protocol;
		if (Object.keys(capabilities).length) model.capabilities = capabilities;
		seen.add(id);
		models.push(model);
	}
	return models;
}
// src/main/providers/discover.ts
function failure(code, message) {
	return {
		ok: false,
		code,
		message
	};
}
function normalizeDisplayName(value, id) {
	if (typeof value !== "string") return void 0;
	const text = value.trim();
	if (!text || text === id) return void 0;
	return text;
}
function parseModelList(payload, _protocol) {
	const record = asRecord(payload);
	if (!record || !Array.isArray(record.data)) throw new Error("Invalid model list response");
	const seen = /* @__PURE__ */ new Set();
	const models = [];
	for (const raw of record.data) {
		const entry = asRecord(raw);
		if (!entry) continue;
		const id = typeof entry.id === "string" ? entry.id.trim() : "";
		if (!id || seen.has(id)) continue;
		const displayName = normalizeDisplayName(entry.display_name ?? entry.name ?? void 0, id);
		const capabilities = {};
		const contextLength = positiveInt(entry.context_length ?? entry.context_window);
		if (contextLength) capabilities.contextLength = contextLength;
		if (typeof entry.vision === "boolean") capabilities.vision = entry.vision;
		if (typeof entry.reasoning === "boolean") capabilities.reasoning = entry.reasoning;
		const model = { id };
		if (displayName) model.displayName = displayName;
		if (Object.keys(capabilities).length) model.capabilities = capabilities;
		seen.add(id);
		models.push(model);
	}
	return models;
}
async function discoverProvider(draft, deps = {}) {
	if (!String(draft.name ?? "").trim()) return failure("invalid_name", "请填写平台名称。");
	const baseResult = normalizeBaseUrl(draft.baseUrl);
	if (!baseResult.ok) return failure("invalid_url", baseResult.error.message);
	const baseUrl = baseResult.value;
	const listOverride = validateModelListUrl(draft.modelListUrl);
	if (!listOverride.ok) return failure("invalid_url", "模型列表地址格式不正确。");
	let apiKey;
	if (draft.auth.kind === "apiKey") {
		const credential = draft.credential;
		if (credential?.action === "clear") return failure("api_key_required", "这个平台需要 API Key。");
		if (credential?.action === "set") apiKey = credential.apiKey.trim();
		else {
			if (!draft.providerId) return failure("api_key_required", "请填写 API Key。");
			apiKey = deps.resolveKey?.(draft)?.trim();
		}
		if (!apiKey) return failure("api_key_required", "请填写 API Key。");
	}
	const url = buildModelsUrl({
		protocol: draft.protocol,
		baseUrl,
		modelListUrl: listOverride.value
	});
	const headers = {
		accept: "application/json",
		...buildAuthHeaders(draft.auth, apiKey)
	};
	if (draft.protocol === "anthropic") headers["anthropic-version"] = "2023-06-01";
	const fetchImpl = deps.fetchImpl ?? fetch;
	const controller = new AbortController();
	const timeoutMs = deps.timeoutMs ?? 15e3;
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	let response;
	try {
		response = await fetchImpl(url, {
			method: "GET",
			headers,
			signal: controller.signal
		});
	} catch (error) {
		const aborted = controller.signal.aborted;
		const causeName = error && typeof error === "object" && "name" in error ? String(error.name) : "";
		if (aborted || causeName === "AbortError" || causeName === "TimeoutError") return failure("unreachable", "连接平台超时，请检查网络或稍后重试。");
		return failure("unreachable", "无法连接这个平台，请检查地址和网络。");
	} finally {
		clearTimeout(timer);
	}
	if (!response.ok) {
		if (response.status === 401 || response.status === 403) return draft.auth.kind === "none" ? failure("auth_required", "这个平台需要 API Key，请改用需要鉴权的接入方式。") : failure("auth_failed", "这个 Key 没有通过平台验证，或者没有权限读取模型。");
		if (response.status === 404 || response.status === 405) return failure("model_list_unsupported", "平台没有提供模型列表，可以手动填写模型 ID。");
		if (response.status === 429) return failure("rate_limited", "平台限流了，请稍后再试。");
		return failure("invalid_response", `平台返回了 HTTP ${response.status}，未能读取模型列表。`);
	}
	let payload;
	try {
		payload = await response.json();
	} catch {
		return failure("invalid_response", "平台返回的内容不是有效的 JSON，未能读取模型列表。");
	}
	let models;
	try {
		if (draft.discoveryParser === "commandcode") models = parseCommandCodeCatalog(payload, deps.commandCodeSnapshot);
		else models = parseModelList(payload, draft.protocol);
	} catch {
		return failure("invalid_response", "平台返回的模型列表格式无法识别。");
	}
	const warnings = [];
	if (draft.auth.kind === "none" && models.length === 0) warnings.push("平台没有返回可用的模型。");
	const authUnsaved = draft.auth.kind === "apiKey" && (draft.credential?.action === "set" || !draft.providerId);
	return {
		ok: true,
		models,
		warnings,
		...authUnsaved ? { authUnsaved: true } : {}
	};
}
// src/main/services/provider-service.ts
function fail$2(code, message) {
	return {
		ok: false,
		error: {
			code,
			message
		}
	};
}
function testFail(code, message) {
	return {
		ok: false,
		code,
		message
	};
}
function normalizeCapabilities(input) {
	if (!input) return void 0;
	const out = {};
	if (typeof input.vision === "boolean") out.vision = input.vision;
	if (typeof input.reasoning === "boolean") out.reasoning = input.reasoning;
	if (Number.isInteger(input.contextLength) && (input.contextLength ?? 0) > 0) out.contextLength = input.contextLength;
	return Object.keys(out).length ? out : void 0;
}
var ProviderService = class {
	secretStore;
	discover;
	now;
	newId;
	constructor(options) {
		this.secretStore = options.secretStore;
		this.discover = options.discover ?? discoverProvider;
		this.now = options.now ?? (() => /* @__PURE__ */ new Date());
		this.newId = options.newId ?? (() => randomUUID());
	}
	async storedKey(provider) {
		if (!provider || provider.auth.kind !== "apiKey") return void 0;
		const result = await this.secretStore.get(provider.id);
		return result.ok ? result.value : void 0;
	}
	validateDraft(draft) {
		const parsed = providerDraftSchema.safeParse(draft);
		if (!parsed.success) {
			const message = parsed.error.issues[0]?.message ?? "平台配置不完整。";
			return fail$2(message.includes("apiKey") || message.includes("apiKey") ? "api_key_required" : "invalid_state", message);
		}
		return {
			ok: true,
			value: parsed.data
		};
	}
	async testProvider(state, rawDraft) {
		const validated = this.validateDraft(rawDraft);
		if (!validated.ok) return testFail(validated.error.code, validated.error.message);
		const draft = validated.value;
		const existing = draft.providerId ? state.providers.find((p) => p.id === draft.providerId) : void 0;
		let stored;
		if (draft.auth.kind === "apiKey" && draft.credential?.action !== "set") {
			if (draft.credential?.action === "clear") return testFail("api_key_required", "这个平台需要 API Key。");
			if (!draft.providerId || !existing) return testFail("api_key_required", "请填写 API Key。");
			stored = await this.storedKey(existing);
			if (!stored) return testFail("api_key_required", "没有可用的已保存 Key，请重新填写。");
		}
		const deps = {
			resolveKey: () => stored,
			now: this.now
		};
		return this.discover(draft, deps);
	}
	async saveProvider(state, rawDraft, selectedModels) {
		const validated = this.validateDraft(rawDraft);
		if (!validated.ok) return validated;
		const draft = validated.value;
		const existing = draft.providerId ? state.providers.find((p) => p.id === draft.providerId) : void 0;
		if (draft.providerId && !existing) return fail$2("not_found", "要更新的平台不存在。");
		if (!Array.isArray(selectedModels) || selectedModels.length === 0) return fail$2("invalid_state", "至少选择一个模型加入模型库。");
		const base = normalizeBaseUrl(draft.baseUrl);
		if (!base.ok) return base;
		const listUrl = validateModelListUrl(draft.modelListUrl);
		if (!listUrl.ok) return listUrl;
		const existingHasKey = existing ? await this.secretStore.has(existing.id) : false;
		const existingKey = await this.storedKey(existing);
		if (draft.auth.kind === "none") {
			if (existingHasKey && draft.credential?.action !== "clear") return fail$2("invalid_state", "移除已保存的 Key 必须显式确认。");
		} else if (draft.credential?.action === "clear") return fail$2("api_key_required", "需要 API Key 的平台不能直接清空 Key。");
		else if (draft.credential?.action === "set") {
			if (!draft.credential.apiKey.trim()) return fail$2("api_key_required", "请填写 API Key。");
		} else if (!existing || !existingKey) return fail$2("api_key_required", "请填写 API Key。");
		let storedKey = draft.auth.kind === "apiKey" ? existingKey ?? void 0 : void 0;
		let newKey = draft.credential?.action === "set" ? draft.credential.apiKey.trim() : void 0;
		let testDraft = { ...draft };
		if (draft.auth.kind === "none") testDraft = {
			...draft,
			credential: { action: "clear" }
		};
		else if (newKey) testDraft = {
			...draft,
			credential: {
				action: "set",
				apiKey: newKey
			}
		};
		else testDraft = {
			...draft,
			credential: { action: "keep" }
		};
		const testResult = await this.discover(testDraft, {
			resolveKey: () => storedKey,
			now: this.now
		});
		const manualSelected = selectedModels.filter((model) => model?.origin === "manual");
		if (!testResult.ok && !(testResult.code === "model_list_unsupported" && manualSelected.length > 0)) return fail$2(testResult.code, testResult.message);
		const discoveredById = new Map((testResult.ok ? testResult.models : []).map((model) => [model.id, model]));
		const normalized = [];
		const seen = /* @__PURE__ */ new Set();
		for (const raw of selectedModels) {
			if (!raw || typeof raw !== "object" || typeof raw.id !== "string") return fail$2("invalid_state", "模型列表包含无效条目。");
			const id = raw.id.trim();
			if (!id || seen.has(id)) continue;
			if (raw.origin === "discovered") {
				const canonical = discoveredById.get(id);
				if (!canonical) return fail$2("invalid_state", "所选模型不在本次平台返回的模型列表中。");
				normalized.push({
					...canonical,
					id,
					origin: "discovered"
				});
			} else if (raw.origin === "manual") {
				const candidate = {
					id,
					origin: "manual",
					...raw.displayName?.trim() ? { displayName: raw.displayName.trim() } : {},
					...raw.protocol === "anthropic" || raw.protocol === "openai" ? { protocol: raw.protocol } : {},
					...normalizeCapabilities(raw.capabilities) ? { capabilities: normalizeCapabilities(raw.capabilities) } : {}
				};
				const parsed = storedModelSchema.safeParse(candidate);
				if (!parsed.success) return fail$2("invalid_state", "手动填写的模型 ID 无效。");
				normalized.push(parsed.data);
			} else return fail$2("invalid_state", "模型来源无效。");
			seen.add(id);
		}
		if (normalized.length === 0) return fail$2("invalid_state", "至少选择一个模型加入模型库。");
		const id = existing?.id ?? this.newId();
		const timestamp = this.now().toISOString();
		const parser = draft.discoveryParser ?? existing?.discoveryParser;
		const provider = {
			id,
			name: draft.name.trim(),
			protocol: draft.protocol,
			baseUrl: base.value,
			auth: draft.auth,
			...listUrl.value ? { modelListUrl: listUrl.value } : existing?.modelListUrl ? { modelListUrl: existing.modelListUrl } : {},
			...draft.note?.trim() ? { note: draft.note.trim() } : existing?.note ? { note: existing.note } : {},
			...parser ? { discoveryParser: parser } : {},
			models: normalized,
			lastValidation: testResult.ok ? {
				ok: true,
				checkedAt: timestamp
			} : {
				ok: false,
				checkedAt: timestamp,
				code: testResult.code,
				message: testResult.message
			},
			createdAt: existing?.createdAt ?? timestamp,
			updatedAt: timestamp
		};
		if (draft.auth.kind === "none") {
			if (existingHasKey) {
				const deleted = await this.secretStore.delete(id);
				if (!deleted.ok) return deleted;
			}
		} else if (newKey) {
			const savedSecret = await this.secretStore.set(id, newKey);
			if (!savedSecret.ok) return savedSecret;
		}
		const nextProviders = existing ? state.providers.map((item) => item.id === id ? provider : item) : [...state.providers, provider];
		return {
			ok: true,
			value: {
				state: {
					...state,
					providers: nextProviders
				},
				providerId: id
			}
		};
	}
	async refreshProvider(state, id) {
		const existing = state.providers.find((provider) => provider.id === id);
		if (!existing) return fail$2("not_found", "平台不存在。");
		const key = await this.storedKey(existing);
		if (existing.auth.kind === "apiKey" && !key) return fail$2("api_key_required", "没有可用的已保存 Key，请重新填写。");
		const draft = {
			providerId: existing.id,
			name: existing.name,
			protocol: existing.protocol,
			baseUrl: existing.baseUrl,
			auth: existing.auth,
			...existing.modelListUrl ? { modelListUrl: existing.modelListUrl } : {},
			...existing.note ? { note: existing.note } : {},
			...existing.discoveryParser ? { discoveryParser: existing.discoveryParser } : {},
			...existing.auth.kind === "apiKey" ? { credential: { action: "keep" } } : {}
		};
		const result = await this.discover(draft, {
			resolveKey: () => key,
			now: this.now
		});
		const checkedAt = this.now().toISOString();
		const updated = {
			...existing,
			updatedAt: existing.updatedAt,
			lastValidation: result.ok ? {
				ok: true,
				checkedAt
			} : {
				ok: false,
				checkedAt,
				code: result.code,
				message: result.message
			}
		};
		return {
			ok: true,
			value: {
				state: {
					...state,
					providers: state.providers.map((provider) => provider.id === id ? updated : provider)
				},
				result
			}
		};
	}
	appliedSlotUsesProvider(state, providerId) {
		return Object.values(state.slots).some((slot) => slot.modelRef?.providerId === providerId);
	}
	appliedSlotUsesModel(state, providerId, modelId) {
		return Object.values(state.slots).some((slot) => slot.modelRef?.providerId === providerId && slot.modelRef.modelId === modelId);
	}
	async removeProvider(state, id) {
		if (!state.providers.some((provider) => provider.id === id)) return fail$2("not_found", "平台不存在。");
		if (this.appliedSlotUsesProvider(state, id)) return fail$2("provider_in_use", "这个平台正被 Claude Desktop 的已应用位置使用，请先更换位置并应用。");
		const deleted = await this.secretStore.delete(id);
		if (!deleted.ok) return deleted;
		return {
			ok: true,
			value: {
				...state,
				providers: state.providers.filter((p) => p.id !== id)
			}
		};
	}
	async removeModel(state, providerId, modelId) {
		const provider = state.providers.find((item) => item.id === providerId);
		if (!provider) return fail$2("not_found", "平台不存在。");
		if (!provider.models.some((model) => model.id === modelId)) return fail$2("not_found", "模型不存在。");
		if (this.appliedSlotUsesModel(state, providerId, modelId)) return fail$2("model_in_use", "这个模型正被已应用的 Claude Desktop 位置使用，请先更换位置并应用。");
		return {
			ok: true,
			value: {
				...state,
				providers: state.providers.map((item) => item.id === providerId ? {
					...item,
					models: item.models.filter((model) => model.id !== modelId),
					updatedAt: this.now().toISOString()
				} : item)
			}
		};
	}
};
// src/main/services/slot-service.ts
function fail$1(code, message) {
	return {
		ok: false,
		error: {
			code,
			message
		}
	};
}
function findModel(state, ref) {
	const provider = state.providers.find((item) => item.id === ref.providerId);
	return {
		provider,
		model: provider?.models.find((item) => item.id === ref.modelId)
	};
}
function validateNextSlots(state, nextSlots) {
	const parsed = slotsSchema.safeParse(nextSlots);
	if (!parsed.success) return fail$1("invalid_state", "位置配置格式不正确。");
	const normalized = parsed.data;
	let assigned = 0;
	for (const slotId of SLOT_IDS) {
		const slot = normalized[slotId];
		if (slot.routeName !== SLOT_ROUTE_NAMES[slotId]) return fail$1("invalid_state", "位置的内部路由名不正确。");
		if (!slot.modelRef) continue;
		const { provider, model } = findModel(state, slot.modelRef);
		if (!provider || !model) return fail$1("invalid_state", "所选模型不在模型库中。");
		assigned += 1;
	}
	if (assigned === 0) return fail$1("invalid_state", "至少为一个位置选择模型后再应用。");
	return {
		ok: true,
		value: normalized
	};
}
function deriveRoutes(state, slots, resolveKey) {
	const validated = validateNextSlots(state, slots);
	if (!validated.ok) return validated;
	const routes = [];
	const keys = /* @__PURE__ */ new Map();
	for (const slotId of SLOT_IDS) {
		const slot = validated.value[slotId];
		if (!slot.modelRef) continue;
		const { provider, model } = findModel(state, slot.modelRef);
		if (!provider || !model) return fail$1("invalid_state", "所选模型不在模型库中。");
		const protocol = model.protocol ?? provider.protocol;
		let apiKey;
		if (provider.auth.kind === "apiKey") {
			if (!keys.has(provider.id)) keys.set(provider.id, resolveKey(provider.id));
			apiKey = keys.get(provider.id);
			if (!apiKey) return fail$1("api_key_required", "缺少这个平台保存的 API Key，请重新保存平台。");
		}
		routes.push({
			routeName: SLOT_ROUTE_NAMES[slotId],
			modelId: model.id,
			protocol,
			...model.capabilities ? { capabilities: { ...model.capabilities } } : {},
			upstream: {
				baseUrl: provider.baseUrl,
				auth: provider.auth,
				...apiKey ? { apiKey } : {}
			}
		});
	}
	return {
		ok: true,
		value: routes
	};
}
// src/main/services/app-service.ts
function fail(code, message, details) {
	return {
		ok: false,
		error: {
			code,
			message,
			...details ? { details } : {}
		}
	};
}
function hasAnySlot(slots) {
	return Object.values(slots).some((slot) => slot.modelRef !== null);
}
var AppService = class {
	stateStore;
	secretStore;
	providerService;
	gateway;
	claude;
	now;
	portOverride;
	state = createDefaultState();
	revision = 0;
	listeners = /* @__PURE__ */ new Set();
	queue = Promise.resolve();
	constructor(options) {
		this.stateStore = options.stateStore;
		this.secretStore = options.secretStore;
		this.providerService = options.providerService ?? new ProviderService({ secretStore: options.secretStore });
		this.gateway = options.gateway;
		this.claude = options.claude;
		this.now = options.now ?? (() => /* @__PURE__ */ new Date());
		this.portOverride = options.portOverride;
	}
	withLock(fn) {
		const run = this.queue.then(fn, fn);
		this.queue = run.then(() => void 0, () => void 0);
		return run;
	}
	async computeRoutes(state, slots) {
		if (!hasAnySlot(slots)) return {
			ok: true,
			value: []
		};
		const keys = /* @__PURE__ */ new Map();
		for (const slot of Object.values(slots)) {
			const ref = slot.modelRef;
			if (!ref || keys.has(ref.providerId)) continue;
			const provider = state.providers.find((item) => item.id === ref.providerId);
			if (!provider || provider.auth.kind !== "apiKey") continue;
			const secret = await this.secretStore.get(ref.providerId);
			keys.set(ref.providerId, secret.ok ? secret.value : void 0);
		}
		return deriveRoutes(state, slots, (providerId) => keys.get(providerId));
	}
	async tryConfigure(state, slots, revision) {
		const routes = await this.computeRoutes(state, slots);
		if (!routes.ok) return routes;
		try {
			await this.gateway.configure(routes.value, revision);
			this.revision = revision;
			return {
				ok: true,
				value: void 0
			};
		} catch (error) {
			return fail("gateway_config_failed", "本地网关没有接受新的路由配置，旧配置仍保留。", error instanceof Error ? error.message : String(error));
		}
	}
	async buildSnapshot() {
		let claudeStatus;
		try {
			claudeStatus = await this.claude.inspect(this.state);
		} catch {
			claudeStatus = {
				mode: "unknown",
				drifted: false
			};
		}
		return {
			state: structuredClone(this.state),
			runtime: {
				gateway: this.gateway.status(),
				claude: {
					...claudeStatus,
					running: await this.claude.isRunning().catch(() => false)
				},
				...this.gateway.usage() ? { usage: structuredClone(this.gateway.usage()) } : {}
			}
		};
	}
	async emit() {
		const snapshot = await this.buildSnapshot();
		for (const listener of this.listeners) try {
			listener(snapshot);
		} catch {}
		return snapshot;
	}
	subscribe(listener) {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
	notifyRuntimeChanged() {
		this.emit();
	}
	async initialize() {
		const loaded = await this.stateStore.load();
		this.state = loaded.ok ? loaded.value : createDefaultState();
		if (this.portOverride) this.state = {
			...this.state,
			settings: {
				...this.state.settings,
				port: this.portOverride
			}
		};
		let gatewayError;
		try {
			await this.gateway.start();
			const result = await this.tryConfigure(this.state, this.state.slots, this.revision + 1);
			if (!result.ok) gatewayError = result.error;
		} catch (error) {
			gatewayError = {
				code: "gateway_config_failed",
				message: "本地网关启动失败。",
				details: error instanceof Error ? error.message : String(error)
			};
		}
		if (!loaded.ok) {
			try {
				await this.emit();
			} catch {}
			const snapshot = await this.buildSnapshot();
			return {
				ok: true,
				value: {
					...snapshot,
					runtime: {
						...snapshot.runtime,
						...gatewayError ? { gateway: {
							...snapshot.runtime.gateway,
							state: "failed",
							error: gatewayError
						} } : {}
					}
				}
			};
		}
		if (gatewayError) return {
			ok: true,
			value: { ...await this.buildSnapshot() }
		};
		return {
			ok: true,
			value: await this.buildSnapshot()
		};
	}
	async getSnapshot() {
		return this.buildSnapshot();
	}
	async testProvider(draft) {
		return this.providerService.testProvider(this.state, draft);
	}
	async saveProvider(draft, selectedModels) {
		return this.withLock(async () => {
			const previous = this.state;
			const existing = draft.providerId ? previous.providers.find((provider) => provider.id === draft.providerId) : void 0;
			const oldSecret = existing ? await this.secretStore.get(existing.id) : void 0;
			const oldSecretValue = oldSecret?.ok ? oldSecret.value : void 0;
			const saved = await this.providerService.saveProvider(previous, draft, selectedModels);
			if (!saved.ok) return saved;
			const providerId = saved.value.providerId;
			const next = saved.value.state;
			const storedState = await this.stateStore.save(next);
			if (!storedState.ok) {
				await this.restoreSecret(providerId, oldSecretValue);
				return storedState;
			}
			const gatewayResult = await this.tryConfigure(next, next.slots, this.revision + 1);
			if (!gatewayResult.ok) {
				await this.stateStore.save(previous).catch(() => void 0);
				await this.restoreSecret(providerId, oldSecretValue);
				await this.tryConfigure(previous, previous.slots, this.revision + 1).catch(() => void 0);
				return gatewayResult;
			}
			this.state = next;
			await this.emit();
			return {
				ok: true,
				value: { providerId }
			};
		});
	}
	async restoreSecret(providerId, oldValue) {
		if (oldValue === void 0) await this.secretStore.delete(providerId);
		else await this.secretStore.set(providerId, oldValue);
	}
	async refreshProvider(id) {
		return this.withLock(async () => {
			const refreshed = await this.providerService.refreshProvider(this.state, id);
			if (!refreshed.ok) return {
				ok: false,
				code: refreshed.error.code,
				message: refreshed.error.message
			};
			const saved = await this.stateStore.save(refreshed.value.state);
			if (!saved.ok) return {
				ok: false,
				code: "invalid_state",
				message: saved.error.message
			};
			this.state = refreshed.value.state;
			await this.emit();
			return refreshed.value.result;
		});
	}
	async removeProvider(id) {
		return this.withLock(async () => {
			const removed = await this.providerService.removeProvider(this.state, id);
			if (!removed.ok) return removed;
			const saved = await this.stateStore.save(removed.value);
			if (!saved.ok) return saved;
			this.state = removed.value;
			await this.emit();
			return {
				ok: true,
				value: void 0
			};
		});
	}
	async removeModel(providerId, modelId) {
		return this.withLock(async () => {
			const removed = await this.providerService.removeModel(this.state, providerId, modelId);
			if (!removed.ok) return removed;
			const saved = await this.stateStore.save(removed.value);
			if (!saved.ok) return saved;
			this.state = removed.value;
			await this.emit();
			return {
				ok: true,
				value: void 0
			};
		});
	}
	async applySlots(nextSlots) {
		return this.withLock(async () => {
			const state = this.state;
			const validated = validateNextSlots(state, nextSlots);
			if (!validated.ok) return validated;
			const nextRoutes = await this.computeRoutes(state, validated.value);
			if (!nextRoutes.ok) return nextRoutes;
			const currentRoutes = await this.computeRoutes(state, state.slots);
			currentRoutes.ok && currentRoutes.value;
			const appliedRevision = this.revision + 1;
			try {
				await this.gateway.configure(nextRoutes.value, appliedRevision);
				this.revision = appliedRevision;
			} catch (error) {
				return fail("gateway_config_failed", "本地网关没有接受新的路由配置，Claude Desktop 的配置没有改变。", error instanceof Error ? error.message : String(error));
			}
			const applied = await this.claude.applyConfig(state, nextSlots);
			if (!applied.ok) {
				await this.tryConfigure(state, state.slots, this.revision + 1).catch(() => void 0);
				return applied;
			}
			const nextState = {
				...state,
				slots: structuredClone(validated.value)
			};
			const saved = await this.stateStore.save(nextState);
			if (!saved.ok) {
				await this.claude.rollbackConfig(applied.value).catch(() => void 0);
				await this.tryConfigure(state, state.slots, this.revision + 1).catch(() => void 0);
				return saved;
			}
			this.state = nextState;
			const appliedAt = this.now().toISOString();
			const restart = await this.claude.restart();
			let status;
			const warnings = [];
			if (restart.state === "restarted") status = "applied";
			else if (restart.state === "not_running") status = "applied_claude_not_running";
			else {
				status = "applied_restart_pending";
				warnings.push({
					code: "restart_pending",
					message: "配置已应用，但 Claude Desktop 没有自动重新打开，请手动退出并重开它。",
					...restart.error ? { details: restart.error } : {}
				});
			}
			const report = {
				status,
				slots: structuredClone(nextState.slots),
				appliedAt,
				...warnings.length ? { warnings } : {}
			};
			await this.emit();
			return {
				ok: true,
				value: report
			};
		});
	}
	async restoreOfficial() {
		return this.withLock(async () => {
			const result = await this.claude.restoreOfficial();
			if (!result.ok) return result;
			await this.emit();
			return result;
		});
	}
	async openClaude() {
		const result = await this.claude.open();
		if (result.ok) await this.emit();
		return result;
	}
	async stop() {
		await this.withLock(async () => {
			await this.gateway.stop().catch(() => void 0);
			await this.emit();
		});
	}
};
// src/main/services/fs-utils.ts
async function atomicWriteFile(filePath, contents, options = {}) {
	const mode = options.mode ?? 384;
	const dir = dirname(filePath);
	await mkdir(dir, {
		recursive: true,
		mode: 448
	});
	const tmp = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
	let handle;
	try {
		handle = await open(tmp, "wx", mode);
		await handle.writeFile(contents);
		await handle.sync().catch(() => void 0);
		await handle.close();
		handle = void 0;
		await chmod(tmp, mode).catch(() => void 0);
		await rename(tmp, filePath);
	} catch (error) {
		if (handle) await handle.close().catch(() => void 0);
		await rm(tmp, { force: true }).catch(() => void 0);
		throw error;
	}
}
async function backupFile(filePath, suffix, contents) {
	try {
		const text = contents ?? await readFile(filePath, "utf8");
		const backup = `${filePath}${suffix}`;
		await atomicWriteFile(backup, text);
		return backup;
	} catch {
		return;
	}
}
// src/main/services/claude-service.ts
var execFileAsync = promisify(execFile);
function defaultClaude3pDir() {
	return path.join(homedir(), "Library", "Application Support", "Claude-3p");
}
function errorMessage(error) {
	return error instanceof Error ? error.message : String(error);
}
async function readJsonIfExists(file) {
	try {
		const text = await readFile(file, "utf8");
		return JSON.parse(text);
	} catch (error) {
		if (error?.code === "ENOENT") return void 0;
		throw error;
	}
}
function isObject(value) {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function buildInferenceModels(state, slots) {
	const entries = [];
	for (const slotId of SLOT_IDS) {
		const ref = slots[slotId]?.modelRef;
		if (!ref) continue;
		const provider = state.providers.find((item) => item.id === ref.providerId);
		const model = provider?.models.find((item) => item.id === ref.modelId);
		if (!provider || !model) throw new Error("slot references a model that is not in the library");
		entries.push({
			name: slots[slotId].routeName,
			labelOverride: model.displayName?.trim() || model.id,
			anthropicFamilyTier: slotId,
			isFamilyDefault: true
		});
	}
	return entries;
}
function sameModels(actual, desired) {
	if (!Array.isArray(actual) || actual.length !== desired.length) return false;
	return desired.every((entry, index) => {
		const got = actual[index];
		return isObject(got) && got.name === entry.name && got.labelOverride === entry.labelOverride && got.anthropicFamilyTier === entry.anthropicFamilyTier && got.isFamilyDefault === entry.isFamilyDefault;
	});
}
var ClaudeDesktopService = class {
	claudeDir;
	backupDir;
	desktopConfigPath;
	configLibrary;
	metaPath;
	now;
	newId;
	isRunningImpl;
	quitImpl;
	launchImpl;
	sleepImpl;
	constructor(options) {
		this.claudeDir = options.claudeDir ?? process.env.CLAUDE_3P_DIR ?? defaultClaude3pDir();
		this.backupDir = options.backupDir;
		this.desktopConfigPath = join(this.claudeDir, "claude_desktop_config.json");
		this.configLibrary = join(this.claudeDir, "configLibrary");
		this.metaPath = join(this.configLibrary, "_meta.json");
		this.now = options.now ?? (() => /* @__PURE__ */ new Date());
		this.newId = options.newId ?? (() => randomUUID());
		this.isRunningImpl = options.isClaudeRunning ?? (async () => {
			try {
				await execFileAsync("pgrep", ["-f", "/Applications/Claude.app/Contents/MacOS/Claude$"]);
				return true;
			} catch {
				return false;
			}
		});
		this.quitImpl = options.quitClaude ?? (async () => {
			await execFileAsync("osascript", ["-e", "tell application \"Claude\" to quit"]);
		});
		this.launchImpl = options.launchClaude ?? (async () => {
			await execFileAsync("open", ["-a", "Claude"]);
		});
		this.sleepImpl = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
	}
	async readApplied() {
		const meta = await readJsonIfExists(this.metaPath);
		if (!isObject(meta) || typeof meta.appliedId !== "string" || !meta.appliedId) return void 0;
		const configPath = join(this.configLibrary, `${meta.appliedId}.json`);
		const config = await readJsonIfExists(configPath);
		if (!isObject(config)) return void 0;
		return {
			config,
			configPath
		};
	}
	async inspect(state) {
		try {
			const desktop = await readJsonIfExists(this.desktopConfigPath);
			const deploymentMode = isObject(desktop) ? desktop.deploymentMode : void 0;
			if (deploymentMode === "1p") return {
				mode: "official",
				drifted: false
			};
			if (deploymentMode !== "3p") return {
				mode: "unknown",
				drifted: false
			};
			const applied = await this.readApplied();
			if (!applied || applied.config.inferenceProvider !== "gateway") return {
				mode: "unknown",
				drifted: false
			};
			const appliedAt = await stat(applied.configPath).then((info) => info.mtime.toISOString()).catch(() => void 0);
			let desired;
			try {
				desired = buildInferenceModels(state, state.slots);
			} catch {
				return {
					mode: "gateway",
					drifted: true,
					...appliedAt ? { appliedAt } : {}
				};
			}
			const expectedGateway = `http://${state.settings.host}:${state.settings.port}`;
			return {
				mode: "gateway",
				drifted: !sameModels(applied.config.inferenceModels, desired) || applied.config.inferenceGatewayBaseUrl !== expectedGateway,
				...appliedAt ? { appliedAt } : {}
			};
		} catch {
			return {
				mode: "unknown",
				drifted: false
			};
		}
	}
	async backupCurrent(files) {
		const backupId = `${this.now().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
		const dir = join(this.backupDir, backupId);
		const entries = [];
		const existing = [];
		for (const item of files) try {
			await stat(item.absolute);
			await atomicWriteFile(join(dir, item.relative), await readFile(item.absolute), { mode: 384 });
			existing.push(item.relative);
			entries.push({
				...item,
				existed: true
			});
		} catch (error) {
			if (error?.code === "ENOENT") entries.push({
				...item,
				existed: false
			});
			else throw error;
		}
		const manifest = {
			existing,
			createdAt: this.now().toISOString()
		};
		await atomicWriteFile(join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 384 });
		return {
			backupId,
			files: entries
		};
	}
	async applyConfig(state, slots) {
		const valid = validateNextSlots(state, slots);
		if (!valid.ok) return valid;
		try {
			const desktop = await readJsonIfExists(this.desktopConfigPath) ?? {};
			const meta = await readJsonIfExists(this.metaPath) ?? {};
			const applied = await this.readApplied().catch(() => void 0);
			const appliedId = isObject(meta) && typeof meta.appliedId === "string" ? meta.appliedId : void 0;
			const candidates = [
				{
					relative: "claude_desktop_config.json",
					absolute: this.desktopConfigPath
				},
				{
					relative: "configLibrary/_meta.json",
					absolute: this.metaPath
				},
				...appliedId ? [{
					relative: `configLibrary/${appliedId}.json`,
					absolute: join(this.configLibrary, `${appliedId}.json`)
				}] : []
			];
			const backup = await this.backupCurrent(candidates);
			const newConfigId = this.newId();
			const handle = {
				backupId: backup.backupId,
				newConfigId
			};
			try {
				if (!isObject(desktop) || !isObject(meta)) throw new Error("invalid Claude configuration");
				const newConfig = {
					...applied && isObject(applied.config) ? applied.config : {},
					inferenceProvider: "gateway",
					inferenceGatewayBaseUrl: `http://${state.settings.host}:${state.settings.port}`,
					inferenceGatewayAuthScheme: "bearer",
					inferenceGatewayApiKey: typeof applied?.config?.inferenceGatewayApiKey === "string" && (applied?.config?.inferenceGatewayApiKey).trim() ? applied.config.inferenceGatewayApiKey : "local-model-hub-gateway",
					inferenceModels: buildInferenceModels(state, valid.value),
					modelDiscoveryEnabled: false,
					disableDeploymentModeChooser: true
				};
				await atomicWriteFile(join(this.configLibrary, `${newConfigId}.json`), `${JSON.stringify(newConfig, null, 2)}\n`, { mode: 384 });
				await atomicWriteFile(this.desktopConfigPath, `${JSON.stringify({
					...desktop,
					deploymentMode: "3p"
				}, null, 2)}\n`, { mode: 384 });
				const entries = [...Array.isArray(meta.entries) ? meta.entries : [], {
					id: newConfigId,
					name: "模型坞"
				}];
				await atomicWriteFile(this.metaPath, `${JSON.stringify({
					...meta,
					appliedId: newConfigId,
					entries
				}, null, 2)}\n`, { mode: 384 });
			} catch {
				await this.rollbackConfig(handle).catch(() => void 0);
				throw new Error("failed writing Claude configuration");
			}
			return {
				ok: true,
				value: handle
			};
		} catch {
			return {
				ok: false,
				error: {
					code: "claude_config_failed",
					message: "写入 Claude Desktop 配置失败，已保留旧配置。"
				}
			};
		}
	}
	async rollbackConfig(handle) {
		try {
			const dir = join(this.backupDir, handle.backupId);
			const manifest = await readJsonIfExists(join(dir, "manifest.json"));
			if (!manifest || !Array.isArray(manifest.existing)) throw new Error("backup manifest missing");
			const newConfigRel = `configLibrary/${handle.newConfigId}.json`;
			if (!manifest.existing.includes(newConfigRel)) await rm(join(this.claudeDir, newConfigRel), { force: true });
			for (const relative of ["claude_desktop_config.json", "configLibrary/_meta.json"]) if (!manifest.existing.includes(relative)) await rm(join(this.claudeDir, relative), { force: true });
			for (const relative of manifest.existing) {
				const content = await readFile(join(dir, relative));
				await atomicWriteFile(join(this.claudeDir, relative), content, { mode: 384 });
			}
			return {
				ok: true,
				value: void 0
			};
		} catch {
			return {
				ok: false,
				error: {
					code: "claude_config_failed",
					message: "恢复 Claude Desktop 旧配置失败。"
				}
			};
		}
	}
	async restoreOfficial() {
		try {
			const desktop = await readJsonIfExists(this.desktopConfigPath);
			const applied = await this.readApplied().catch(() => void 0);
			const appliedId = applied?.configPath ? path.basename(applied.configPath, ".json") : void 0;
			await this.backupCurrent([
				{
					relative: "claude_desktop_config.json",
					absolute: this.desktopConfigPath
				},
				{
					relative: "configLibrary/_meta.json",
					absolute: this.metaPath
				},
				...appliedId ? [{
					relative: `configLibrary/${appliedId}.json`,
					absolute: join(this.configLibrary, `${appliedId}.json`)
				}] : []
			]);
			const next = {
				...isObject(desktop) ? desktop : {},
				deploymentMode: "1p"
			};
			await atomicWriteFile(this.desktopConfigPath, `${JSON.stringify(next, null, 2)}\n`, { mode: 384 });
			return {
				ok: true,
				value: void 0
			};
		} catch {
			return {
				ok: false,
				error: {
					code: "claude_config_failed",
					message: "恢复 Claude Desktop 官方模式失败。"
				}
			};
		}
	}
	async isRunning() {
		return this.isRunningImpl().catch(() => false);
	}
	async open() {
		try {
			await this.launchImpl();
			return {
				ok: true,
				value: void 0
			};
		} catch {
			return {
				ok: false,
				error: {
					code: "unknown",
					message: "无法打开 Claude Desktop，请确认已安装。"
				}
			};
		}
	}
	async restart() {
		try {
			if (!await this.isRunning()) return { state: "not_running" };
			await this.quitImpl();
			const deadline = Date.now() + 2e4;
			while (await this.isRunning()) {
				if (Date.now() > deadline) return {
					state: "restart_pending",
					error: "Claude Desktop 没有在 20 秒内退出。"
				};
				await this.sleepImpl(250);
			}
			await this.sleepImpl(500);
			await this.launchImpl();
			return { state: "restarted" };
		} catch (error) {
			return {
				state: "restart_pending",
				error: `Claude Desktop 没有自动重新打开：${errorMessage(error)}`
			};
		}
	}
};
// src/main/services/gateway-supervisor.ts
var GatewaySupervisor = class {
	entryPath;
	host;
	configuredPort;
	log;
	onStatus;
	child;
	currentStatus = {
		state: "stopped",
		revision: 0,
		routeCount: 0
	};
	pending = /* @__PURE__ */ new Map();
	readyWaiters = [];
	lastUsage;
	healthTimer;
	constructor(options) {
		this.entryPath = options.entryPath;
		this.host = options.host ?? "127.0.0.1";
		this.configuredPort = options.port;
		this.log = options.log ?? (() => {});
		this.onStatus = options.onStatus;
	}
	status() {
		return { ...this.currentStatus };
	}
	usage() {
		return this.lastUsage ? structuredClone(this.lastUsage) : void 0;
	}
	updateStatus(next) {
		this.currentStatus = next;
		this.onStatus?.();
	}
	rejectPending(error) {
		for (const [revision, pending] of this.pending) {
			clearTimeout(pending.timer);
			pending.reject(error);
			this.pending.delete(revision);
		}
	}
	handleMessage(message) {
		if (!message || typeof message !== "object") return;
		switch (message.type) {
			case "ready":
				this.updateStatus({
					state: "running",
					revision: this.currentStatus.revision,
					routeCount: this.currentStatus.routeCount
				});
				for (const waiter of this.readyWaiters.splice(0)) waiter.resolve();
				this.pollHealth();
				break;
			case "configured": {
				const pending = this.pending.get(message.revision);
				if (pending) {
					clearTimeout(pending.timer);
					pending.resolve();
					this.pending.delete(message.revision);
					this.updateStatus({
						...this.currentStatus,
						state: "running",
						revision: message.revision
					});
				}
				break;
			}
			case "fatal": {
				const error = new Error(message.message);
				this.updateStatus({
					...this.currentStatus,
					state: "failed",
					error: {
						code: "gateway_config_failed",
						message: message.message
					}
				});
				this.rejectPending(error);
				for (const waiter of this.readyWaiters.splice(0)) waiter.reject(error);
				break;
			}
			case "log": this.log(message.message);
		}
	}
	async start() {
		if (this.child) return;
		this.updateStatus({
			state: "starting",
			revision: this.currentStatus.revision,
			routeCount: this.currentStatus.routeCount
		});
		const child = utilityProcess.fork(this.entryPath, [
			"--port",
			String(this.configuredPort),
			"--host",
			this.host
		], {
			serviceName: "model-hub-gateway",
			stdio: "pipe",
			env: { ...process.env }
		});
		this.child = child;
		child.on("message", (message) => {
			this.handleMessage(message);
		});
		child.on("exit", (code) => {
			if (this.child === child) {
				this.child = void 0;
				const exitError = /* @__PURE__ */ new Error(`gateway exited (code ${code ?? "?"})`);
				this.rejectPending(exitError);
				for (const waiter of this.readyWaiters.splice(0)) waiter.reject(exitError);
				if (!(this.currentStatus.state === "stopped")) this.updateStatus({
					...this.currentStatus,
					state: "failed",
					error: {
						code: "gateway_config_failed",
						message: `本地网关进程已退出（code ${code ?? "?"}）。`
					}
				});
				this.stopHealthPolling();
			}
		});
		child.stderr?.on("data", (chunk) => this.log(chunk.toString().trim()));
		child.stdout?.on("data", (chunk) => this.log(chunk.toString().trim()));
		await new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				reject(/* @__PURE__ */ new Error("gateway did not become ready in time"));
			}, 8e3);
			this.readyWaiters.push({
				resolve: () => {
					clearTimeout(timer);
					resolve();
				},
				reject: (error) => {
					clearTimeout(timer);
					reject(error);
				}
			});
		});
	}
	async configure(routes, revision) {
		if (!this.child) throw new Error("gateway is not running");
		const message = {
			type: "configure",
			revision,
			routes,
			host: "127.0.0.1",
			port: this.configuredPort
		};
		const ack = new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(revision);
				reject(/* @__PURE__ */ new Error("gateway did not acknowledge the route configuration in time"));
			}, 3e3);
			this.pending.set(revision, {
				resolve,
				reject,
				timer
			});
		});
		this.child.postMessage(message);
		await ack;
		this.updateStatus({
			...this.currentStatus,
			state: "running",
			revision,
			routeCount: routes.length
		});
	}
	stopHealthPolling() {
		if (this.healthTimer) {
			clearInterval(this.healthTimer);
			this.healthTimer = void 0;
		}
	}
	async pollHealth() {
		if (this.healthTimer) return;
		const poll = async () => {
			if (!this.child) return;
			try {
				const response = await fetch(`http://${this.host}:${this.configuredPort}/health`, { signal: AbortSignal.timeout(1500) });
				if (response.ok) {
					const body = await response.json();
					const previousUsage = this.lastUsage ? JSON.stringify(this.lastUsage) : "";
					if (body.usage) this.lastUsage = body.usage;
					let changed = (this.lastUsage ? JSON.stringify(this.lastUsage) : "") !== previousUsage;
					if (this.currentStatus.state === "unhealthy") {
						this.updateStatus({
							...this.currentStatus,
							state: "running",
							error: void 0
						});
						changed = false;
					}
					if (changed) this.onStatus?.();
				}
			} catch {}
		};
		await poll();
		this.healthTimer = setInterval(() => void poll(), 2e3);
		this.healthTimer.unref?.();
	}
	async stop() {
		this.stopHealthPolling();
		const child = this.child;
		if (!child) {
			this.updateStatus({
				state: "stopped",
				revision: this.currentStatus.revision,
				routeCount: 0
			});
			return;
		}
		this.updateStatus({
			state: "stopped",
			revision: this.currentStatus.revision,
			routeCount: 0
		});
		this.rejectPending(/* @__PURE__ */ new Error("gateway stopped"));
		await new Promise((resolve) => {
			let done = false;
			const finish = () => {
				if (done) return;
				done = true;
				resolve();
			};
			child.once("exit", finish);
			setTimeout(() => {
				child.kill();
				finish();
			}, 2e3).unref();
			child.kill();
		});
		this.child = void 0;
	}
};
// src/main/services/secret-store.ts
var secretFileSchema = z.object({
	version: z.literal(1),
	items: z.record(z.string(), z.string())
}).strict();
function unavailable() {
	return {
		ok: false,
		error: {
			code: "secret_unavailable",
			message: "系统安全存储不可用，模型坞不会把 API Key 以明文保存。"
		}
	};
}
var SecretStore = class {
	crypto;
	secretPath;
	constructor(dir, crypto) {
		this.crypto = crypto;
		this.secretPath = join(dir, "secrets.json");
	}
	async loadFile() {
		let text;
		try {
			text = await readFile(this.secretPath, "utf8");
		} catch (error) {
			if (error?.code === "ENOENT") return {
				ok: true,
				value: {
					version: 1,
					items: {}
				}
			};
			return unavailable();
		}
		try {
			return {
				ok: true,
				value: secretFileSchema.parse(JSON.parse(text))
			};
		} catch {
			return unavailable();
		}
	}
	async has(providerId) {
		const result = await this.get(providerId);
		return result.ok && result.value !== void 0;
	}
	async get(providerId) {
		if (!this.crypto.isEncryptionAvailable()) return unavailable();
		const loaded = await this.loadFile();
		if (!loaded.ok) return loaded;
		const encoded = loaded.value.items[providerId];
		if (!encoded) return {
			ok: true,
			value: void 0
		};
		try {
			return {
				ok: true,
				value: this.crypto.decryptString(Buffer.from(encoded, "base64"))
			};
		} catch {
			return unavailable();
		}
	}
	async set(providerId, apiKey) {
		if (!this.crypto.isEncryptionAvailable()) return unavailable();
		const key = apiKey.trim();
		if (!key) return {
			ok: false,
			error: {
				code: "invalid_state",
				message: "API Key 不能为空。"
			}
		};
		const loaded = await this.loadFile();
		if (!loaded.ok) return loaded;
		let cipher;
		try {
			cipher = this.crypto.encryptString(key);
		} catch {
			return unavailable();
		}
		const next = {
			version: 1,
			items: {
				...loaded.value.items,
				[providerId]: cipher.toString("base64")
			}
		};
		try {
			await atomicWriteFile(this.secretPath, `${JSON.stringify(next, null, 2)}\n`, { mode: 384 });
			return {
				ok: true,
				value: void 0
			};
		} catch {
			return unavailable();
		}
	}
	async delete(providerId) {
		const loaded = await this.loadFile();
		if (!loaded.ok) return loaded;
		if (!(providerId in loaded.value.items)) return {
			ok: true,
			value: void 0
		};
		const items = { ...loaded.value.items };
		delete items[providerId];
		try {
			await atomicWriteFile(this.secretPath, `${JSON.stringify({
				version: 1,
				items
			}, null, 2)}\n`, { mode: 384 });
			return {
				ok: true,
				value: void 0
			};
		} catch {
			return unavailable();
		}
	}
};
// src/main/services/state-store.ts
var StateStore = class {
	statePath;
	dir;
	constructor(dir) {
		this.dir = dir;
		this.statePath = join(dir, "state.json");
	}
	async load() {
		let text;
		try {
			text = await readFile(this.statePath, "utf8");
		} catch (error) {
			if (error?.code === "ENOENT") return {
				ok: true,
				value: createDefaultState()
			};
			return {
				ok: false,
				error: {
					code: "invalid_state",
					message: "读取本地状态文件失败。"
				}
			};
		}
		let parsed;
		try {
			parsed = JSON.parse(text);
		} catch {
			await backupFile(this.statePath, `.corrupt-${Date.now()}`, text);
			return {
				ok: false,
				error: {
					code: "invalid_state",
					message: "本地状态文件不是有效 JSON，已备份原文件。"
				}
			};
		}
		const validated = appStateSchema.safeParse(parsed);
		if (!validated.success) {
			await backupFile(this.statePath, `.corrupt-${Date.now()}`, text);
			return {
				ok: false,
				error: {
					code: "invalid_state",
					message: "本地状态文件版本或字段不受支持，已备份原文件。"
				}
			};
		}
		return {
			ok: true,
			value: validated.data
		};
	}
	async save(state) {
		if (!appStateSchema.safeParse(state).success) return {
			ok: false,
			error: {
				code: "invalid_state",
				message: "拒绝写入不符合结构的状态。"
			}
		};
		try {
			await atomicWriteFile(this.statePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 384 });
			return {
				ok: true,
				value: void 0
			};
		} catch {
			return {
				ok: false,
				error: {
					code: "state_write_failed",
					message: "写入本地状态文件失败。"
				}
			};
		}
	}
};
// src/main/index.ts
var here = path.dirname(fileURLToPath(import.meta.url));
if (process.env.MODEL_HUB_USER_DATA?.trim()) app.setPath("userData", path.resolve(process.env.MODEL_HUB_USER_DATA));
app.setName("模型坞");
var mainWindow = null;
var tray = null;
var appService = null;
var quitting = false;
var lifecycleReady = false;
function log(message) {
	const line = `[${(/* @__PURE__ */ new Date()).toISOString()}] ${message}\n`;
	try {
		const dir = join(app.getPath("userData"), "logs");
		mkdirSync(dir, { recursive: true });
		appendFileSync(join(dir, "main.log"), line, { mode: 384 });
	} catch {}
	console.error(line.trimEnd());
}
function showWindow() {
	if (!mainWindow || mainWindow.isDestroyed()) {
		createWindow();
		return;
	}
	mainWindow.show();
	mainWindow.focus();
}
function createWindow() {
	const preload = join(here, "../preload/index.cjs");
	mainWindow = new BrowserWindow({
		width: 1180,
		height: 820,
		minWidth: 980,
		minHeight: 680,
		show: false,
		title: "模型坞",
		titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
		backgroundColor: "#f3f4ef",
		webPreferences: {
			preload,
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			webSecurity: true
		}
	});
	mainWindow.setMenuBarVisibility(false);
	mainWindow.once("ready-to-show", () => mainWindow?.show());
	mainWindow.on("close", (event) => {
		if (!quitting) {
			event.preventDefault();
			mainWindow?.hide();
		}
	});
	mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
	mainWindow.webContents.on("will-navigate", (event, url) => {
		const devUrl = process.env.ELECTRON_RENDERER_URL;
		if (devUrl && url.startsWith(devUrl)) return;
		if (url.startsWith("file://")) return;
		event.preventDefault();
	});
	if (process.env.ELECTRON_RENDERER_URL) mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
	else mainWindow.loadFile(join(here, "../renderer/index.html"));
}
function refreshTrayMenu() {
	if (!tray) return;
	tray.setContextMenu(Menu.buildFromTemplate([
		{
			label: "打开 模型坞",
			click: () => showWindow()
		},
		{
			label: "打开 Claude Desktop",
			click: () => void appService?.openClaude()
		},
		{ type: "separator" },
		{
			label: "退出模型坞（本地网关会停止）",
			click: () => app.quit()
		}
	]));
	const status = appService ? "模型坞" : "模型坞 · 启动中";
	tray.setToolTip(status);
}
function createTray() {
	const iconPath = join(app.getAppPath(), "app", "assets", "tray-active.png");
	let image = nativeImage.createFromPath(iconPath);
	if (image.isEmpty()) image = nativeImage.createEmpty();
	tray = new Tray(image.isEmpty() ? nativeImage.createFromDataURL("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=") : image);
	tray.on("click", () => showWindow());
	refreshTrayMenu();
}
function electronSecretCrypto() {
	return {
		isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
		encryptString: (plain) => safeStorage.encryptString(plain),
		decryptString: (cipher) => safeStorage.decryptString(cipher)
	};
}
async function bootstrap() {
	const userData = app.getPath("userData");
	const envPort = Number(process.env.MODEL_HUB_PORT);
	const portOverride = Number.isInteger(envPort) && envPort >= 1024 && envPort <= 65535 ? envPort : void 0;
	const port = portOverride ?? 8787;
	const stateStore = new StateStore(userData);
	const secretStore = new SecretStore(userData, electronSecretCrypto());
	const providerService = new ProviderService({ secretStore });
	const gateway = new GatewaySupervisor({
		entryPath: join(here, "gateway.js"),
		host: "127.0.0.1",
		port,
		log,
		onStatus: () => appService?.notifyRuntimeChanged()
	});
	const disableClaudeProcessControl = process.env.MODEL_HUB_DISABLE_CLAUDE_CONTROL === "1";
	appService = new AppService({
		stateStore,
		secretStore,
		providerService,
		gateway,
		claude: new ClaudeDesktopService({
			claudeDir: process.env.CLAUDE_3P_DIR || void 0,
			backupDir: join(userData, "backups", "claude-3p"),
			...disableClaudeProcessControl ? {
				isClaudeRunning: async () => false,
				quitClaude: async () => {},
				launchClaude: async () => {}
			} : {}
		}),
		...portOverride ? { portOverride } : {}
	});
	registerIpc(appService, () => mainWindow);
	const initialized = await appService.initialize();
	if (!initialized.ok) log(`initialize failed: ${initialized.error.message}`);
	log("model hub main process ready");
	if (process.platform === "darwin") app.dock?.hide();
	createTray();
	createWindow();
	refreshTrayMenu();
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
	app.on("second-instance", () => showWindow());
	app.on("activate", () => showWindow());
	app.on("window-all-closed", () => {});
	app.on("before-quit", (event) => {
		if (quitting || !lifecycleReady) return;
		event.preventDefault();
		quitting = true;
		(async () => {
			try {
				await appService?.stop();
			} catch (error) {
				log(`stop error: ${error instanceof Error ? error.message : String(error)}`);
			} finally {
				app.quit();
			}
		})();
	});
	app.whenReady().then(async () => {
		lifecycleReady = true;
		try {
			await bootstrap();
		} catch (error) {
			log(`bootstrap error: ${error instanceof Error ? error.stack || error.message : String(error)}`);
		}
	});
}
export {};
