// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModelsPage } from "../../src/renderer/src/pages/ModelsPage.js";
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
        models: [
          { id: "m1", displayName: "Model One", origin: "discovered" },
          { id: "m2", displayName: "Model Two", origin: "discovered" },
        ],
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
  useAppStore.setState({
    snapshot,
    page: "models",
    connectProviderId: null,
    connectTemplateId: null,
    toast: null,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ModelsPage", () => {
  it("edits only a local draft and calls applySlots with all three slots only after clicking apply", async () => {
    const nextSlots = {
      ...snapshot.state.slots,
      sonnet: { routeName: "claude-sonnet-5-5", modelRef: { providerId: "p1", modelId: "m2" } },
    };
    const updatedSnapshot = { ...snapshot, state: { ...snapshot.state, slots: nextSlots } };
    const bridge = {
      getSnapshot: vi.fn(async () => updatedSnapshot),
      applySlots: vi.fn(async () => ({ ok: true as const, value: { status: "applied" as const, slots: nextSlots } })),
      onSnapshot: vi.fn(() => () => {}),
      onToast: vi.fn(() => () => {}),
    };
    Object.assign(window, { modelDock: bridge });
    render(<ModelsPage />);

    expect(screen.getByRole("button", { name: "已是当前配置" })).toBeDisabled();
    fireEvent.click(screen.getByRole("tab", { name: /Sonnet 档/ }));
    fireEvent.click(screen.getByRole("radio", { name: /Model Two/ }));

    expect(bridge.applySlots).not.toHaveBeenCalled();
    expect(screen.getByText("Sonnet 档：没有模型 → Model Two")).toBeInTheDocument();
    const apply = screen.getByRole("button", { name: /应用并重启 Claude/ });
    expect(apply).toBeEnabled();
    fireEvent.click(apply);

    await waitFor(() => expect(bridge.applySlots).toHaveBeenCalledTimes(1));
    expect(bridge.applySlots).toHaveBeenCalledWith(nextSlots);
    expect(bridge.getSnapshot).toHaveBeenCalled();
  });

  it("shows the empty library guidance when there are no models", () => {
    const emptySnapshot: AppSnapshot = {
      ...snapshot,
      state: { ...snapshot.state, providers: [] },
    };
    useAppStore.setState({ snapshot: emptySnapshot });
    render(<ModelsPage />);
    expect(screen.getByText(/还没有可用的模型/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /管理平台/ })).toBeInTheDocument();
  });
});
