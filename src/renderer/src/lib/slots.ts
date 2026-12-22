import {
  SLOT_IDS,
  type AppState,
  type Provider,
  type SlotId,
  type Slots,
  type StoredModel,
} from "../../../shared/contracts.js";

export const SLOT_LABELS: Record<SlotId, string> = {
  opus: "Opus 档",
  sonnet: "Sonnet 档",
  haiku: "Haiku 档",
};

export interface SlotRow {
  slotId: SlotId;
  provider: Provider;
  model: StoredModel;
  label: string;
}

export function slotRows(state: AppState, slots: Slots = state.slots): SlotRow[] {
  const rows: SlotRow[] = [];
  for (const slotId of SLOT_IDS) {
    const ref = slots[slotId]?.modelRef;
    if (!ref) continue;
    const provider = state.providers.find((item) => item.id === ref.providerId);
    const model = provider?.models.find((item) => item.id === ref.modelId);
    if (!provider || !model) continue;
    rows.push({
      slotId,
      provider,
      model,
      label: model.displayName?.trim() || model.id,
    });
  }
  return rows;
}

export function modelLabel(
  state: AppState,
  ref: { providerId: string; modelId: string } | null,
): string {
  if (!ref) return "没有模型";
  const provider = state.providers.find((item) => item.id === ref.providerId);
  const model = provider?.models.find((item) => item.id === ref.modelId);
  return model?.displayName?.trim() || model?.id || "未知模型";
}

export function modelIdFor(
  state: AppState,
  ref: { providerId: string; modelId: string } | null,
): string {
  return ref?.modelId ?? "";
}

export function slotsEqual(left: Slots, right: Slots): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function formatNumber(value: number | undefined): string {
  const number = Number(value);
  return Number.isFinite(number) ? new Intl.NumberFormat().format(number) : "—";
}

export function protocolLabel(provider: Provider): string {
  if (provider.discoveryParser === "commandcode") return "Anthropic + OpenAI";
  return provider.protocol === "anthropic" ? "Anthropic 兼容" : "OpenAI 兼容";
}

export function providerInitial(provider: Provider): string {
  const first = provider.name.trim().charAt(0);
  return first ? first.toUpperCase() : "?";
}

export function providerGlyphClass(provider: Provider): string {
  if (provider.protocol === "anthropic") return "glyph-claude";
  if (provider.auth.kind === "none") return "glyph-neutral";
  return "glyph-deepseek";
}
