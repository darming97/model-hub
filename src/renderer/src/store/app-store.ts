import { create } from "zustand";
import type { AppSnapshot, AppToast, Provider, Slots } from "../../../shared/contracts.js";

export type PageId = "overview" | "models" | "platforms" | "connect";

interface RendererState {
  snapshot: AppSnapshot | null;
  page: PageId;
  connectProviderId: string | null;
  connectTemplateId: string | null;
  toast: AppToast | null;
}

export const useAppStore = create<RendererState>(() => ({
  snapshot: null,
  page: "overview",
  connectProviderId: null,
  connectTemplateId: null,
  toast: null,
}));

let toastTimer: ReturnType<typeof setTimeout> | undefined;

export function showToast(toast: AppToast): void {
  useAppStore.setState({ toast });
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => useAppStore.setState({ toast: null }), 3500);
}

export function dismissToast(): void {
  useAppStore.setState({ toast: null });
}

export function navigate(page: PageId): void {
  useAppStore.setState({ page });
}

export function openConnect(options: { providerId?: string; templateId?: string } = {}): void {
  useAppStore.setState({
    page: "connect",
    connectProviderId: options.providerId ?? null,
    connectTemplateId: options.templateId ?? null,
  });
}

export async function refreshSnapshot(): Promise<AppSnapshot | null> {
  try {
    const snapshot = await window.modelDock.getSnapshot();
    useAppStore.setState({ snapshot });
    return snapshot;
  } catch {
    showToast({ kind: "error", message: "无法读取模型坞当前状态。" });
    return null;
  }
}

export async function connectBridge(): Promise<() => void> {
  try {
    const snapshot = await window.modelDock.getSnapshot();
    useAppStore.setState({ snapshot });
  } catch {
    showToast({ kind: "error", message: "无法连接模型坞主进程。" });
  }
  const offSnapshot = window.modelDock.onSnapshot((snapshot) => {
    useAppStore.setState({ snapshot });
  });
  const offToast = window.modelDock.onToast((toast) => showToast(toast));
  return () => {
    offSnapshot();
    offToast();
  };
}

export function providerForSnapshot(snapshot: AppSnapshot, providerId: string): Provider | undefined {
  return snapshot.state.providers.find((provider) => provider.id === providerId);
}

export function modelKey(ref: { providerId: string; modelId: string } | null): string {
  return ref ? `${ref.providerId}\u0000${ref.modelId}` : "";
}

export function copySlots(slots: Slots): Slots {
  return structuredClone(slots);
}
