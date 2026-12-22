import { ipcMain, type BrowserWindow } from "electron";
import type {
  AppSnapshot,
  ProviderDraft,
  Result,
  Slots,
  StoredModel,
} from "../shared/contracts.js";
import type { AppService } from "./services/app-service.js";

export function registerIpc(
  service: AppService,
  getWindow: () => BrowserWindow | null,
): () => void {
  ipcMain.handle("modelDock:getSnapshot", () => service.getSnapshot());
  ipcMain.handle("modelDock:testProvider", (_event, draft: ProviderDraft) => service.testProvider(draft));
  ipcMain.handle(
    "modelDock:saveProvider",
    (_event, draft: ProviderDraft, selectedModels: StoredModel[]) =>
      service.saveProvider(draft, selectedModels),
  );
  ipcMain.handle("modelDock:refreshProvider", (_event, id: string) => service.refreshProvider(id));
  ipcMain.handle("modelDock:removeProvider", (_event, id: string) => service.removeProvider(id));
  ipcMain.handle("modelDock:removeModel", (_event, providerId: string, modelId: string) =>
    service.removeModel(providerId, modelId),
  );
  ipcMain.handle("modelDock:applySlots", (_event, nextSlots: Slots) => service.applySlots(nextSlots));
  ipcMain.handle("modelDock:openClaude", () => service.openClaude());
  ipcMain.handle("modelDock:restoreOfficial", () => service.restoreOfficial());

  return service.subscribe((snapshot: AppSnapshot) => {
    const window = getWindow();
    if (window && !window.isDestroyed()) {
      window.webContents.send("modelDock:snapshot", snapshot);
    }
  });
}
