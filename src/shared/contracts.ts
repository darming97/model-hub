export const SLOT_IDS = ["opus", "sonnet", "haiku"] as const;

export type SlotId = (typeof SLOT_IDS)[number];

export const SLOT_ROUTE_NAMES: Record<SlotId, string> = {
  opus: "claude-opus-5",
  sonnet: "claude-sonnet-5-5",
  haiku: "claude-haiku-5-5",
};

export type ProviderProtocol = "anthropic" | "openai";
export type AuthStyle = "bearer" | "x-api-key";

export type ProviderAuth =
  | { kind: "none" }
  | { kind: "apiKey"; style: AuthStyle };

export interface ModelCapabilities {
  vision?: boolean;
  reasoning?: boolean;
  contextLength?: number;
}

export interface StoredModel {
  id: string;
  displayName?: string;
  origin: "discovered" | "manual";
  protocol?: ProviderProtocol;
  capabilities?: ModelCapabilities;
}

export interface DiscoveredModel {
  id: string;
  displayName?: string;
  protocol?: ProviderProtocol;
  capabilities?: ModelCapabilities;
}

export interface ProviderValidation {
  ok: boolean;
  checkedAt: string;
  code?: ProviderErrorCode;
  message?: string;
}

export interface Provider {
  id: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  auth: ProviderAuth;
  modelListUrl?: string;
  note?: string;
  discoveryParser?: "commandcode";
  sessionHeader?: string;
  userAgent?: string;
  models: StoredModel[];
  lastValidation?: ProviderValidation;
  createdAt: string;
  updatedAt: string;
}

export interface ModelRef {
  providerId: string;
  modelId: string;
}

export interface SlotState {
  routeName: string;
  modelRef: ModelRef | null;
}

export type Slots = Record<SlotId, SlotState>;

export interface AppSettings {
  host: "127.0.0.1";
  port: number;
  launchAtLogin: boolean;
}

export interface AppState {
  schemaVersion: 1;
  providers: Provider[];
  slots: Slots;
  settings: AppSettings;
}

export type CredentialInput =
  | { action: "keep" }
  | { action: "set"; apiKey: string }
  | { action: "clear" };

export interface ProviderDraft {
  providerId?: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  auth: ProviderAuth;
  modelListUrl?: string;
  note?: string;
  discoveryParser?: "commandcode";
  sessionHeader?: string;
  userAgent?: string;
  credential?: CredentialInput;
}

export type ProviderErrorCode =
  | "invalid_url"
  | "invalid_name"
  | "invalid_response"
  | "api_key_required"
  | "auth_failed"
  | "auth_required"
  | "model_list_unsupported"
  | "unreachable"
  | "rate_limited"
  | "not_found"
  | "conflict"
  | "in_use"
  | "invalid_state";

export type AppErrorCode =
  | ProviderErrorCode
  | "gateway_config_failed"
  | "claude_config_failed"
  | "state_write_failed"
  | "secret_unavailable"
  | "provider_in_use"
  | "model_in_use"
  | "restart_pending"
  | "unknown";

export interface AppError {
  code: AppErrorCode;
  message: string;
  details?: string;
}

export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; error: AppError };

export type ProviderTestResult =
  | {
      ok: true;
      models: DiscoveredModel[];
      warnings: string[];
      authUnsaved?: boolean;
    }
  | { ok: false; code: ProviderErrorCode; message: string };

export type ApplyStatus =
  | "applied"
  | "applied_restart_pending"
  | "applied_claude_not_running"
  | "failed";

export interface ApplyReport {
  status: ApplyStatus;
  slots?: Slots;
  appliedAt?: string;
  warnings?: AppError[];
  error?: AppError;
}

export interface UsageTotals {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
}

export interface UsageLast extends UsageTotals {
  at: string;
  request: number;
  model: string;
}

export interface UsageSummary {
  started_at: string;
  requests: number;
  total: UsageTotals;
  last: UsageLast | null;
}

export type GatewayState =
  | "starting"
  | "running"
  | "unhealthy"
  | "failed"
  | "stopped";

export interface GatewayRuntimeStatus {
  state: GatewayState;
  revision: number;
  routeCount: number;
  error?: AppError;
}

export interface ClaudeRuntimeStatus {
  running: boolean;
  mode: "gateway" | "official" | "unknown";
  drifted: boolean;
  appliedAt?: string;
}

export interface AppRuntimeStatus {
  gateway: GatewayRuntimeStatus;
  claude: ClaudeRuntimeStatus;
  usage?: UsageSummary;
  storageError?: AppError;
}

export interface RestoreOfficialReport {
  status: "restored" | "restored_restart_pending" | "restored_claude_not_running";
}

export interface AppSnapshot {
  state: AppState;
  runtime: AppRuntimeStatus;
}

export interface AppToast {
  kind: "success" | "error" | "info";
  message: string;
}

export interface GatewayRouteUpstream {
  baseUrl: string;
  auth: ProviderAuth;
  apiKey?: string;
  userAgent?: string;
  sessionHeader?: string;
}

export interface GatewayRoute {
  routeName: string;
  modelId: string;
  protocol: ProviderProtocol;
  capabilities?: ModelCapabilities;
  upstream: GatewayRouteUpstream;
}

export interface GatewayConfigureMessage {
  type: "configure";
  revision: number;
  routes: GatewayRoute[];
  host: "127.0.0.1";
  port: number;
}

export type GatewayToMainMessage =
  | { type: "ready"; host: string; port: number }
  | { type: "configured"; revision: number }
  | { type: "fatal"; message: string }
  | { type: "log"; level: "info" | "warn" | "error"; message: string };

export type MainToGatewayMessage = GatewayConfigureMessage;

export interface DesktopBridge {
  getSnapshot(): Promise<AppSnapshot>;
  testProvider(draft: ProviderDraft): Promise<ProviderTestResult>;
  saveProvider(
    draft: ProviderDraft,
    selectedModels: StoredModel[],
  ): Promise<Result<{ providerId: string }>>;
  refreshProvider(id: string): Promise<ProviderTestResult>;
  removeProvider(id: string): Promise<Result<void>>;
  removeModel(providerId: string, modelId: string): Promise<Result<void>>;
  applySlots(nextSlots: Slots): Promise<Result<ApplyReport>>;
  openClaude(): Promise<Result<void>>;
  restoreOfficial(): Promise<Result<RestoreOfficialReport>>;
  onSnapshot(listener: (snapshot: AppSnapshot) => void): () => void;
  onToast(listener: (toast: AppToast) => void): () => void;
}

export interface ProviderTemplate {
  id: string;
  label: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  auth: ProviderAuth;
  description: string;
  keyRequired: boolean;
  discoveryParser?: "commandcode";
  sessionHeader?: string;
  userAgent?: string;
}

export function buildDefaultSlots(): Slots {
  return {
    opus: { routeName: SLOT_ROUTE_NAMES.opus, modelRef: null },
    sonnet: { routeName: SLOT_ROUTE_NAMES.sonnet, modelRef: null },
    haiku: { routeName: SLOT_ROUTE_NAMES.haiku, modelRef: null },
  };
}

export function createDefaultState(): AppState {
  return {
    schemaVersion: 1,
    providers: [],
    slots: buildDefaultSlots(),
    settings: { host: "127.0.0.1", port: 8787, launchAtLogin: false },
  };
}
