import {
  SLOT_IDS,
  SLOT_ROUTE_NAMES,
  type AppState,
  type GatewayRoute,
  type ModelRef,
  type ProviderProtocol,
  type Result,
  type SlotId,
  type Slots,
} from "../../shared/contracts.js";
import { slotsSchema } from "../../shared/schemas.js";

function fail<T>(code: "invalid_state" | "api_key_required", message: string): Result<T> {
  return { ok: false, error: { code, message } };
}

function findModel(state: AppState, ref: ModelRef) {
  const provider = state.providers.find((item) => item.id === ref.providerId);
  const model = provider?.models.find((item) => item.id === ref.modelId);
  return { provider, model };
}

export function validateNextSlots(state: AppState, nextSlots: Slots): Result<Slots> {
  const parsed = slotsSchema.safeParse(nextSlots);
  if (!parsed.success) return fail("invalid_state", "位置配置格式不正确。");
  const normalized = parsed.data as Slots;
  let assigned = 0;
  for (const slotId of SLOT_IDS) {
    const slot = normalized[slotId];
    if (slot.routeName !== SLOT_ROUTE_NAMES[slotId]) {
      return fail("invalid_state", "位置的内部路由名不正确。");
    }
    if (!slot.modelRef) continue;
    const { provider, model } = findModel(state, slot.modelRef);
    if (!provider || !model) return fail("invalid_state", "所选模型不在模型库中。");
    assigned += 1;
  }
  if (assigned === 0) return fail("invalid_state", "至少为一个位置选择模型后再应用。");
  return { ok: true, value: normalized };
}

export function deriveRoutes(
  state: AppState,
  slots: Slots,
  resolveKey: (providerId: string) => string | undefined,
): Result<GatewayRoute[]> {
  const validated = validateNextSlots(state, slots);
  if (!validated.ok) return validated;
  const routes: GatewayRoute[] = [];
  const keys = new Map<string, string | undefined>();

  for (const slotId of SLOT_IDS) {
    const slot = validated.value[slotId];
    if (!slot.modelRef) continue;
    const { provider, model } = findModel(state, slot.modelRef);
    if (!provider || !model) return fail("invalid_state", "所选模型不在模型库中。");
    const protocol: ProviderProtocol = model.protocol ?? provider.protocol;
    let apiKey: string | undefined;
    if (provider.auth.kind === "apiKey") {
      if (!keys.has(provider.id)) keys.set(provider.id, resolveKey(provider.id));
      apiKey = keys.get(provider.id);
      if (!apiKey) return fail("api_key_required", "缺少这个平台保存的 API Key，请重新保存平台。");
    }
    routes.push({
      routeName: SLOT_ROUTE_NAMES[slotId],
      modelId: model.id,
      protocol,
      ...(model.capabilities ? { capabilities: { ...model.capabilities } } : {}),
      upstream: {
        baseUrl: provider.baseUrl,
        auth: provider.auth,
        ...(apiKey ? { apiKey } : {}),
        ...(provider.sessionHeader ? { sessionHeader: provider.sessionHeader } : {}),
        ...(provider.userAgent ? { userAgent: provider.userAgent } : {}),
      },
    });
  }
  return { ok: true, value: routes };
}

export function slotIdsWithModel(slots: Slots): SlotId[] {
  return SLOT_IDS.filter((id) => slots[id].modelRef !== null);
}
