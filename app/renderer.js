const $ = (id) => document.getElementById(id);
const logEl = $("log");
const numberFormatter = new Intl.NumberFormat();

let currentState = null;
let ccCatalog = null;

function appendLog(line) {
  const atBottom = logEl.scrollTop + logEl.clientHeight >= logEl.scrollHeight - 4;
  logEl.textContent += (logEl.textContent ? "\n" : "") + line;
  if (atBottom) logEl.scrollTop = logEl.scrollHeight;
}

// Inputs the user may be editing; don't clobber them on every state push.
const editable = [
  "upstreamModel",
  "codexModel",
  "commandcodeModel",
  "commandcodeBaseUrl",
  "routeModel",
  "host",
  "port",
];
let dirty = false;
for (const id of editable) {
  $(id).addEventListener("input", () => {
    dirty = true;
  });
}

function formatCount(value) {
  const number = Number(value);
  return Number.isFinite(number) ? numberFormatter.format(number) : "—";
}

function pluralize(count, singular) {
  return `${formatCount(count)} ${singular}${count === 1 ? "" : "s"}`;
}

function tokenLabel(count) {
  return pluralize(Number(count || 0), "token");
}

function renderUsage(usage) {
  const total = usage?.total || {};
  const last = usage?.last;
  const requests = Number(usage?.requests || 0);

  $("usageTotal").textContent = requests ? formatCount(total.total_tokens) : "—";
  $("usageInput").textContent = requests ? formatCount(total.input_tokens) : "—";
  $("usageOutput").textContent = requests ? formatCount(total.output_tokens) : "—";
  $("usageRequests").textContent = requests
    ? pluralize(requests, "completed request")
    : "No completed requests";
  $("usageLast").textContent = last
    ? `Last request ${tokenLabel(last.total_tokens)}`
    : "Last request —";
}

function formatContext(length) {
  const value = Number(length);
  if (!Number.isFinite(value) || value <= 0) return "";
  if (value >= 1_000_000) {
    const millions = value / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
  }
  if (value >= 1_000) return `${Math.round(value / 1_000)}K`;
  return String(value);
}

function currentSource() {
  const checked = document.querySelector('input[name="source"]:checked');
  return checked ? checked.value : "openrouter";
}

const AUTH_TEXT = {
  openrouter: {
    yes: "Signed in to OpenRouter",
    no: "Not signed in",
  },
  codex: {
    yes: "Codex OAuth token found",
    no: "No Codex OAuth token",
  },
  commandcode: {
    yes: "Command Code API key saved",
    no: "No Command Code API key",
  },
};

function renderAuth(state) {
  const source = state.source;
  const signedIn = !!state.auth?.[source];
  $("authDot").className = "dot " + (signedIn ? "green" : "red");
  $("authText").textContent =
    (signedIn ? AUTH_TEXT[source].yes : AUTH_TEXT[source].no) || "—";

  $("signInBtn").hidden = source !== "openrouter";

  if (source === "codex") {
    $("authHint").textContent =
      "Codex sign-in is handled by the codex CLI (`codex login`) or Hermes; this app reads the existing token.";
  } else if (source === "commandcode") {
    $("authHint").textContent = signedIn
      ? `Key file: ${state.commandCodeAuthFile}`
      : "No key yet. Paste a Command Code API key under Model & routing and click Save key.";
  } else {
    $("authHint").textContent = "";
  }
}

function modelOptionLabel(model) {
  const tags = [];
  if (model.vision) tags.push("vision");
  if (model.reasoning) tags.push("reasoning");
  const context = formatContext(model.context_length);
  const parts = [model.name || model.id];
  if (model.name && model.name !== model.id) parts.push(model.id);
  if (context) parts.push(context);
  if (tags.length) parts.push(tags.join(" / "));
  return parts.join(" · ");
}

function renderModelOptions() {
  const select = $("ccModelSelect");
  if (!select) return;
  const selected = $("commandcodeModel").value.trim();
  const query = $("ccSearch").value.trim().toLowerCase();
  const models = (ccCatalog?.models || []).filter((model) => {
    if (!query) return true;
    return `${model.id} ${model.name || ""} ${model.vendor || ""}`
      .toLowerCase()
      .includes(query);
  });

  select.innerHTML = "";
  const groups = new Map();
  for (const model of models) {
    const vendor = model.vendor || "Command Code";
    if (!groups.has(vendor)) groups.set(vendor, []);
    groups.get(vendor).push(model);
  }

  const preferred = ["Anthropic", "OpenAI", "Command Code"];
  const vendors = [...groups.keys()].sort((a, b) => {
    const rankA = preferred.includes(a) ? preferred.indexOf(a) : preferred.length;
    const rankB = preferred.includes(b) ? preferred.indexOf(b) : preferred.length;
    return rankA - rankB || a.localeCompare(b);
  });

  for (const vendor of vendors) {
    const group = document.createElement("optgroup");
    group.label = vendor;
    for (const model of groups.get(vendor)) {
      const option = document.createElement("option");
      option.value = model.id;
      option.textContent = modelOptionLabel(model);
      if (model.id === selected) option.selected = true;
      group.appendChild(option);
    }
    select.appendChild(group);
  }

  if (!models.length) {
    const option = document.createElement("option");
    option.textContent = "No matching models";
    option.disabled = true;
    select.appendChild(option);
  }

  const sourceLabel =
    ccCatalog?.source === "live"
      ? "Live gateway catalog"
      : ccCatalog?.source === "gateway"
        ? "Gateway catalog"
        : ccCatalog?.source === "snapshot"
          ? "Built-in catalog"
          : "Catalog unavailable";
  $("ccCatalogHint").textContent = ccCatalog
    ? `${sourceLabel} · ${ccCatalog.models.length} models`
    : "Loading models…";
}

