// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PlatformsPage } from "../../src/renderer/src/pages/PlatformsPage.js";
import { useAppStore } from "../../src/renderer/src/store/app-store.js";
import type { AppSnapshot } from "../../src/shared/contracts.js";

const snapshot: AppSnapshot = {
  state: {
    schemaVersion: 1,
    providers: [
      {
        id: "p1",
        name: "DeepSeek",
        protocol: "anthropic",
        baseUrl: "https://api.deepseek.com/anthropic",
        auth: { kind: "apiKey", style: "bearer" },
        models: [{ id: "deepseek-flash", displayName: "DeepSeek Flash", origin: "discovered" }],
        lastValidation: { ok: false, checkedAt: "now", code: "model_list_unsupported", message: "no list" },
        createdAt: "now",
        updatedAt: "now",
      },
    ],
    slots: {
      opus: { routeName: "claude-opus-5", modelRef: null },
      sonnet: { routeName: "claude-sonnet-5-5", modelRef: null },
      haiku: { routeName: "claude-haiku-5-5", modelRef: null },
    },
    settings: { host: "127.0.0.1", port: 8787, launchAtLogin: false },
  },
  runtime: {
    gateway: { state: "running", revision: 1, routeCount: 0 },
    claude: { running: false, mode: "unknown", drifted: false },
  },
};

beforeEach(() => {
  useAppStore.setState({ snapshot, page: "platforms", connectProviderId: null, connectTemplateId: null, toast: null });
});
afterEach(() => {
  cleanup();
});

describe("PlatformsPage", () => {
  it("treats model_list_unsupported as connected (no model list) rather than a failed validation", () => {
    render(<PlatformsPage />);
    expect(screen.getByRole("heading", { name: "DeepSeek", level: 3 })).toBeInTheDocument();
    expect(screen.getByText("已连接")).toBeInTheDocument();
    expect(screen.queryByText("上次验证失败")).not.toBeInTheDocument();
  });
});
