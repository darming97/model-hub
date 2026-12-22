// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectPlatformPage } from "../../src/renderer/src/pages/ConnectPlatformPage.js";
import { useAppStore } from "../../src/renderer/src/store/app-store.js";
import type { AppSnapshot } from "../../src/shared/contracts.js";

const snapshot: AppSnapshot = {
  state: {
    schemaVersion: 1,
    providers: [],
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
  useAppStore.setState({
    snapshot,
    page: "connect",
    connectProviderId: null,
    connectTemplateId: "openrouter",
    toast: null,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ConnectPlatformPage", () => {
  it("tests a key, shows discovered models, lets the user uncheck one, and saves selected models", async () => {
    const bridge = {
      getSnapshot: vi.fn(async () => snapshot),
      testProvider: vi.fn(async () => ({
        ok: true as const,
        models: [
          { id: "m1", displayName: "Model One" },
          { id: "m2", displayName: "Model Two" },
        ],
        warnings: [],
        authUnsaved: true,
      })),
      saveProvider: vi.fn(async () => ({ ok: true as const, value: { providerId: "p1" } })),
      onSnapshot: vi.fn(() => () => {}),
      onToast: vi.fn(() => () => {}),
    };
    Object.assign(window, { modelDock: bridge });
    render(<ConnectPlatformPage />);

    expect((screen.getByLabelText("显示名称") as HTMLInputElement).value).toBe("OpenRouter");
    expect((screen.getByLabelText("Base URL") as HTMLInputElement).value).toBe("https://openrouter.ai/api/v1");
    fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-new-secret" } });
    fireEvent.click(screen.getByRole("button", { name: /验证并读取模型/ }));

    await waitFor(() => expect(bridge.testProvider).toHaveBeenCalledTimes(1));
    expect(bridge.testProvider.mock.calls[0]![0]).toMatchObject({
      name: "OpenRouter",
      protocol: "openai",
      baseUrl: "https://openrouter.ai/api/v1",
      credential: { action: "set", apiKey: "sk-new-secret" },
    });
    expect(await screen.findByRole("checkbox", { name: /Model One/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Model Two/ })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: /Model Two/ }));
    fireEvent.click(screen.getByRole("button", { name: /保存并加入模型库/ }));

    await waitFor(() => expect(bridge.saveProvider).toHaveBeenCalledTimes(1));
    const [draft, models] = bridge.saveProvider.mock.calls[0] as any[];
    expect(draft.credential).toEqual({ action: "set", apiKey: "sk-new-secret" });
    expect(models).toEqual([{ id: "m1", displayName: "Model One", origin: "discovered" }]);
    expect(JSON.stringify(models)).not.toContain("sk-new-secret");
  });

  it("applies the OpenCode Go template with session header and user agent", async () => {
    useAppStore.setState({ connectTemplateId: "opencode-go" });
    const bridge = {
      getSnapshot: vi.fn(async () => snapshot),
      testProvider: vi.fn(async () => ({ ok: false as const, code: "rate_limited" as const, message: "stop" })),
      onSnapshot: vi.fn(() => () => {}),
      onToast: vi.fn(() => () => {}),
    };
    Object.assign(window, { modelDock: bridge });
    render(<ConnectPlatformPage />);
    expect((screen.getByLabelText("显示名称") as HTMLInputElement).value).toBe("OpenCode Go");
    expect((screen.getByLabelText("Base URL") as HTMLInputElement).value).toBe(
      "https://opencode.ai/inference/go/openai/v1",
    );
    fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "oc-test-key" } });
    fireEvent.click(screen.getByRole("button", { name: /验证并读取模型/ }));
    await waitFor(() => expect(bridge.testProvider).toHaveBeenCalledTimes(1));
    expect(bridge.testProvider.mock.calls[0]![0]).toMatchObject({
      name: "OpenCode Go",
      protocol: "openai",
      baseUrl: "https://opencode.ai/inference/go/openai/v1",
      sessionHeader: "x-opencode-session",
      userAgent: "ModelHub/0.2.0",
    });
  });

  it("keeps a stored key on edit when the key field is left empty", async () => {
    const storedProvider = {
      id: "p1",
      name: "DeepSeek",
      protocol: "anthropic" as const,
      baseUrl: "https://api.deepseek.com/anthropic",
      auth: { kind: "apiKey" as const, style: "bearer" as const },
      models: [
        { id: "m1", displayName: "Model One", origin: "discovered" as const },
        { id: "manual-1", displayName: "Manual Model", origin: "manual" as const },
      ],
      createdAt: "now",
      updatedAt: "now",
    };
    useAppStore.setState({
      snapshot: { ...snapshot, state: { ...snapshot.state, providers: [storedProvider] } },
      connectProviderId: "p1",
      connectTemplateId: null,
    });
    const bridge = {
      getSnapshot: vi.fn(async () => snapshot),
      testProvider: vi.fn(async () => ({ ok: true as const, models: [{ id: "m1", displayName: "Model One" }], warnings: [] })),
      saveProvider: vi.fn(async () => ({ ok: true as const, value: { providerId: "p1" } })),
      onSnapshot: vi.fn(() => () => {}),
      onToast: vi.fn(() => () => {}),
    };
    Object.assign(window, { modelDock: bridge });
    render(<ConnectPlatformPage />);
    expect((screen.getByLabelText("显示名称") as HTMLInputElement).value).toBe("DeepSeek");
    fireEvent.click(screen.getByRole("button", { name: /验证并读取模型/ }));
    await waitFor(() => expect(bridge.testProvider).toHaveBeenCalledTimes(1));
    expect(bridge.testProvider.mock.calls[0]![0]).toMatchObject({ providerId: "p1" });
    expect((bridge.testProvider.mock.calls[0]![0] as any).credential).toBeUndefined();
    expect(await screen.findByRole("checkbox", { name: /Model One/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Manual Model/ })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /保存并加入模型库/ }));
    await waitFor(() => expect(bridge.saveProvider).toHaveBeenCalledTimes(1));
    expect((bridge.saveProvider.mock.calls[0] as any[])[0].credential).toBeUndefined();
    expect((bridge.saveProvider.mock.calls[0] as any[])[1]).toEqual([
      { id: "m1", displayName: "Model One", origin: "discovered" },
      { id: "manual-1", displayName: "Manual Model", origin: "manual" },
    ]);
  });
});
