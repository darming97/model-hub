import { useEffect, useMemo, useState } from "react";
import {
  IconCircleCheckFilled,
  IconSearch,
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
  modelLabel,
  protocolLabel,
  providerGlyphClass,
  providerInitial,
  slotRows,
  slotsEqual,
} from "../lib/slots.js";
import {
  SLOT_IDS,
  SLOT_ROUTE_NAMES,
  type AppState,
  type Provider,
  type SlotId,
  type Slots,
  type StoredModel,
} from "../../../shared/contracts.js";
import type { ApplyReport } from "../../../shared/contracts.js";

function optionKey(slotId: SlotId, provider: Provider, model: StoredModel): string {
  return `${slotId}:${provider.id}:${model.id}`;
}

export function ModelsPage() {
  const snapshot = useAppStore((state) => state.snapshot);
  const appliedSlots = snapshot?.state.slots;
  const appliedKey = appliedSlots ? JSON.stringify(appliedSlots) : "";
  const [draftSlots, setDraftSlots] = useState<Slots | null>(() => (appliedSlots ? structuredClone(appliedSlots) : null));
  const [activeSlot, setActiveSlot] = useState<SlotId>("sonnet");
  const [query, setQuery] = useState("");
  const [providerFilter, setProviderFilter] = useState("all");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (appliedSlots) setDraftSlots(structuredClone(appliedSlots));
    // Only reset the local draft when the applied baseline actually changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appliedKey]);

  const rows = useMemo(() => (snapshot ? slotRows(snapshot.state) : []), [snapshot]);

  if (!snapshot || !draftSlots) return null;
  const state: AppState = snapshot.state;
  const normalizedQuery = query.trim().toLowerCase();
  const providers = state.providers.map((provider) => ({
    provider,
    models: provider.models.filter((model) => {
      const providerAllowed = providerFilter === "all" || provider.id === providerFilter;
      if (!providerAllowed) return false;
      if (!normalizedQuery) return true;
      return `${model.displayName ?? ""} ${model.id}`.toLowerCase().includes(normalizedQuery);
    }),
  })).filter((group) => group.models.length > 0);
  const hasModels = state.providers.some((provider) => provider.models.length > 0);
  const dirty = !slotsEqual(draftSlots, appliedSlots!);
  const changedSlot = SLOT_IDS.find((slotId) => JSON.stringify(draftSlots[slotId]) !== JSON.stringify(appliedSlots![slotId]));
  const summarySlot = changedSlot ?? activeSlot;
  const summaryFrom = modelLabel(state, appliedSlots![summarySlot].modelRef);
  const summaryTo = modelLabel(state, draftSlots[summarySlot].modelRef);
  const emptyDraft = SLOT_IDS.every((slotId) => draftSlots[slotId].modelRef === null);

  const activeProvider = (provider: Provider, slotId: SlotId) => {
    const ref = draftSlots[slotId].modelRef;
    return ref?.providerId === provider.id ? ref : null;
  };

  function chooseModel(provider: Provider, model: StoredModel) {
    setDraftSlots((previous) => {
      if (!previous) return previous;
      return {
        ...previous,
        [activeSlot]: {
          routeName: SLOT_ROUTE_NAMES[activeSlot],
          modelRef: { providerId: provider.id, modelId: model.id },
        },
      };
    });
  }

  function clearActiveSlot() {
    setDraftSlots((previous) => {
      if (!previous) return previous;
      return {
        ...previous,
        [activeSlot]: { routeName: SLOT_ROUTE_NAMES[activeSlot], modelRef: null },
      };
    });
  }

  async function apply() {
    if (busy || !draftSlots) return;
    const slotsToApply = draftSlots;
    setBusy(true);
    try {
      const result = await window.modelDock.applySlots(slotsToApply);
      if (!result.ok) {
        showToast({ kind: "error", message: result.error.message });
        return;
      }
      const report: ApplyReport = result.value;
      if (report.status === "applied") showToast({ kind: "success", message: "已应用。Claude Desktop 已重新打开。" });
      else if (report.status === "applied_claude_not_running") showToast({ kind: "info", message: "已应用。打开 Claude Desktop 即可使用新模型。" });
      else if (report.status === "applied_restart_pending") showToast({ kind: "info", message: "配置已保存，请手动退出并重新打开 Claude Desktop。" });
      else showToast({ kind: "error", message: report.error?.message || "应用失败。" });
      await refreshSnapshot();
    } catch (error) {
      showToast({ kind: "error", message: `应用失败：${error instanceof Error ? error.message : "未知错误"}` });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header className="page-head compact">
        <div className="page-heading">
          <p className="kicker">模型</p>
          <h1>给三个位置挑模型</h1>
          <p className="lede">
            Claude Desktop 只显示三个入口。先选一个要调整的位置，再从已接入平台的模型库里挑一个；其它位置不受影响。
          </p>
        </div>
        <div className="head-actions">
          <button className="link link-button" type="button" onClick={() => navigate("platforms")}>
            管理模型来源
          </button>
        </div>
      </header>

      <div className="slot-picker" role="tablist" aria-label="Claude Desktop 的三个模型位置">
        {SLOT_IDS.map((slotId) => {
          const slot = appliedSlots![slotId];
          const selected = activeSlot === slotId;
          const row = rows.find((item) => item.slotId === slotId);
          return (
            <button
              key={slotId}
              className="slot-tab"
              type="button"
              role="tab"
              id={`slot-${slotId}`}
              aria-selected={selected}
              aria-controls="model-library"
              tabIndex={selected ? 0 : -1}
              onClick={() => setActiveSlot(slotId)}
              onKeyDown={(event) => {
                if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
                event.preventDefault();
                const index = SLOT_IDS.indexOf(slotId);
                const delta = event.key === "ArrowRight" ? 1 : -1;
                const nextSlot = SLOT_IDS[(index + delta + SLOT_IDS.length) % SLOT_IDS.length]!;
                setActiveSlot(nextSlot);
                document.getElementById(`slot-${nextSlot}`)?.focus();
              }}
            >
              <span className="slot-top">
                <span className="slot-kicker">{SLOT_LABELS[slotId]}</span>
                <span className="slot-check" aria-hidden="true">
                  <IconCircleCheckFilled className="icon" stroke={1.6} />
                </span>
              </span>
              <span className="slot-model">{row ? row.label : "还没有模型"}</span>
              <span className="slot-source">{row ? `${row.provider.name} · ${row.model.id}` : "点这里选择位置"}</span>
            </button>
          );
        })}
      </div>

      <section className="library" aria-label="可选模型">
        {!hasModels ? (
          <div className="empty-state show">
            <strong>还没有可用的模型</strong>
            <p>先到「平台」接入一个 API Key 并读取模型，再回来分配位置。</p>
            <div className="mt-12">
              <button className="btn btn-secondary" type="button" onClick={() => navigate("platforms")}>
                管理平台
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="library-bar">
              <div className="search-wrap">
                <IconSearch className="icon" aria-hidden="true" stroke={1.7} />
                <input
                  className="search"
                  id="modelSearch"
                  type="text"
                  placeholder="搜索模型或 ID"
                  aria-label="搜索模型或 ID"
                  autoComplete="off"
                  spellCheck={false}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
              <div className="filters" role="group" aria-label="按模型来源筛选">
                <button
                  className="filter"
                  type="button"
                  data-filter="all"
                  aria-pressed={providerFilter === "all"}
                  onClick={() => setProviderFilter("all")}
                >
                  全部
                </button>
                {state.providers.map((provider) => (
                  <button
                    key={provider.id}
                    className="filter"
                    type="button"
                    aria-pressed={providerFilter === provider.id}
                    onClick={() => setProviderFilter(provider.id)}
                  >
                    {provider.name}
                  </button>
                ))}
              </div>
            </div>

            <div className="library-list" id="model-library" role="radiogroup" aria-label="可选的模型">
              {providers.map(({ provider, models }) => (
                <div className="group" key={provider.id}>
                  <div className="group-head">
                    <span className="group-name">{provider.name}</span>
                    <span className="group-note">
                      {protocolLabel(provider)} · {formatNumber(models.length)} 个模型
                    </span>
                  </div>
                  {models.map((model) => {
                    const selected = activeProvider(provider, activeSlot)?.modelId === model.id;
                    return (
                      <button
                        key={optionKey(activeSlot, provider, model)}
                        className="model-option"
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => chooseModel(provider, model)}
                      >
                        <span className={`option-glyph ${providerGlyphClass(provider)}`} aria-hidden="true">
                          {providerInitial(provider)}
                        </span>
                        <span className="option-text">
                          <span className="option-name">{model.displayName?.trim() || model.id}</span>
                          <span className="option-id">{model.id}</span>
                        </span>
                        <span className="option-check" aria-hidden="true" />
                      </button>
                    );
                  })}
                </div>
              ))}
              {providers.length === 0 ? (
                <div className="empty-state show">
                  <strong>没有找到匹配的模型</strong>
                  <p>换个关键词，或切换到「全部」看看。</p>
                </div>
              ) : null}
            </div>
          </>
        )}
      </section>

      <div className="apply-bar">
        <div className="apply-copy">
          <strong>
            {!dirty
              ? emptyDraft
                ? "先为至少一个位置挑选模型"
                : `当前：${SLOT_LABELS[activeSlot]} ${modelLabel(state, appliedSlots![activeSlot].modelRef)}`
              : `${SLOT_LABELS[summarySlot]}：${summaryFrom} → ${summaryTo}`}
          </strong>
          <div className="apply-line">
            {dirty ? (
              <>
                <span>尚未应用的修改只保留在这个页面</span>
                <span aria-hidden="true">·</span>
                <span>应用后 Claude Desktop 会重新打开</span>
              </>
            ) : (
              <>
                <span>{modelIdFor(state, appliedSlots![activeSlot].modelRef) || "选择一个模型开始"}</span>
                <span aria-hidden="true">·</span>
                <span>点击模型即可预览更改</span>
              </>
            )}
          </div>
        </div>
        <div className="apply-side">
          {draftSlots[activeSlot].modelRef ? (
            <button className="btn btn-quiet btn-sm" type="button" onClick={clearActiveSlot} disabled={busy}>
              清空此位置
            </button>
          ) : null}
          <button className="btn btn-primary" type="button" disabled={busy || !dirty || emptyDraft} onClick={() => void apply()}>
            {busy ? "正在应用…" : emptyDraft && dirty ? "至少保留一个模型" : dirty ? "应用并重启 Claude" : "已是当前配置"}
          </button>
        </div>
      </div>
    </>
  );
}
