import { app, Tray, Menu, BrowserWindow, ipcMain, nativeImage } from "electron";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { COMMANDCODE_MODEL_SNAPSHOT } from "../src/commandcode-model-catalog.mjs";
import {
  defaultCommandCodeAuthFile,
  defaultOpenRouterAuthFile,
  userConfigDir,
} from "../src/platform-paths.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, "..");
const oauthScript = path.join(projectRoot, "src", "openrouter-oauth-login.mjs");
const restoreScript = path.join(projectRoot, "scripts", "restore-claude.mjs");

const SOURCES = {
  openrouter: {
    label: "OpenRouter",
    gatewayScript: path.join(projectRoot, "src", "openrouter-gateway.mjs"),
    configureScript: path.join(projectRoot, "scripts", "configure-openrouter.mjs"),
    modelKey: "upstreamModel",
    signIn: "oauth",
  },
  codex: {
    label: "Codex OAuth",
    gatewayScript: path.join(projectRoot, "src", "codex-oauth-gateway.mjs"),
    configureScript: path.join(projectRoot, "scripts", "configure-openrouter.mjs"),
    modelKey: "codexModel",
    signIn: "codex-cli",
  },
  commandcode: {
    label: "Command Code",
    gatewayScript: path.join(projectRoot, "src", "commandcode-gateway.mjs"),
    configureScript: path.join(projectRoot, "scripts", "configure-commandcode.mjs"),
    modelKey: "commandcodeModel",
    signIn: "api-key",
  },
};

const settingsPath = path.join(
  userConfigDir("claude-openrouter-gateway"),
  "app-settings.json",
);

const DEFAULTS = {
  source: "openrouter",
  host: "127.0.0.1",
  port: 8787,
  routeModel: "claude-sonnet-4-5",
  upstreamModel: "anthropic/claude-sonnet-4.5",
  codexModel: "gpt-5.5",
  commandcodeModel: "claude-sonnet-5-5",
  commandcodeBaseUrl: "https://api.commandcode.ai/provider",
  autostart: false,
  startGatewayOnLaunch: true,
};

function loadSettings() {
  try {
    const stored = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    const merged = { ...DEFAULTS, ...stored };
    if (!SOURCES[merged.source]) merged.source = "openrouter";
    return merged;
  } catch {
    return { ...DEFAULTS };
  }
}

