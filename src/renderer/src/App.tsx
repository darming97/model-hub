import { useEffect, useState } from "react";
import {
  IconAdjustments,
  IconAlertTriangle,
  IconArrowRight,
  IconChevronRight,
  IconCircleCheck,
  IconHome,
  IconInfoCircle,
  IconKey,
} from "@tabler/icons-react";
import { connectBridge, dismissToast, navigate, useAppStore, type PageId } from "./store/app-store.js";
import { OverviewPage } from "./pages/OverviewPage.js";
import { ModelsPage } from "./pages/ModelsPage.js";
import { PlatformsPage } from "./pages/PlatformsPage.js";
import { ConnectPlatformPage } from "./pages/ConnectPlatformPage.js";
import { formatNumber } from "./lib/slots.js";

const NAV_ITEMS: Array<{ id: PageId; label: string; icon: typeof IconHome }> = [
  { id: "overview", label: "概览", icon: IconHome },
  { id: "models", label: "模型", icon: IconAdjustments },
  { id: "platforms", label: "平台", icon: IconKey },
];

function Sidebar() {
  const page = useAppStore((state) => state.page);
  const snapshot = useAppStore((state) => state.snapshot);
  const activeNav = page === "connect" ? "platforms" : page;
  return (
    <aside className="sidebar">
      <button className="brand brand-button" type="button" onClick={() => navigate("overview")} aria-label="模型坞概览">
        <span className="brand-mark" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="brand-text">
          <strong>模型坞</strong>
          <span>Claude Desktop</span>
        </span>
      </button>

      <nav className="nav" aria-label="主导航">
        <span className="nav-label">工作区</span>
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              className="nav-item nav-button"
              aria-current={activeNav === item.id ? "page" : undefined}
              onClick={() => navigate(item.id)}
            >
              <Icon className="icon" aria-hidden="true" stroke={1.7} />
              <span>{item.label}</span>
              {item.id === "models" && snapshot ? <span className="nav-count">{snapshot.state.providers.reduce((sum, provider) => sum + provider.models.length, 0)}</span> : null}
              {item.id === "platforms" && snapshot ? <span className="nav-count">{snapshot.state.providers.length}</span> : null}
            </button>
          );
        })}
      </nav>

      <div className="sidebar-spacer" />
      <div className="side-note">
        <div className="side-note-label">
          <IconInfoCircle className="icon" aria-hidden="true" stroke={1.7} />
          <span>只在这台 Mac 上运行</span>
        </div>
        <p>密钥只保存在本机，不会写进 Claude Desktop 的配置。</p>
      </div>
    </aside>
  );
}

function StatusBar() {
  const snapshot = useAppStore((state) => state.snapshot);
  const gateway = snapshot?.runtime.gateway.state ?? "stopped";
  const running = gateway === "running";
  const label = running
    ? `网关运行中 · ${snapshot?.state.settings.host}:${snapshot?.state.settings.port}`
    : gateway === "starting"
      ? "网关启动中…"
      : gateway === "failed"
        ? "网关启动失败"
        : "网关未运行";
  return (
    <footer className="statusbar">
      <span className="status-group">
        <span className={`status-dot ${running ? "" : gateway === "starting" ? "warn" : "bad"}`} />
        {label}
      </span>
      <span className="status-right">模型坞 0.2.0</span>
    </footer>
  );
}

function Toast() {
  const toast = useAppStore((state) => state.toast);
  if (!toast) return null;
  const Icon = toast.kind === "success" ? IconCircleCheck : IconAlertTriangle;
  return (
    <div className={`toast show toast-${toast.kind}`} role="status" aria-live="polite">
      <Icon className="icon" aria-hidden="true" stroke={1.8} />
      <span>{toast.message}</span>
      <button type="button" className="toast-close" onClick={dismissToast} aria-label="关闭提示">
        ×
      </button>
    </div>
  );
}

export function App() {
  const page = useAppStore((state) => state.page);
  const snapshot = useAppStore((state) => state.snapshot);
  const [bridgeError, setBridgeError] = useState(false);

  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let cancelled = false;
    connectBridge()
      .then((dispose) => {
        if (cancelled) dispose();
        else cleanup = dispose;
      })
      .catch(() => setBridgeError(true));
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, []);

  if (!snapshot) {
    return (
      <div className="window">
        <div className="loading-screen">
          <div className="brand-mark" aria-hidden="true"><i /><i /><i /></div>
          <p>{bridgeError ? "无法连接模型坞主进程。" : "正在打开模型坞…"}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="window">
      <div className="titlebar" aria-hidden="true">
        <div />
        <div className="window-title">模型坞</div>
        <div />
      </div>
      <div className="workspace">
        <Sidebar />
        <main className="main">
          {page === "overview" ? <OverviewPage /> : null}
          {page === "models" ? <ModelsPage /> : null}
          {page === "platforms" ? <PlatformsPage /> : null}
          {page === "connect" ? <ConnectPlatformPage /> : null}
        </main>
      </div>
      <StatusBar />
      <Toast />
    </div>
  );
}
