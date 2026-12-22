import os from "node:os";
import path from "node:path";

export const SERVICE_LABEL = "dev.claudedesktop.modelhub.service";

export function defaultServicePaths(home = os.homedir()) {
  return {
    launchAgentsDir: path.join(home, "Library", "LaunchAgents"),
    plistPath: path.join(home, "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`),
    logPath: path.join(home, "Library", "Logs", "model-hub-service.log"),
  };
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function renderLaunchAgentPlist({ executablePath, logPath }) {
  const e = (value) => escapeXml(value);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${SERVICE_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${e(executablePath)}</string>
    <string>--service</string>
    <string>--background</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Background</string>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>${e(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${e(logPath)}</string>
</dict>
</plist>
`;
}