function saveSettings(next) {
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(settingsPath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
}

let settings = loadSettings();
let tray = null;
let win = null;
let gatewayProc = null;
let lastHealth = null;
let icons = null;
const logBuffer = [];

function activeSource() {
  return SOURCES[settings.source] || SOURCES.openrouter;
}

function sourceLabel() {
  return activeSource().label;
}

function pushLog(text) {
  for (const raw of String(text).split("\n")) {
    const line = raw.trimEnd();
    if (!line) continue;
    const entry = `[${new Date().toLocaleTimeString()}] ${line}`;
    logBuffer.push(entry);
    if (logBuffer.length > 500) logBuffer.shift();
    if (win && !win.isDestroyed()) win.webContents.send("log", entry);
  }
}

function sourceEnv(source = settings.source) {
  const common = { CLAUDE_ROUTE_MODEL: settings.routeModel };
  if (source === "codex") {
    return {
      ...common,
      CODEX_GATEWAY_HOST: settings.host,
      CODEX_GATEWAY_PORT: String(settings.port),
      CODEX_MODEL: settings.codexModel,
    };
  }
  if (source === "commandcode") {
    return {
      ...common,
      COMMANDCODE_GATEWAY_HOST: settings.host,
      COMMANDCODE_GATEWAY_PORT: String(settings.port),
      COMMANDCODE_MODEL: settings.commandcodeModel,
      ...(settings.commandcodeBaseUrl
        ? { COMMANDCODE_BASE_URL: settings.commandcodeBaseUrl }
        : {}),
    };
  }
  return {
    ...common,
    OPENROUTER_GATEWAY_HOST: settings.host,
    OPENROUTER_GATEWAY_PORT: String(settings.port),
    OPENROUTER_MODEL: settings.upstreamModel,
  };
}

function nodeEnv(extra = {}) {
  return {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    ...sourceEnv(),
    ...extra,
  };
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

function hasOpenRouterAuth() {
  const auth = readJson(defaultOpenRouterAuthFile());
  return typeof auth?.key === "string" && auth.key.trim().length > 0;
}

function hasCodexAuth() {
  if (process.env.CODEX_ACCESS_TOKEN?.trim()) return true;
  if (process.env.OPENAI_CODEX_ACCESS_TOKEN?.trim()) return true;
  const file =
    process.env.CODEX_AUTH_FILE ||
    path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "auth.json");
  const payload = readJson(file);
  return Boolean(
    payload?.tokens?.access_token || payload?.access_token,
  );
}

function hasCommandCodeAuth() {
  if (process.env.COMMANDCODE_API_KEY?.trim()) return true;
  const auth = readJson(defaultCommandCodeAuthFile());
  return Boolean(
    (typeof auth?.key === "string" && auth.key.trim()) ||
      (typeof auth?.apiKey === "string" && auth.apiKey.trim()),
  );
}

function hasAuthFor(source) {
  if (source === "codex") return hasCodexAuth();
  if (source === "commandcode") return hasCommandCodeAuth();
  return hasOpenRouterAuth();
}

function trayImage() {
  if (!icons) {
    const dir = path.join(here, "assets");
    icons = {
      active: nativeImage.createFromPath(path.join(dir, "tray-active.png")),
      idle: nativeImage.createFromPath(path.join(dir, "tray-idle.png")),
    };
  }
  return gatewayProc && lastHealth ? icons.active : icons.idle;
}

function startGateway() {
  if (gatewayProc) return;
  const source = settings.source;
  const gatewayScript = SOURCES[source].gatewayScript;
  gatewayProc = spawn(process.execPath, [gatewayScript], { env: nodeEnv() });
  gatewayProc.stdout.on("data", (d) => pushLog(d.toString()));
  gatewayProc.stderr.on("data", (d) => pushLog(d.toString()));
  gatewayProc.on("error", (err) => pushLog(`gateway error: ${err.message}`));
  gatewayProc.on("exit", (code, signal) => {
    pushLog(`gateway stopped (code=${code ?? "?"} signal=${signal ?? "none"})`);
    gatewayProc = null;
    lastHealth = null;
    updateUI();
  });
  pushLog(`${sourceLabel()} gateway launching on http://${settings.host}:${settings.port}`);
  if (source === "commandcode" && !hasCommandCodeAuth()) {
    pushLog(
      "No Command Code API key configured yet — open Settings, paste a key, and click Save key.",
    );
  }
  updateUI();
}

function stopGateway() {
  if (gatewayProc) gatewayProc.kill("SIGTERM");
}

function runScript(scriptPath, label) {
  pushLog(`${label}…`);
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [scriptPath], { env: nodeEnv() });
    proc.stdout.on("data", (d) => pushLog(d.toString()));
    proc.stderr.on("data", (d) => pushLog(d.toString()));
    proc.on("error", reject);
    proc.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`${label} exited with code ${code}`)),
    );
  });
}

async function signIn() {
  if (settings.source !== "openrouter") return;
  try {
    await runScript(oauthScript, "OpenRouter sign-in");
    pushLog("OpenRouter sign-in complete");
  } catch (err) {
    pushLog(`sign-in failed: ${err.message}`);
  }
  updateUI();
}

async function configureClaude() {
  try {
    await runScript(activeSource().configureScript, "Writing Claude Desktop 3p config");
    pushLog("Claude Desktop configured — relaunch Claude Desktop to apply");
  } catch (err) {
    pushLog(`configure failed: ${err.message}`);
  }
  updateUI();
}

async function restoreClaude() {
  try {
    await runScript(restoreScript, "Restoring official Claude Desktop mode");
    pushLog("Claude Desktop restored to official mode — relaunch Claude Desktop to apply");
  } catch (err) {
    pushLog(`restore failed: ${err.message}`);
  }
  updateUI();
}

function linuxAutostartFile() {
  const cfg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(cfg, "autostart", "claude-openrouter-gateway.desktop");
}

