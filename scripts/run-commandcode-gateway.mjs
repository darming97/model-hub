#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { defaultCommandCodeAuthFile } from "../src/platform-paths.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, "..");
const authFile = defaultCommandCodeAuthFile();

function setDefaultEnv(name, value) {
  if (!process.env[name]) process.env[name] = value;
}

function hasStoredKey() {
  try {
    const auth = JSON.parse(fs.readFileSync(authFile, "utf8"));
    return [auth.key, auth.apiKey].some(
      (value) => typeof value === "string" && value.trim() !== "",
    );
  } catch {
    return false;
  }
}

if (!process.env.COMMANDCODE_API_KEY && !hasStoredKey()) {
  console.error(
    "No Command Code API key found. The gateway will answer 401 until you set " +
      "COMMANDCODE_API_KEY or save a key in the desktop app:",
  );
  console.error(`  ${authFile}`);
}

setDefaultEnv("COMMANDCODE_MODEL", "claude-sonnet-5-5");
setDefaultEnv("CLAUDE_ROUTE_MODEL", "claude-sonnet-4-5");
setDefaultEnv("COMMANDCODE_GATEWAY_HOST", "127.0.0.1");
setDefaultEnv("COMMANDCODE_GATEWAY_PORT", "8787");

const gatewayModule = await import(
  pathToFileURL(path.join(rootDir, "src", "commandcode-gateway.mjs")).href
);

gatewayModule.startCommandCodeGateway();
