#!/usr/bin/env node
// Isolated Electron end-to-end smoke test.
// Usage: npm run build && node tests/e2e/smoke.mjs
import { _electron as electron } from "@playwright/test";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

const root = process.cwd();
const temp = await mkdtemp(path.join(tmpdir(), "model-hub-e2e-"));
async function freePort() {
  const probe = createNetServer();
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}
const gatewayPort = await freePort();
const upstreamCalls = [];
let upstreamClosed = false;

const upstream = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString("utf8");
  let body;
  try {
    body = raw ? JSON.parse(raw) : undefined;
  } catch {
    body = raw;
  }
  upstreamCalls.push({ method: req.method, url: req.url, headers: req.headers, body });
  if (req.method === "GET" && req.url === "/v1/models") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      data: [
        { id: "mock-model-1", name: "Mock Model One", context_length: 65536 },
        { id: "mock-model-2", name: "Mock Model Two" },
      ],
    }));
    return;
  }
  if (req.method === "POST" && req.url === "/v1/chat/completions") {
    if (req.headers.authorization !== "Bearer sk-e2e-secret" || body?.model !== "mock-model-1") {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "bad upstream request" } }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "chatcmpl-e2e",
      model: "mock-model-1",
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: "pong from mock" } }],
      usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 },
    }));
    return;
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: { message: "not found" } }));
});
await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
const upstreamPort = upstream.address().port;