function applyAutostart(enabled) {
  try {
    app.setLoginItemSettings({ openAtLogin: enabled });
  } catch {
    // Not all platforms support this; the Linux .desktop entry below is the fallback.
  }
  if (process.platform !== "linux") return;
  const file = linuxAutostartFile();
  try {
    if (!enabled) {
      fs.rmSync(file, { force: true });
      return;
    }
    const exec = app.isPackaged
      ? `"${process.execPath}"`
      : `"${process.execPath}" "${path.join(here, "main.mjs")}"`;
    const desktop = [
      "[Desktop Entry]",
      "Type=Application",
      "Name=Claude Gateway",
      `Exec=${exec}`,
      "X-GNOME-Autostart-enabled=true",
      "",
    ].join("\n");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, desktop);
  } catch (err) {
    pushLog(`could not update autostart: ${err.message}`);
  }
}

async function pollHealth() {
  if (!gatewayProc) {
    if (lastHealth !== null) {
      lastHealth = null;
      updateUI();
    }
    return;
  }
  const before = lastHealth;
  try {
    const res = await fetch(`http://${settings.host}:${settings.port}/health`, {
      signal: AbortSignal.timeout(2000),
    });
    lastHealth = res.ok ? await res.json() : null;
  } catch {
    lastHealth = null;
  }
  if (JSON.stringify(before) !== JSON.stringify(lastHealth)) updateUI();
}

function statusLabel() {
  if (!gatewayProc) return "Gateway: stopped";
  return lastHealth ? `Gateway: running (${sourceLabel()})` : "Gateway: starting…";
}

function formatCount(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "0";
  return new Intl.NumberFormat().format(number);
}

function usageLabel() {
  const usage = lastHealth?.usage;
  if (!usage?.requests) return "Session tokens: none yet";
  const total = usage.total || {};
  const requestLabel = usage.requests === 1 ? "request" : "requests";
  return `Session tokens: ${formatCount(total.total_tokens)} (${formatCount(usage.requests)} ${requestLabel})`;
}

function authLabel() {
  if (settings.source === "openrouter") {
    return hasOpenRouterAuth() ? "✓ Signed in to OpenRouter" : "✗ Not signed in";
  }
  if (settings.source === "codex") {
    return hasCodexAuth()
      ? "✓ Codex OAuth token found"
      : "✗ No Codex OAuth token (run `codex login`)";
  }
  return hasCommandCodeAuth()
    ? "✓ Command Code API key saved"
    : "✗ No Command Code API key";
}

function gatewayActionLabel(verb) {
  const prefix = settings.source === "commandcode" ? "Command Code " : "";
  return `${verb} ${prefix}gateway`;
}

function activeModelLabel() {
  const source = settings.source;
  if (source === "codex") return `Model: ${settings.codexModel}`;
  if (source === "commandcode") return `Model: ${settings.commandcodeModel}`;
  return `Model: ${settings.upstreamModel}`;
}

function getState() {
  return {
    settings,
    source: settings.source,
    sourceLabel: sourceLabel(),
    running: !!gatewayProc,
    healthy: !!lastHealth,
    signedIn: hasAuthFor(settings.source),
    auth: {
      openrouter: hasOpenRouterAuth(),
      codex: hasCodexAuth(),
      commandcode: hasCommandCodeAuth(),
    },
    health: lastHealth,
    authFile: defaultOpenRouterAuthFile(),
    commandCodeAuthFile: defaultCommandCodeAuthFile(),
  };
}

