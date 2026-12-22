#!/usr/bin/env node
// Installs the per-user launchd daemon that keeps Model Hub's local gateway
// alive independently of the settings window.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  SERVICE_LABEL,
  defaultServicePaths,
  renderLaunchAgentPlist,
} from "./macos-service-lib.mjs";

const positional = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const appPath = path.resolve(positional[0] ?? "/Applications/模型坞.app");
const executablePath = path.join(appPath, "Contents", "MacOS", "模型坞");
if (!fs.existsSync(executablePath)) {
  console.error(`找不到模型坞可执行文件：${executablePath}`);
  process.exit(1);
}
if (process.platform !== "darwin") {
  console.error("后台 launchd 服务仅支持 macOS。");
  process.exit(1);
}

const uid = process.getuid();
const domain = `gui/${uid}`;
const target = `${domain}/${SERVICE_LABEL}`;
const { launchAgentsDir, plistPath, logPath } = defaultServicePaths(os.homedir());

async function gatewayResponds() {
  try {
    const response = await fetch("http://127.0.0.1:8787/health", {
      signal: AbortSignal.timeout(700),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function waitForGateway(shouldRespond) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    if ((await gatewayResponds()) === shouldRespond) return true;
    await sleep(250);
  }
  return false;
}

try {
  execFileSync("launchctl", ["bootout", target], { stdio: "ignore" });
} catch {
  // No previous service loaded.
}
if (!(await waitForGateway(false))) {
  console.error(
    "8787 上已有网关在运行。请先退出正在使用的模型坞（或手动停止占用 8787 的进程），再运行安装脚本。",
  );
  process.exit(1);
}

fs.mkdirSync(launchAgentsDir, { recursive: true, mode: 0o755 });
fs.mkdirSync(path.dirname(logPath), { recursive: true, mode: 0o755 });
const plist = renderLaunchAgentPlist({ executablePath, logPath });
const temporary = `${plistPath}.tmp-${process.pid}`;
fs.writeFileSync(temporary, plist, { mode: 0o644 });
fs.renameSync(temporary, plistPath);

try {
  execFileSync("launchctl", ["bootstrap", domain, plistPath], { stdio: "pipe" });
} catch (error) {
  const detail =
    error && typeof error === "object" && "stderr" in error
      ? String(error.stderr).trim()
      : String(error);
  console.error(`启动后台服务失败：${detail}`);
  console.error(`plist 已写入 ${plistPath}，日志会写到 ${logPath}。`);
  process.exit(1);
}

if (!(await waitForGateway(true))) {
  console.error("后台服务已提交，但 8787 网关未在 12 秒内就绪。请检查：", logPath);
  process.exit(1);
}

console.log("模型坞后台网关已安装并在运行：");
console.log(`  label:   ${SERVICE_LABEL}`);
console.log(`  plist:   ${plistPath}`);
console.log(`  log:     ${logPath}`);
console.log(`  gateway: http://127.0.0.1:8787/health`);
console.log("关闭窗口或按 Cmd+Q 不会停止后台网关；从应用程序打开模型坞即可显示窗口。");
