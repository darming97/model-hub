import { z } from "zod";

export const slotIdSchema = z.enum(["opus", "sonnet", "haiku"]);
export const providerProtocolSchema = z.enum(["anthropic", "openai"]);

export const providerAuthSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }).strict(),
  z.object({ kind: z.literal("apiKey"), style: z.enum(["bearer", "x-api-key"]) }).strict(),
]);

export const modelCapabilitiesSchema = z
  .object({
    vision: z.boolean().optional(),
    reasoning: z.boolean().optional(),
    contextLength: z.number().int().positive().optional(),
  })
  .strict();

export const storedModelSchema = z
  .object({
    id: z.string().trim().min(1),
    displayName: z.string().trim().min(1).optional(),
    origin: z.enum(["discovered", "manual"]),
    protocol: providerProtocolSchema.optional(),
    capabilities: modelCapabilitiesSchema.optional(),
  })
  .strict();

export const discoveredModelSchema = storedModelSchema
  .omit({ origin: true })
  .extend({ origin: z.literal("discovered").optional() })
  .strict();

export const credentialInputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("keep") }).strict(),
  z.object({ action: z.literal("set"), apiKey: z.string().trim().min(1) }).strict(),
  z.object({ action: z.literal("clear") }).strict(),
]);

export const providerDraftSchema = z
  .object({
    providerId: z.string().trim().min(1).optional(),
    name: z.string().trim().min(1).max(80),
    protocol: providerProtocolSchema,
    baseUrl: z.string().trim().min(1).max(2048),
    auth: providerAuthSchema,
    modelListUrl: z.string().trim().min(1).max(2048).optional(),
    note: z.string().trim().max(200).optional(),
    discoveryParser: z.enum(["commandcode"]).optional(),
    sessionHeader: z.string().trim().min(1).max(100).optional(),
    userAgent: z.string().trim().min(1).max(200).optional(),
    credential: credentialInputSchema.optional(),
  })
  .strict();

export const providerValidationSchema = z
  .object({
    ok: z.boolean(),
    checkedAt: z.string().min(1),
    code: z.string().optional(),
    message: z.string().optional(),
  })
  .strict();

export const providerSchema = z
  .object({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1).max(80),
    protocol: providerProtocolSchema,
    baseUrl: z.string().trim().min(1).max(2048),
    auth: providerAuthSchema,
    modelListUrl: z.string().trim().min(1).max(2048).optional(),
    note: z.string().trim().max(200).optional(),
    discoveryParser: z.enum(["commandcode"]).optional(),
    sessionHeader: z.string().trim().min(1).max(100).optional(),
    userAgent: z.string().trim().min(1).max(200).optional(),
    models: z.array(storedModelSchema),
    lastValidation: providerValidationSchema.optional(),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
  })
  .strict();

export const modelRefSchema = z
  .object({
    providerId: z.string().trim().min(1),
    modelId: z.string().trim().min(1),
  })
  .strict();

export const slotStateSchema = z
  .object({
    routeName: z.string().trim().min(1),
    modelRef: modelRefSchema.nullable(),
  })
  .strict();

export const slotsSchema = z
  .object({
    opus: slotStateSchema,
    sonnet: slotStateSchema,
    haiku: slotStateSchema,
  })
  .strict();

export const appSettingsSchema = z
  .object({
    host: z.literal("127.0.0.1"),
    port: z.number().int().min(1024).max(65535),
    launchAtLogin: z.boolean(),
  })
  .strict();

export const appStateSchema = z
  .object({
    schemaVersion: z.literal(1),
    providers: z.array(providerSchema),
    slots: slotsSchema,
    settings: appSettingsSchema,
  })
  .strict();

export const applyReportSchema = z
  .object({
    status: z.enum([
      "applied",
      "applied_restart_pending",
      "applied_claude_not_running",
      "failed",
    ]),
    slots: slotsSchema.optional(),
    appliedAt: z.string().optional(),
    warnings: z.array(z.object({ code: z.string(), message: z.string(), details: z.string().optional() }).strict()).optional(),
    error: z.object({ code: z.string(), message: z.string(), details: z.string().optional() }).strict().optional(),
  })
  .strict();
