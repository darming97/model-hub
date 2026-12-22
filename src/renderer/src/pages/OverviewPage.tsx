import { useState } from "react";
import {
  IconAlertTriangle,
  IconArrowRight,
  IconChevronRight,
  IconCircleCheck,
  IconInfoCircle,
} from "@tabler/icons-react";
import {
  navigate,
  refreshSnapshot,
  showToast,
  useAppStore,
} from "../store/app-store.js";
import {
  SLOT_LABELS,
  formatNumber,
  modelIdFor,
  providerGlyphClass,
  providerInitial,
  slotRows,
} from "../lib/slots.js";
import type { ApplyReport } from "../../../shared/contracts.js";

export function OverviewPage() {
  const snapshot = useAppStore((state) => state.snapshot);
  const [busy, setBusy] = useState(false);
  const [confirmRestore, setConfirmRestore] = useState(false);
  if (!snapshot) return null;
  const { state, runtime } = snapshot;
  const rows = slotRows(state);
  const gatewayRunning = runtime.gateway.state === "running";
  const gatewayRoutesReady = runtime.gateway.routeCount === rows.length && !runtime.gateway.error;
  const gatewayUsable = gatewayRunning && gatewayRoutesReady;
  const ready = rows.length > 0 && gatewayUsable && runtime.claude.mode === "gateway" && !runtime.claude.drifted;

  let statusText = "尚未应用到 Claude Desktop";
  if (ready) statusText = "已同步到 Claude Desktop";
  else if (runtime.storageError) statusText = "本地状态文件需要修复";
  else if (runtime.gateway.error) statusText = "本地网关配置失败";
  else if (runtime.claude.mode === "official") statusText = "Claude Desktop 正在官方模式";
  else if (runtime.claude.drifted) statusText = "有修改尚未应用到 Claude Desktop";
  else if (!gatewayRunning) statusText = runtime.gateway.state === "failed" ? "本地网关启动失败" : "本地网关未运行";

  async function run(label: string, action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      showToast({ kind: "error", message: `${label}失败：${error instanceof Error ? error.message : "未知错误"}` });
    } finally {
      setBusy(false);
    }
  }

  async function openClaude() {
    await run("打开 Claude Desktop", async () => {
      const result = await window.modelDock.openClaude();
      if (!result.ok) showToast({ kind: "error", message: result.error.message });
      await refreshSnapshot();
    });
  }

  async function applySavedSlots() {
    await run("应用配置", async () => {
      const result = await window.modelDock.applySlots(state.slots);
      if (!result.ok) {
        showToast({ kind: "error", message: result.error.message });
        return;
      }
      const report: ApplyReport = result.value;
      if (report.status === "applied") showToast({ kind: "success", message: "配置已应用，Claude Desktop 已重新打开。" });
      else if (report.status === "applied_claude_not_running") showToast({ kind: "info", message: "配置已应用，打开 Claude Desktop 即可使用。" });
      else if (report.status === "applied_restart_pending") showToast({ kind: "info", message: "配置已保存，请手动退出并重新打开 Claude Desktop。" });
      await refreshSnapshot();
    });
  }

  const primaryAction = runtime.storageError
    ? { label: "恢复官方模式", run: () => setConfirmRestore(true) }
    : !rows.length
      ? { label: state.providers.length ? "去挑模型" : "接入第一个平台", run: () => navigate(state.providers.length ? "models" : "platforms") }
      : ready
        ? { label: "打开 Claude Desktop", run: openClaude }
        : gatewayUsable
          ? { label: runtime.claude.mode === "official" ? "使用模型坞配置" : "应用并重启 Claude", run: applySavedSlots }
          : { label: "刷新状态", run: async () => { await refreshSnapshot(); } };

  async function restoreOfficial() {
    setConfirmRestore(false);
    await run("恢复官方模式", async () => {
      const result = await window.modelDock.restoreOfficial();
      if (!result.ok) {
        showToast({ kind: "error", message: result.error.message });
        return;
      }
      if (result.value.status === "restored") {
        showToast({ kind: "success", message: "已恢复官方模式，Claude Desktop 已重新打开。" });
      } else if (result.value.status === "restored_claude_not_running") {
        showToast({ kind: "info", message: "已恢复官方模式，打开 Claude Desktop 即可使用官方模式。" });
      } else {
        showToast({ kind: "info", message: "已恢复官方模式，请手动退出并重新打开 Claude Desktop。" });
      }
      await refreshSnapshot();
    });
  }

  const usage = runtime.usage;
  return (
    <>
      <header className="page-head">
        <div className="page-heading">
          <p className="kicker">概览</p>
          <h1>{rows.length ? "在 Claude Desktop 里，直接选这些模型。" : "先把想用的模型接进来。"}</h1>
          <p className="lede">
            {ready
              ? "网关已连接，配置已同步。打开 Claude Desktop，像平时一样选择模型开始对话。"
              : runtime.claude.mode === "official"
                ? "Claude Desktop 当前在官方模式。已保存的位置不会丢失，随时可以切回模型坞配置。"
                : rows.length
                  ? "位置已经选好。应用后，Claude Desktop 会自动重新打开并读取新配置。"
                  : "在「平台」填入 API Key 和接口地址，模型坞会自动读取模型；再把模型分配到 Claude 的位置。"}
          </p>
        </div>
        <div className="head-actions">
          <span className="ready">
            {ready ? <IconCircleCheck className="icon" aria-hidden="true" /> : <IconInfoCircle className="icon" aria-hidden="true" />}
            {statusText}
          </span>
          <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void primaryAction.run()}>
            {busy ? "处理中…" : primaryAction.label}
            <IconArrowRight className="icon" aria-hidden="true" />
          </button>
        </div>
      </header>

      {runtime.storageError ? (
        <p className="form-error" role="alert" style={{ marginBottom: 16 }}>
          <IconAlertTriangle className="icon" aria-hidden="true" />
          <span>
            本地状态文件无法读取：{runtime.storageError.message}
            原文件已备份，当前不会覆盖它。请修复或移走应用数据目录里的 state.json 后重启模型坞；若 Claude Desktop 还指向本地网关，可先恢复官方模式。
          </span>
        </p>
      ) : null}
      {runtime.gateway.error || runtime.gateway.state === "failed" ? (
        <p className="form-error" role="alert" style={{ marginBottom: 16 }}>
          <IconAlertTriangle className="icon" aria-hidden="true" />
          <span>{runtime.gateway.error?.message || "本地网关没有正常运行。"}</span>
        </p>
      ) : null}

      <section aria-labelledby="overview-models-title">
        <div className="section-head">
          <div>
            <h2 id="overview-models-title">Claude Desktop 里可选的模型</h2>
            <p className="section-sub">{rows.length ? `${SLOT_LABELS.opus} · ${SLOT_LABELS.sonnet} · ${SLOT_LABELS.haiku} 三个位置中已使用 ${rows.length} 个。` : "还没有为任何位置选择模型。"}</p>
          </div>
          <button className="link link-button" type="button" onClick={() => navigate("models")}>
            调整位置
            <IconChevronRight className="icon" aria-hidden="true" />
          </button>
        </div>

        {rows.length ? (
          <div className="model-panel">
            {rows.map(({ slotId, provider, model, label }) => (
              <article className="model-row" key={slotId}>
                <span className={`model-glyph ${providerGlyphClass(provider)}`} aria-hidden="true">
                  {providerInitial(provider)}
                </span>
                <div className="model-info">
                  <div className="model-title-line">
                    <h3>{label}</h3>
                    <span className="slot-pill">{SLOT_LABELS[slotId]}</span>
                  </div>
                  <p className="model-meta">
                    <span>{provider.name}</span>
                    <span className="sep">·</span>
                    <span>{provider.protocol === "anthropic" ? "Anthropic 协议" : "OpenAI 协议"}</span>
                  </p>
                </div>
                <code className="model-id">{model.id}</code>
              </article>
            ))}
          </div>
        ) : (
          <div className="empty-card">
            <strong>{state.providers.length ? "模型库已经准备好了，还没分配到位置。" : "还没有可用的模型。"}</strong>
            <span>
              {state.providers.length
                ? "在「模型」页为 Opus / Sonnet / Haiku 任意位置挑选一个模型，然后应用。"
                : "先接入一个模型平台。填入 API Key 与 Base URL，模型坞会自动读取模型。"}
            </span>
            <button className="btn btn-secondary" type="button" onClick={() => navigate(state.providers.length ? "models" : "platforms")}>
              {state.providers.length ? "去分配位置" : "去接入平台"}
            </button>
          </div>
        )}
        <p className="footnote">
          <IconInfoCircle className="icon" aria-hidden="true" />
          <span>三个位置对应 Claude Desktop 模型选择器里的三个入口。只有点击「应用并重启 Claude」才会写入 Claude 配置。</span>
        </p>
        {runtime.claude.mode !== "official" ? (
          <div className="mt-12">
            <button className="link-button danger-link" type="button" onClick={() => setConfirmRestore(true)} disabled={busy}>
              恢复官方模式
            </button>
          </div>
        ) : null}
      </section>

      {usage ? (
        <section className="usage-band" aria-label="本次启动以来的用量">
          <div>
            <p className="usage-eyebrow">本次启动以来</p>
            <p className="usage-figures">
              <span className="figure"><strong>{formatNumber(usage.requests)}</strong><span>次请求</span></span>
              <span className="figure"><strong>{formatNumber(usage.total.total_tokens)}</strong><span>tokens</span></span>
            </p>
          </div>
          <p className="usage-side">
            输入 {formatNumber(usage.total.input_tokens)}<span className="sep">·</span>输出 {formatNumber(usage.total.output_tokens)}
          </p>
        </section>
      ) : null}

      {confirmRestore ? (
        <div className="modal-backdrop" role="presentation">
          <div className="modal-card" role="dialog" aria-modal="true" aria-labelledby="restore-official-title">
            <h2 id="restore-official-title">恢复 Claude 官方模式？</h2>
            <p>
              这会让 Claude Desktop 回到官方 Anthropic 模式，并重新打开 Claude Desktop。模型坞保存的平台、模型库和三个位置都不会被删除，之后随时可以再次应用。
            </p>
            <div className="modal-actions">
              <button className="btn btn-secondary" type="button" onClick={() => setConfirmRestore(false)}>
                取消
              </button>
              <button className="btn btn-danger" type="button" onClick={() => void restoreOfficial()} disabled={busy}>
                确认恢复官方模式
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