async function loadCommandCodeModels(force = false) {
  if (ccCatalog && !force) {
    renderModelOptions();
    return;
  }
  $("ccCatalogHint").textContent = "Loading models…";
  try {
    ccCatalog = await window.api.getCommandCodeModels();
  } catch {
    ccCatalog = { source: "error", models: [] };
  }
  renderModelOptions();
}

function render(state) {
  currentState = state;
  const { running, healthy, settings } = state;
  const source = settings.source;

  for (const radio of document.querySelectorAll('input[name="source"]')) {
    radio.checked = radio.value === source;
  }
  for (const panel of document.querySelectorAll(".source-panel")) {
    panel.hidden = panel.dataset.source !== source;
  }
  $("appTitle").textContent = `Claude × ${state.sourceLabel}`;

  const trayDot = $("trayDot");
  trayDot.className = "dot " + (running && healthy ? "green" : running ? "amber" : "");

  $("gwDot").className = "dot " + (running && healthy ? "green" : running ? "amber" : "red");
  $("gwText").textContent = running
    ? healthy
      ? "Gateway running"
      : "Gateway starting…"
    : "Gateway stopped";
  $("toggleBtn").textContent = running ? "Stop" : "Start";

  renderAuth(state);

  if (!dirty) {
    $("upstreamModel").value = settings.upstreamModel;
    $("codexModel").value = settings.codexModel;
    $("commandcodeModel").value = settings.commandcodeModel;
    $("commandcodeBaseUrl").value = settings.commandcodeBaseUrl;
    $("routeModel").value = settings.routeModel;
    $("host").value = settings.host;
    $("port").value = settings.port;
  }
  $("autostart").checked = !!settings.autostart;
  $("startOnLaunch").checked = !!settings.startGatewayOnLaunch;

  $("ccKeyHint").textContent = state.auth?.commandcode
    ? "A key is saved. Paste a new one to replace it, or save an empty value to clear it."
    : "No key saved yet. The gateway answers 401 until you add one.";

  if (source === "commandcode") {
    if (!ccCatalog) loadCommandCodeModels();
    else renderModelOptions();
  }

  renderUsage(state.health?.usage);
}

async function refresh() {
  const state = await window.api.getState();
  render(state);
}

$("toggleBtn").addEventListener("click", async () => {
  const state = await window.api.getState();
  await (state.running ? window.api.stopGateway() : window.api.startGateway());
  refresh();
});

$("signInBtn").addEventListener("click", () => window.api.signIn());
$("configureBtn").addEventListener("click", () => window.api.configure());
$("restoreBtn").addEventListener("click", () => window.api.restore());

for (const radio of document.querySelectorAll('input[name="source"]')) {
  radio.addEventListener("change", async (event) => {
    if (!event.target.checked) return;
    dirty = false;
    await window.api.saveSettings({ source: event.target.value });
    refresh();
  });
}

$("ccSearch").addEventListener("input", renderModelOptions);

$("ccModelSelect").addEventListener("change", (event) => {
  $("commandcodeModel").value = event.target.value;
  dirty = true;
});

$("saveKeyBtn").addEventListener("click", async () => {
  const button = $("saveKeyBtn");
  button.disabled = true;
  try {
    await window.api.saveCommandCodeKey($("ccKey").value);
    $("ccKey").value = "";
    await refresh();
  } finally {
    button.disabled = false;
  }
});

$("saveBtn").addEventListener("click", async () => {
  const port = parseInt($("port").value, 10);
  await window.api.saveSettings({
    source: currentSource(),
    upstreamModel: $("upstreamModel").value.trim(),
    codexModel: $("codexModel").value.trim(),
    commandcodeModel: $("commandcodeModel").value.trim(),
    commandcodeBaseUrl: $("commandcodeBaseUrl").value.trim(),
    routeModel: $("routeModel").value.trim(),
    host: $("host").value.trim() || "127.0.0.1",
    port: Number.isFinite(port) ? port : 8787,
  });
  dirty = false;
  refresh();
});

$("autostart").addEventListener("change", (e) =>
  window.api.saveSettings({ autostart: e.target.checked }),
);
$("startOnLaunch").addEventListener("change", (e) =>
  window.api.saveSettings({ startGatewayOnLaunch: e.target.checked }),
);

window.api.onLog(appendLog);
window.api.onState((state) => {
  if (currentState?.source === "commandcode" && state.source !== "commandcode") {
    ccCatalog = null;
  }
  render(state);
});

(async () => {
  for (const line of await window.api.getLogs()) appendLog(line);
  refresh();
})();
