import { contextBridge, ipcRenderer } from "electron";
import type {
  AppSnapshot,
  AppToast,
  DesktopBridge,
  ProviderDraft,
  Slots,
  StoredModel,
} from "../shared/contracts.js";

const bridge: DesktopBridge = {
  getSnapshot: () => ipcRenderer.invoke("modelDock:getSnapshot"),
  testProvider: (draft: ProviderDraft) => ipcRenderer.invoke("modelDock:testProvider", draft),
  saveProvider: (draft: ProviderDraft, selectedModels: StoredModel[]) =>
    ipcRenderer.invoke("modelDock:saveProvider", draft, selectedModels),
  refreshProvider: (id: string) => ipcRenderer.invoke("modelDock:refreshProvider", id),
  removeProvider: (id: string) => ipcRenderer.invoke("modelDock:removeProvider", id),
  removeModel: (providerId: string, modelId: string) =>
    ipcRenderer.invoke("modelDock:removeModel", providerId, modelId),
  applySlots: (nextSlots: Slots) => ipcRenderer.invoke("modelDock:applySlots", nextSlots),
  openClaude: () => ipcRenderer.invoke("modelDock:openClaude"),
  restoreOfficial: () => ipcRenderer.invoke("modelDock:restoreOfficial"),
  onSnapshot: (listener: (snapshot: AppSnapshot) => void) => {
    const handler = (_event: unknown, snapshot: AppSnapshot) => listener(snapshot);
    ipcRenderer.on("modelDock:snapshot", handler);
    return () => ipcRenderer.removeListener("modelDock:snapshot", handler);
  },
  onToast: (listener: (toast: AppToast) => void) => {
    const handler = (_event: unknown, toast: AppToast) => listener(toast);
    ipcRenderer.on("modelDock:toast", handler);
    return () => ipcRenderer.removeListener("modelDock:toast", handler);
  },
};

contextBridge.exposeInMainWorld("modelDock", bridge);
