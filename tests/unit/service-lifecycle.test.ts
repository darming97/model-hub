import { describe, expect, it } from "vitest";
import { MACOS_SERVICE_LABEL } from "../../src/main/services/service-lifecycle.js";
import {
  SERVICE_LABEL,
  renderLaunchAgentPlist,
} from "../../scripts/macos-service-lib.mjs";

describe("macOS background service lifecycle", () => {
  it("uses a dedicated launchd label separate from the retired legacy gateway", () => {
    expect(MACOS_SERVICE_LABEL).toBe("dev.claudedesktop.modelhub.service");
    expect(MACOS_SERVICE_LABEL).not.toBe("dev.claudedesktop.commandcode-gateway");
  });

  it("renders a keepalive launch agent that starts the installed app headlessly", () => {
    expect(SERVICE_LABEL).toBe(MACOS_SERVICE_LABEL);
    const plist = renderLaunchAgentPlist({
      executablePath: "/Applications/模型坞.app/Contents/MacOS/模型坞",
      logPath: "/Users/tester/Library/Logs/model-hub-service.log",
    });
    expect(plist).toContain("<string>dev.claudedesktop.modelhub.service</string>");
    expect(plist).toContain("<string>--service</string>");
    expect(plist).toContain("<string>--background</string>");
    expect(plist).toContain("<key>RunAtLoad</key>\n  <true/>");
    expect(plist).toContain("<key>KeepAlive</key>\n  <true/>");
    expect(plist).toContain("/Applications/模型坞.app/Contents/MacOS/模型坞");
  });
});
