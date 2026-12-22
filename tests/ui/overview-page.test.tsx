// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OverviewPage } from "../../src/renderer/src/pages/OverviewPage.js";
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
        models: [{ id: "m1", displayName: "Model One", origin: "discovered" }],
        createdAt: "now",
        updatedAt: "now",
      },
    ],
    slots: {
      opus: { routeName: "claude-opus-5", modelRef: { providerId: "p1", modelId: "m1" } },
      sonnet: { routeName: "claude-sonnet-5-5", modelRef: null },
      haiku: { routeName: "claude-haiku-5-5", modelRef: null },
    },
    settings: { host: "127.0.0.1", port: 8787, launchAtLogin: false },
  },
  runtime: {
    gateway: { state: "running", revision: 1, routeCount: 1 },
    claude: { running: true, mode: "gateway", drifted: false },
  },
};

beforeEach(() => {
  useAppStore.setState({ snapshot, page: "overview", connectProviderId: null, connectTemplateId: null, toast: null });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("OverviewPage", () => {
  it("offers a confirmed restore-official action and reports restart-pending honestly", async () => {
    const bridge = {
      getSnapshot: vi.fn(async () => snapshot),
      restoreOfficial: vi.fn(async () => ({ ok: true as const, value: { status: "restored_restart_pending" as const } })),
      onSnapshot: vi.fn(() => () => {}),
      onToast: vi.fn(() => () => {}),
    };
    Object.assign(window, { modelDock: bridge });
    render(<OverviewPage />);
    expect(screen.getByText("已同步到 Claude Desktop")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "恢复官方模式" }));
    expect(screen.getByRole("dialog", { name: "恢复 Claude 官方模式？" })).toBeInTheDocument();
    expect(bridge.restoreOfficial).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认恢复官方模式" }));
    await waitFor(() => expect(bridge.restoreOfficial).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(useAppStore.getState().toast?.message).toMatch(/请手动退出并重新打开 Claude Desktop/),
    );
  });

  it("does not claim ready when gateway error exists or route count is short", () => {
    useAppStore.setState({
      snapshot: {
        ...snapshot,
        runtime: {
          ...snapshot.runtime,
          gateway: { state: "running", revision: 1, routeCount: 0, error: { code: "gateway_config_failed", message: "gateway configure failed" } },
        },
      },
    });
    render(<OverviewPage />);
    expect(screen.queryByText("已同步到 Claude Desktop")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /刷新状态/ })).toBeInTheDocument();
  });
});
