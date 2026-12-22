#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { COMMANDCODE_MODEL_SNAPSHOT } from "../src/commandcode-model-catalog.mjs";
import { parseDeepSeekModels } from "../src/commandcode-gateway.mjs";
import { defaultClaude3pDir, defaultDeepSeekAuthFile } from "../src/platform-paths.mjs";

const gatewayHost = process.env.COMMANDCODE_GATEWAY_HOST || "127.0.0.1";
const gatewayPort = process.env.COMMANDCODE_GATEWAY_PORT || "8787";
const routeModel = process.env.CLAUDE_ROUTE_MODEL || "claude-sonnet-4-5";
const upstreamModel = process.env.COMMANDCODE_MODEL || "claude-sonnet-5-5";

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error && error.code !== "ENOENT") throw error;
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, {
    mode: 0o600,
  });
}

function hasDeepSeekKey() {
  if (typeof process.env.DEEPSEEK_API_KEY === "string" && process.env.DEEPSEEK_API_KEY.trim()) {
    return true;
  }
  try {
    const auth = JSON.parse(fs.readFileSync(defaultDeepSeekAuthFile(), "utf8"));
    return Boolean(String(auth.key || auth.apiKey || "").trim());
  } catch {
    return false;
  }
}

const claude3pDir = defaultClaude3pDir();
const configLibrary = path.join(claude3pDir, "configLibrary");
const desktopConfigPath = path.join(claude3pDir, "claude_desktop_config.json");
const metaPath = path.join(configLibrary, "_meta.json");
const id = crypto.randomUUID();
const gatewayBaseUrl = `http://${gatewayHost}:${gatewayPort}`;

fs.mkdirSync(configLibrary, { recursive: true, mode: 0o700 });

const desktopConfig = readJson(desktopConfigPath, {});
desktopConfig.deploymentMode = "3p";
desktopConfig.awaitingSignIn = false;
writeJson(desktopConfigPath, desktopConfig);

// Keep the Claude-looking route first (Claude Desktop's 3P mode expects a
// Claude route label), then expose the full Command Code catalog plus the
// direct DeepSeek models (only when a DeepSeek key is configured) in the
// model picker.
const deepseekModels = hasDeepSeekKey()
  ? parseDeepSeekModels(process.env.DEEPSEEK_MODELS).map((model) => model.id)
  : [];
const inferenceModels = [
  routeModel,
  ...COMMANDCODE_MODEL_SNAPSHOT.map((model) => model.id),
  ...deepseekModels,
].filter((model, index, all) => all.indexOf(model) === index);

const config = {
  inferenceProvider: "gateway",
  inferenceGatewayBaseUrl: gatewayBaseUrl,
  inferenceGatewayAuthScheme: "bearer",
  inferenceGatewayApiKey: "local-commandcode-gateway",
  inferenceCredentialKind: "static",
  inferenceModels,
};

const configPath = path.join(configLibrary, `${id}.json`);
writeJson(configPath, config);
writeJson(metaPath, { appliedId: id });

console.log(`Wrote ${desktopConfigPath}`);
console.log(`Wrote ${configPath}`);
console.log(`Wrote ${metaPath}`);
console.log(`Claude route model: ${routeModel}`);
console.log(`Command Code upstream model: ${upstreamModel}`);
console.log(`Model picker entries: ${inferenceModels.length}`);
console.log(`Gateway base URL: ${gatewayBaseUrl}`);
console.log("");
console.log("Start the gateway before launching Claude Desktop:");
console.log("  npm run commandcode");
