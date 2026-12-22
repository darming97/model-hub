import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  nativeImage,
  safeStorage,
} from "electron";
import { appendFileSync, mkdirSync } from "node:fs";
import path, { join } from "node:path";
import { fileURLToPath } from "node:url";
import { registerIpc } from "./ipc.js";
import { AppService } from "./services/app-service.js";
import { ClaudeDesktopService } from "./services/claude-service.js";
import { GatewaySupervisor } from "./services/gateway-supervisor.js";
import { applyLegacyImport } from "./services/legacy-import-apply.js";
import { defaultLegacyImportPaths, planLegacyImport } from "./services/legacy-import.js";
import { ProviderService } from "./services/provider-service.js";
import { SecretStore, type SecretCrypto } from "./services/secret-store.js";
import { StateStore } from "./services/state-store.js";

const here = path.dirname(fileURLToPath(import.meta.url));

if (process.env.MODEL_HUB_USER_DATA?.trim()) {
  app.setPath("userData", path.resolve(process.env.MODEL_HUB_USER_DATA));
}
app.setName("模型坞");

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let appService: AppService | null = null;
let quitting = false;
let lifecycleReady = false;

function log(message: string): void {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  try {
    const dir = join(app.getPath("userData"), "logs");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "main.log"), line, { mode: 0o600 });
  } catch {
    // Logging must never break startup.
  }
  console.error(line.trimEnd());
}

function showWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  mainWindow.show();
  mainWindow.focus();
}

function createWindow(): void {
  const preload = join(here, "../preload/index.cjs");
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 980,
    minHeight: 680,
    show: false,
    title: "模型坞",
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    backgroundColor: "#f3f4ef",
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.on("close", (event) => {
    if (!quitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, url) => {
    const devUrl = process.env.ELECTRON_RENDERER_URL;
    if (devUrl && url.startsWith(devUrl)) return;
    if (url.startsWith("file://")) return;
    event.preventDefault();
  });
  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(join(here, "../renderer/index.html"));
  }
}

function refreshTrayMenu(): void {
  if (!tray) return;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "打开 模型坞", click: () => showWindow() },
      {
        label: "打开 Claude Desktop",
        click: () => void appService?.openClaude(),
      },
      { type: "separator" },
      {
        label: "退出模型坞（本地网关会停止）",
        click: () => app.quit(),
      },
    ]),
  );
  const status = appService ? "模型坞" : "模型坞 · 启动中";
  tray.setToolTip(status);
}

function createTray(): void {
  const assetsDir = join(app.getAppPath(), "app", "assets");
  const isMac = process.platform === "darwin";
  // The macOS menu bar always uses the monochrome template; the OS tints it
  // for light/dark menu bars. Other platforms use the coloured dock mark.
  let image = nativeImage.createFromPath(
    join(assetsDir, isMac ? "tray-template.png" : "tray-active.png"),
  );
  if (isMac) image.setTemplateImage(true);
  if (image.isEmpty()) image = nativeImage.createEmpty();
  tray = new Tray(
    image.isEmpty()
      ? nativeImage.createFromDataURL(
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        )
      : image,
  );
  tray.on("click", () => showWindow());
  refreshTrayMenu();
}

function electronSecretCrypto(): SecretCrypto {
  return {
    isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
    encryptString: (plain) => safeStorage.encryptString(plain),
    decryptString: (cipher) => safeStorage.decryptString(cipher),
  };
}

async function importLegacyIfRequested(stateStore: StateStore, secretStore: SecretStore): Promise<void> {
  const requested =
    process.argv.includes("--import-legacy") || process.env.MODEL_HUB_IMPORT_LEGACY === "1";
  if (!requested) return;
  log("legacy import requested");
  try {
    const plan = await planLegacyImport(defaultLegacyImportPaths());
    const applied = await applyLegacyImport(plan, {
      stateStore,
      secretStore,
      launchAtLogin: true,
    });
    if (!applied.ok) {
      log(`legacy import failed: ${applied.error.code} ${applied.error.message}`);
      return;
    }
    const usedSlots = Object.entries(applied.value.state.slots)
      .filter(([, slot]) => slot.modelRef)
      .map(([slotId]) => slotId)
      .join(",");
    log(
      `legacy import ok: providers=${applied.value.importedProviders} secrets=${applied.value.importedSecrets} slots=${usedSlots || "none"} unresolved=${plan.unresolved.length} conflicts=${plan.conflicts.length}`,
    );
  } catch (error) {
    log(`legacy import error: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function applyLoginItemPreference(openAtLogin: boolean): void {
  if (!app.isPackaged || process.env.MODEL_HUB_USER_DATA || process.env.MODEL_HUB_PORT) return;
  try {
    app.setLoginItemSettings({ openAtLogin });
    log(`login item openAtLogin=${openAtLogin}`);
  } catch (error) {
    log(`login item update failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function bootstrap(): Promise<void> {
  const userData = app.getPath("userData");
  const envPort = Number(process.env.MODEL_HUB_PORT);
  const portOverride = Number.isInteger(envPort) && envPort >= 1024 && envPort <= 65535 ? envPort : undefined;
  const port = portOverride ?? 8787;

  const stateStore = new StateStore(userData);
  const secretStore = new SecretStore(userData, electronSecretCrypto());
  log(`data directory: ${userData}`);
  await importLegacyIfRequested(stateStore, secretStore);
  const providerService = new ProviderService({ secretStore });
  const gateway = new GatewaySupervisor({
    entryPath: join(here, "gateway.js"),
    host: "127.0.0.1",
    port,
    log,
    onStatus: () => appService?.notifyRuntimeChanged(),
  });
  const disableClaudeProcessControl = process.env.MODEL_HUB_DISABLE_CLAUDE_CONTROL === "1";
  const claude = new ClaudeDesktopService({
    claudeDir: process.env.CLAUDE_3P_DIR || undefined,
    backupDir: join(userData, "backups", "claude-3p"),
    ...(disableClaudeProcessControl
      ? {
          isClaudeRunning: async () => false,
          quitClaude: async () => {},
          launchClaude: async () => {},
        }
      : {}),
  });
  appService = new AppService({
    stateStore,
    secretStore,
    providerService,
    gateway,
    claude,
    ...(portOverride ? { portOverride } : {}),
  });
  registerIpc(appService, () => mainWindow);
  const initialized = await appService.initialize();
  if (!initialized.ok) log(`initialize failed: ${initialized.error.message}`);
  else applyLoginItemPreference(initialized.value.state.settings.launchAtLogin);
  log("model hub main process ready");
  if (process.platform === "darwin") app.dock?.hide();
  createTray();
  createWindow();
  refreshTrayMenu();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => showWindow());
  app.on("activate", () => showWindow());
  app.on("window-all-closed", () => {
    // Menu-bar app keeps running until the user explicitly quits.
  });
  app.on("before-quit", (event) => {
    if (quitting || !lifecycleReady) return;
    event.preventDefault();
    quitting = true;
    void (async () => {
      try {
        await appService?.stop();
      } catch (error) {
        log(`stop error: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        app.quit();
      }
    })();
  });
  app.whenReady().then(async () => {
    lifecycleReady = true;
    try {
      await bootstrap();
    } catch (error) {
      log(`bootstrap error: ${error instanceof Error ? error.stack || error.message : String(error)}`);
    }
  });
}
