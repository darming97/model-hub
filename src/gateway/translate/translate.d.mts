import type { IncomingMessage, ServerResponse } from "node:http";

export interface AnthropicToChatOptions {
  vision?: boolean;
  log?: (message: string) => void;
  visionPlaceholder?: string;
  warnedVision?: Set<string>;
}

export function normalizeAnthropicRequest(
  payload: Record<string, unknown>,
  onNormalize?: (message: string) => void,
): Record<string, unknown>;

export function anthropicToChatRequest(
  payload: Record<string, unknown>,
  model: string,
  options?: AnthropicToChatOptions,
): Record<string, unknown>;

export function chatResponseToAnthropic(
  payload: unknown,
  options?: { model?: string },
): Record<string, unknown>;

export interface UsageTrackerLike {
  record(usage: unknown, meta?: Record<string, unknown>): unknown;
}

export interface StreamContext {
  routeModel: string;
  upstreamModel: string;
  usageTracker: UsageTrackerLike;
  sanitize?: (text: string) => string;
}

export function isEventStream(response: Response): boolean;

export function streamChatAsAnthropic(
  webStream: ReadableStream<Uint8Array> | null,
  res: ServerResponse,
  ctx: StreamContext,
): Promise<void>;

export function pipeAnthropicSse(
  webStream: ReadableStream<Uint8Array> | null,
  res: ServerResponse,
  ctx: StreamContext,
): Promise<void>;

export type { IncomingMessage };
