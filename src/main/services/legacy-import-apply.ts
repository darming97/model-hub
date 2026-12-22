import {
  createDefaultState,
  type AppError,
  type AppState,
  type Result,
} from "../../shared/contracts.js";
import type { SecretStore } from "./secret-store.js";
import type { StateStore } from "./state-store.js";
import type { LegacyImportPlan } from "./legacy-import.js";

export interface ApplyLegacyImportOptions {
  stateStore: StateStore;
  secretStore: Pick<SecretStore, "get" | "set" | "delete">;
  now?: () => Date;
  launchAtLogin?: boolean;
}

export interface AppliedLegacyImport {
  state: AppState;
  importedProviders: number;
  importedSecrets: number;
}

function fail<T>(code: AppError["code"], message: string): Result<T> {
  return { ok: false, error: { code, message } };
}

function hasConfiguredState(state: AppState): boolean {
  return (
    state.providers.length > 0 ||
    Object.values(state.slots).some((slot) => slot.modelRef !== null)
  );
}

/**
 * Writes a reviewed legacy plan into the formal app data directory.
 * Refuses to overwrite already-configured state. If any secret write or the
 * final state write fails, previously written secrets are restored/deleted.
 */
export async function applyLegacyImport(
  plan: LegacyImportPlan,
  options: ApplyLegacyImportOptions,
): Promise<Result<AppliedLegacyImport>> {
  const existing = await options.stateStore.load();
  if (!existing.ok) {
    return fail("invalid_state", "现有状态文件无法读取；为避免覆盖，迁移已停止。");
  }
  if (hasConfiguredState(existing.value)) {
    return fail("conflict", "已经存在平台或位置配置；迁移不会覆盖现有数据。");
  }

  const nextState: AppState = {
    ...createDefaultState(),
    providers: structuredClone(plan.providers),
    slots: structuredClone(plan.slots),
    settings: {
      ...createDefaultState().settings,
      ...(options.launchAtLogin !== undefined ? { launchAtLogin: options.launchAtLogin } : {}),
    },
  };

  const rollback: Array<{ providerId: string; previous: string | undefined }> = [];
  const applySecrets = async (): Promise<Result<void>> => {
    for (const provider of plan.providers) {
      const key = plan.secrets[provider.id];
      if (!key) continue;
      const previous = await options.secretStore.get(provider.id);
      const previousValue = previous.ok ? previous.value : undefined;
      const written = await options.secretStore.set(provider.id, key);
      if (!written.ok) return written;
      rollback.push({ providerId: provider.id, previous: previousValue });
    }
    return { ok: true, value: undefined };
  };

  const revertSecrets = async (): Promise<void> => {
    for (const item of rollback.reverse()) {
      if (item.previous === undefined) await options.secretStore.delete(item.providerId);
      else await options.secretStore.set(item.providerId, item.previous);
    }
  };

  const secretsResult = await applySecrets();
  if (!secretsResult.ok) {
    await revertSecrets();
    return secretsResult;
  }

  const saved = await options.stateStore.save(nextState);
  if (!saved.ok) {
    await revertSecrets();
    return saved;
  }

  return {
    ok: true,
    value: {
      state: nextState,
      importedProviders: nextState.providers.length,
      importedSecrets: rollback.length,
    },
  };
}