const app = await electron.launch({
  args: ["."],
  cwd: root,
  env: {
    ...process.env,
    MODEL_HUB_USER_DATA: path.join(temp, "userData"),
    MODEL_HUB_PORT: String(gatewayPort),
    CLAUDE_3P_DIR: path.join(temp, "Claude-3p"),
    MODEL_HUB_DISABLE_CLAUDE_CONTROL: "1",
  },
});
let failed = false;
let activeWindow;
const mainLogs = [];
app.process().stderr?.on("data", (chunk) => mainLogs.push(String(chunk)));
try {
  const win = await app.firstWindow({ timeout: 25_000 });
  activeWindow = win;
  await win.waitForLoadState("domcontentloaded");
  await win.getByText("先把想用的模型接进来。").waitFor({ timeout: 15_000 });
  const titlebar = await win.evaluate(() => {
    const el = document.querySelector(".titlebar");
    if (!el) return null;
    const style = getComputedStyle(el);
    return {
      webkitAppRegion: style.getPropertyValue("-webkit-app-region"),
      appRegion: style.getPropertyValue("app-region"),
      height: el.getBoundingClientRect().height,
    };
  });
  if (!titlebar || (titlebar.webkitAppRegion !== "drag" && titlebar.appRegion !== "drag")) {
    throw new Error(`titlebar is not draggable: ${JSON.stringify(titlebar)}`);
  }
  await win.screenshot({ path: path.join(root, ".superpowers/sdd/2026-12-22-model-hub/e2e-overview-empty.png") });

  await win.locator("nav button", { hasText: "平台" }).first().click();
  await win.getByRole("button", { name: /接入新平台/ }).click();
  await win.getByLabel("从模板开始").selectOption("custom");
  await win.getByLabel("显示名称").fill("E2E Mock");
  await win.getByLabel("Base URL").fill(`http://127.0.0.1:${upstreamPort}/v1`);
  await win.getByLabel("API Key").fill("sk-e2e-secret");
  await win.getByRole("button", { name: /验证并读取模型/ }).click();
  await win.getByRole("heading", { name: "连接成功" }).waitFor({ timeout: 10_000 });
  await win.locator("label.pick-row", { hasText: "Mock Model Two" }).click();
  await win.waitForTimeout(250);
  if (await win.getByRole("checkbox", { name: /Mock Model Two/ }).isChecked()) {
    throw new Error("unchecking Mock Model Two did not update state");
  }
  await win.screenshot({ path: path.join(root, ".superpowers/sdd/2026-12-22-model-hub/e2e-connect-success.png") });
  await win.getByRole("button", { name: /保存并加入模型库/ }).click();
  await win.getByRole("heading", { name: "已接入的平台" }).waitFor({ timeout: 10_000 });
  await win.getByRole("heading", { name: "E2E Mock", exact: true }).waitFor({ timeout: 10_000 });
  await win.screenshot({ path: path.join(root, ".superpowers/sdd/2026-12-22-model-hub/e2e-platforms.png") });

  await win.locator("nav button", { hasText: "模型" }).first().click();
  await win.getByRole("heading", { name: "给三个位置挑模型" }).waitFor({ timeout: 5000 });
  await win.getByRole("tab", { name: /Sonnet 档/ }).click();
  await win.getByRole("radio", { name: /Mock Model One/ }).click();
  await win.screenshot({ path: path.join(root, ".superpowers/sdd/2026-12-22-model-hub/e2e-models.png") });
  await win.getByRole("button", { name: /应用并重启 Claude/ }).click();
  try {
    await win.getByText(/已应用。打开 Claude Desktop 即可使用新模型/).waitFor({ timeout: 5000 });
  } catch (error) {
    console.log("BODY AFTER APPLY:\n", await win.locator("body").innerText());
    await win.screenshot({ path: path.join(root, ".superpowers/sdd/2026-12-22-model-hub/e2e-apply-failure.png") });
    throw error;
  }
  await win.screenshot({ path: path.join(root, ".superpowers/sdd/2026-12-22-model-hub/e2e-overview-ready.png") });
  await win.locator("nav button", { hasText: "概览" }).first().click();
  await win.getByText("在 Claude Desktop 里，直接选这些模型。").waitFor({ timeout: 10_000 });
  await win.getByText(/已同步到 Claude Desktop/).waitFor({ timeout: 10_000 });
  const currentNav = await win.locator('.nav-button[aria-current="page"]').allInnerTexts();
  if (currentNav.length !== 1 || !currentNav[0].includes("概览")) {
    throw new Error(`unexpected active nav after navigating to overview: ${JSON.stringify(currentNav)}`);
  }
  await win.waitForTimeout(250);
  await win.screenshot({ path: path.join(root, ".superpowers/sdd/2026-12-22-model-hub/e2e-overview-applied.png") });

  const stateText = await readFile(path.join(temp, "userData", "state.json"), "utf8");
  const state = JSON.parse(stateText);
  if (state.slots.sonnet.modelRef?.modelId !== "mock-model-1") throw new Error("slots were not persisted");
  if (state.providers[0]?.models.length !== 1) throw new Error("selected model count was not persisted");
  if (stateText.includes("sk-e2e-secret")) throw new Error("state.json leaked a key");
  const secretsText = await readFile(path.join(temp, "userData", "secrets.json"), "utf8");
  if (secretsText.includes("sk-e2e-secret")) throw new Error("secrets.json leaked plaintext");
  const meta = JSON.parse(await readFile(path.join(temp, "Claude-3p", "configLibrary", "_meta.json"), "utf8"));
  const applied = JSON.parse(await readFile(path.join(temp, "Claude-3p", "configLibrary", `${meta.appliedId}.json`), "utf8"));
  if (applied.inferenceGatewayBaseUrl !== `http://127.0.0.1:${gatewayPort}`) throw new Error("Claude gateway URL not written");
  if (applied.inferenceModels?.[0]?.name !== "claude-sonnet-5-5") throw new Error("Claude inferenceModels not written");
  if (applied.inferenceModels?.[0]?.labelOverride !== "Mock Model One") throw new Error("Claude label override not written");

  const health = await (await fetch(`http://127.0.0.1:${gatewayPort}/health`)).json();
  if (!health.ok || health.routeCount !== 1) throw new Error(`gateway health unexpected: ${JSON.stringify(health)}`);
  const gatewayResponse = await fetch(`http://127.0.0.1:${gatewayPort}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 32, messages: [{ role: "user", content: "ping" }] }),
  });
  const gatewayBody = await gatewayResponse.json();
  if (gatewayResponse.status !== 200 || gatewayBody.content?.[0]?.text !== "pong from mock") {
    throw new Error(`gateway response unexpected: ${gatewayResponse.status} ${JSON.stringify(gatewayBody)}`);
  }
  if (!upstreamCalls.some((call) => call.url === "/v1/chat/completions" && call.body?.model === "mock-model-1")) {
    throw new Error("fake upstream did not receive translated chat request");
  }
  const logText = await readFile(path.join(temp, "userData", "logs", "main.log"), "utf8");
  if (logText.includes("sk-e2e-secret")) throw new Error("main log leaked a key");

  console.log("E2E PASS: provider -> models -> apply -> gateway roundtrip; secret redaction OK");
} catch (error) {
  failed = true;
  console.error("E2E FAILED:", error);
  if (activeWindow) {
    try {
      console.log("BODY AT FAILURE:\n", (await activeWindow.locator("body").innerText()).slice(0, 3000));
      await activeWindow.screenshot({ path: path.join(root, ".superpowers/sdd/2026-12-22-model-hub/e2e-failure.png") });
    } catch {}
  }
  console.error(mainLogs.join("").slice(-4000));
  process.exitCode = 1;
} finally {
  await Promise.race([app.close().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 10000))]);
  await new Promise((resolve) => upstream.close(resolve));
  if (!process.env.MODEL_HUB_KEEP_E2E) await rm(temp, { recursive: true, force: true });
  else console.log("Kept E2E temp directory:", temp);
}
if (failed) process.exit(1);