async function commandCodeModels() {
  const fallback = {
    source: "snapshot",
    models: COMMANDCODE_MODEL_SNAPSHOT.map((model) => ({ ...model })),
  };
  if (!gatewayProc) return fallback;
  try {
    const res = await fetch(`http://${settings.host}:${settings.port}/v1/models`, {
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return fallback;
    const payload = await res.json();
    if (!Array.isArray(payload?.data) || !payload.data.length) return fallback;
    return {
      source: payload.data.some((model) => model.vendor) ? "live" : "gateway",
      models: payload.data.map((model) => ({
        id: model.id,
        name: model.display_name || model.name || model.id,
        vendor: model.vendor || "Command Code",
        context_length: model.context_length ?? null,
        vision: model.vision === true,
        reasoning: model.reasoning === true,
      })),
    };
  } catch {
    return fallback;
  }
}

function saveCommandCodeKey(key) {
  const trimmed = String(key || "").trim();
  const file = defaultCommandCodeAuthFile();
  if (!trimmed) {
    fs.rmSync(file, { force: true });
    pushLog("Command Code API key cleared");
    updateUI();
    return getState();
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ key: trimmed }, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Best effort on platforms that do not support POSIX modes.
  }
  pushLog("Command Code API key saved");
  updateUI();
  return getState();
}

function buildMenu() {
  const template = [
    { label: statusLabel(), enabled: false },
    { label: authLabel(), enabled: false },
    { label: usageLabel(), enabled: false },
    { type: "separator" },
    gatewayProc
      ? { label: gatewayActionLabel("Stop"), click: stopGateway }
      : { label: gatewayActionLabel("Start"), click: startGateway },
  ];

  if (settings.source === "openrouter") {
    template.push({ label: "Sign in to OpenRouter…", click: signIn });
  } else if (settings.source === "commandcode") {
    template.push({ label: "Command Code settings…", click: showWindow });
  } else {
    template.push({ label: "Sign in with: codex login", enabled: false });
  }

  template.push(
    { label: "Configure Claude Desktop", click: configureClaude },
    { label: "Restore official Claude Desktop", click: restoreClaude },
    { type: "separator" },
    { label: activeModelLabel(), enabled: false },
    { label: "Settings…", click: showWindow },
    { type: "separator" },
    {
      label: "Quit",
      click: () => {
        stopGateway();
        app.quit();
      },
    },
  );

  return Menu.buildFromTemplate(template);
}

function updateUI() {
  if (tray) {
    tray.setContextMenu(buildMenu());
    tray.setToolTip(`Claude × ${sourceLabel()} — ${statusLabel()}`);
    tray.setImage(trayImage());
  }
  if (win && !win.isDestroyed()) {
    win.setTitle(`Claude × ${sourceLabel()}`);
    win.webContents.send("state", getState());
  }
}

function showWindow() {
  if (win && !win.isDestroyed()) {
    win.show();
    win.focus();
    return;
  }
  win = new BrowserWindow({
    width: 560,
    height: 880,
    resizable: true,
    title: `Claude × ${sourceLabel()}`,
    icon: path.join(here, "assets", "icon.png"),
    webPreferences: { preload: path.join(here, "preload.cjs") },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(here, "settings.html"));
  win.on("closed", () => {
    win = null;
  });
}

ipcMain.handle("get-state", () => getState());
ipcMain.handle("get-logs", () => logBuffer.slice());
ipcMain.handle("get-commandcode-models", () => commandCodeModels());
ipcMain.handle("save-commandcode-key", (_event, key) => saveCommandCodeKey(key));
ipcMain.handle("sign-in", () => signIn());
ipcMain.handle("configure", () => configureClaude());
ipcMain.handle("restore", () => restoreClaude());
ipcMain.handle("start-gateway", () => startGateway());
ipcMain.handle("stop-gateway", () => stopGateway());
ipcMain.handle("save-settings", (_event, patch) => {
  const restartNeeded =
    gatewayProc &&
    [
      "source",
      "host",
      "port",
      "routeModel",
      "upstreamModel",
      "codexModel",
      "commandcodeModel",
      "commandcodeBaseUrl",
    ].some((key) => key in patch && patch[key] !== settings[key]);
  settings = { ...settings, ...patch };
  saveSettings(settings);
  if ("autostart" in patch) applyAutostart(settings.autostart);
  if (restartNeeded) {
    pushLog("settings changed — restarting gateway");
    // The "exit" handler set in startGateway() clears gatewayProc, so relaunch after it fires.
    gatewayProc.once("exit", () => startGateway());
    stopGateway();
  }
  updateUI();
  return getState();
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);
  app.whenReady().then(() => {
    if (process.platform === "darwin") app.dock?.hide();
    tray = new Tray(trayImage());
    tray.on("click", showWindow);
    updateUI();
    // Command Code starts even without a key so /health and /v1/models work;
    // inference answers 401 until a key is saved. The other sources keep their
    // original "only start when credentials exist" behavior.
    const shouldAutoStart =
      settings.startGatewayOnLaunch &&
      (settings.source === "commandcode" || hasAuthFor(settings.source));
    if (shouldAutoStart) startGateway();
    pollHealth();
    setInterval(pollHealth, 4000);
  });
  // Keep running in the tray after the settings window is closed.
  app.on("window-all-closed", () => {});
  app.on("before-quit", stopGateway);
}
