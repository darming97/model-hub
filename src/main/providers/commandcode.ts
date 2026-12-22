import type {
  DiscoveredModel,
  ModelCapabilities,
  ProviderProtocol,
} from "../../shared/contracts.js";
// @ts-expect-error legacy ESM data module has no declaration file
import { COMMANDCODE_MODEL_SNAPSHOT } from "../../commandcode-model-catalog.mjs";

export interface SnapshotModel {
  id: string;
  name?: string;
  supported_endpoints?: string[];
  vision?: boolean;
  reasoning?: boolean;
  context_length?: number;
}

const FALLBACK_SNAPSHOT = COMMANDCODE_MODEL_SNAPSHOT as SnapshotModel[];

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

function positiveInt(value: unknown): number | undefined {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : undefined;
}

function snapshotIdSet(snapshot: SnapshotModel[]): Map<string, SnapshotModel> {
  return new Map(snapshot.map((model) => [model.id, model]));
}

/**
 * Command Code exposes one catalog containing both Anthropic-style Claude
 * models and OpenAI-compatible models. The catalog's supported_endpoints is
 * authoritative for which transport a model must use.
 */
export function parseCommandCodeCatalog(
  payload: unknown,
  snapshot: SnapshotModel[] = FALLBACK_SNAPSHOT,
): DiscoveredModel[] {
  const record = asRecord(payload);
  const entries = Array.isArray(payload)
    ? payload
    : Array.isArray(record?.data)
      ? record.data
      : undefined;
  if (!entries) throw new Error("Invalid Command Code model list response");

  const known = snapshotIdSet(snapshot);
  const seen = new Set<string>();
  const models: DiscoveredModel[] = [];

  for (const entry of entries) {
    const item = asRecord(entry);
    if (!item) continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (!id || seen.has(id)) continue;
    const info = known.get(id);
    const endpoints = stringList(item.supported_endpoints);
    const effectiveEndpoints = endpoints.length
      ? endpoints
      : stringList(info?.supported_endpoints);

    let protocol: ProviderProtocol | undefined;
    if (effectiveEndpoints.includes("/messages")) {
      protocol = undefined; // inherits the provider default (Anthropic for this template)
    } else if (effectiveEndpoints.includes("/chat/completions")) {
      protocol = "openai";
    } else {
      // `/responses`-only or unknown models cannot be served by the v1 gateway.
      continue;
    }

    const nameValue = item.name ?? item.display_name ?? info?.name;
    const displayName =
      typeof nameValue === "string" && nameValue.trim() && nameValue.trim() !== id
        ? nameValue.trim()
        : undefined;

    const capabilities: ModelCapabilities = {};
    if (info && typeof info.vision === "boolean") capabilities.vision = info.vision;
    if (info && typeof info.reasoning === "boolean") capabilities.reasoning = info.reasoning;
    const contextLength = positiveInt(item.context_length) ?? positiveInt(info?.context_length);
    if (contextLength) capabilities.contextLength = contextLength;

    const model: DiscoveredModel = { id };
    if (displayName) model.displayName = displayName;
    if (protocol) model.protocol = protocol;
    if (Object.keys(capabilities).length) model.capabilities = capabilities;
    seen.add(id);
    models.push(model);
  }
  return models;
}

export function snapshotEntries(): SnapshotModel[] {
  return FALLBACK_SNAPSHOT;
}

export { asRecord, positiveInt, stringList };
