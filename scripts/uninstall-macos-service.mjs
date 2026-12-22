#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { SERVICE_LABEL, defaultServicePaths } from "./macos-service-lib.mjs";

if (process.platform !== "darwin") {
  console.error("后台 launchd 服务仅支持 macOS。");
  process.exit(1);
}
const { plistPath } = defaultServicePaths(os.homedir());
try {
  execFileSync("launchctl", ["bootout", `gui/${process.getuid()}/${SERVICE_LABEL}`], {
    stdio: "ignore",
  });
} catch {
  // Already stopped.
}
if (fs.existsSync(plistPath)) fs.rmSync(plistPath, { force: true });
console.log(`已停止并移除模型坞后台服务：${SERVICE_LABEL}`);
console.log(`已删除 ${plistPath}`);
