import { useState } from "react";
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconInfoCircle,
  IconLock,
  IconPlus,
  IconRefresh,
} from "@tabler/icons-react";
import {
  openConnect,
  refreshSnapshot,
  showToast,
  useAppStore,
} from "../store/app-store.js";
import {
  providerGlyphClass,
  providerInitial,
  protocolLabel,
} from "../lib/slots.js";
import type { Provider } from "../../../shared/contracts.js";
import { PROVIDER_TEMPLATES } from "../../../shared/templates.js";

export function PlatformsPage() {
  const snapshot = useAppStore((state) => state.snapshot);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<Provider | null>(null);
  if (!snapshot) return null;
  const providers = snapshot.state.providers;
  const totalModels = providers.reduce((sum, provider) => sum + provider.models.length, 0);

  async function refreshProvider(provider: Provider) {
    if (busyId) return;
    setBusyId(provider.id);
    try {
      const result = await window.modelDock.refreshProvider(provider.id);
      if (result.ok) {
        const count = result.models.length;
        showToast({ kind: "success", message: `${provider.name} 连接正常，平台返回 ${count} 个模型。` });
      } else if (result.code === "model_list_unsupported") {
        showToast({ kind: "info", message: `${provider.name} 没有模型列表接口；现有模型仍可使用，也可以手动添加模型 ID。` });
      } else {
        showToast({ kind: "error", message: `${provider.name}：${result.message}` });
      }
      await refreshSnapshot();
    } catch (error) {
      showToast({ kind: "error", message: `刷新失败：${error instanceof Error ? error.message : "未知错误"}` });
    } finally {
      setBusyId(null);
    }
  }

  async function removeProvider(provider: Provider) {
    setBusyId(provider.id);
    try {
      const result = await window.modelDock.removeProvider(provider.id);
      if (!result.ok) {
        showToast({ kind: "error", message: result.error.message });
        setRemoveTarget(null);
        return;
      }
      showToast({ kind: "success", message: `已移除平台 ${provider.name}。` });
      setRemoveTarget(null);
      await refreshSnapshot();
    } catch (error) {
      showToast({ kind: "error", message: `移除失败：${error instanceof Error ? error.message : "未知错误"}` });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <header className="page-head">
        <div className="page-heading">
          <p className="kicker">平台</p>
          <h1>接入你的模型平台。</h1>
          <p className="lede">
            填入 API Key 和接口地址，模型坞会验证连接、读取可用模型，并把它们加入「模型」页。之后在 Claude Desktop 里直接用。
          </p>
        </div>
        <div className="head-actions">
          <span className="ready">
            <IconCircleCheck className="icon" aria-hidden="true" />
            {providers.length ? `${providers.length} 个平台已接入` : "还没有接入平台"}
          </span>
          <button className="btn btn-primary" type="button" onClick={() => openConnect()}>
            接入新平台
            <IconPlus className="icon" aria-hidden="true" />
          </button>
        </div>
      </header>

      <section aria-labelledby="providers-title">
        <div className="section-head">
          <div>
            <h2 id="providers-title">已接入的平台</h2>
            <p className="section-sub">每个平台保留自己的密钥、接口和模型列表。</p>
          </div>
          <span className="section-meta">{providers.length} 个平台 · {totalModels} 个模型</span>
        </div>

        {providers.length ? (
          <div className="model-panel source-list">
            {providers.map((provider) => {
              const invalid =
                provider.lastValidation?.ok === false &&
                provider.lastValidation.code !== "model_list_unsupported";
              return (
                <article className="source-row" key={provider.id}>
                  <span className={`model-glyph ${providerGlyphClass(provider)}`} aria-hidden="true">
                    {providerInitial(provider)}
                  </span>
                  <div className="source-main">
                    <div className="source-title-line">
                      <h3>{provider.name}</h3>
                      <span className="slot-pill">{protocolLabel(provider)}</span>
                    </div>
                    <p className="source-url">{provider.baseUrl}</p>
                  </div>
                  <div className="source-status">
                    <span className="source-health">
                      <span className={`source-dot ${invalid ? "warn" : ""}`} />
                      {invalid ? "上次验证失败" : "已连接"}
                    </span>
                    <span className="source-count">{provider.models.length} 个模型</span>
                  </div>
                  <div className="row-actions">
                    <span className="source-key" title={provider.auth.kind === "none" ? "无需鉴权" : "API Key 保存在主进程加密存储中"}>
                      <IconLock className="icon" aria-hidden="true" stroke={1.7} />
                      {provider.auth.kind === "none" ? "无需鉴权" : "Key 已保存"}
                    </span>
                    <button
                      className="btn btn-secondary btn-sm"
                      type="button"
                      aria-label={`编辑 ${provider.name}`}
                      onClick={() => openConnect({ providerId: provider.id })}
                    >
                      编辑
                    </button>
                    <button
                      className="btn btn-secondary btn-sm"
                      type="button"
                      aria-label={`刷新 ${provider.name}`}
                      disabled={busyId === provider.id}
                      onClick={() => void refreshProvider(provider)}
                    >
                      <IconRefresh className="icon" aria-hidden="true" stroke={1.7} />
                      刷新
                    </button>
                    <button
                      className="btn btn-quiet btn-sm"
                      type="button"
                      aria-label={`移除 ${provider.name}`}
                      disabled={busyId === provider.id}
                      onClick={() => setRemoveTarget(provider)}
                    >
                      移除
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="empty-card">
            <strong>还没有接入平台</strong>
            <span>选一个模板开始，填入 API Key 和接口地址。模型坞会自动读取模型列表。</span>
            <button className="btn btn-secondary" type="button" onClick={() => openConnect()}>
              接入第一个平台
            </button>
          </div>
        )}

        <p className="source-footnote">
          <IconInfoCircle className="icon" aria-hidden="true" />
          <span>更换平台或密钥后，会重新验证连接并同步模型库；你分配好的 Claude 位置也会跟着更新。</span>
        </p>

        <div className="template-block">
          <p className="template-title">从模板开始</p>
          <div className="template-tags" aria-label="可接入的平台示例">
            {PROVIDER_TEMPLATES.map((template) => (
              <button
                key={template.id}
                type="button"
                className="template-tag template-button"
                onClick={() => openConnect({ templateId: template.id })}
                title={template.description}
              >
                {template.label}
              </button>
            ))}
            <button type="button" className="template-tag template-button" onClick={() => openConnect({ templateId: "custom" })}>
              自定义兼容接口
            </button>
          </div>
          <p className="template-description">
            只要平台提供 OpenAI 兼容或 Anthropic 兼容接口，就能按同一流程接入。平台不提供模型列表时，也可以手动填写模型 ID；密钥只保存在本机。
          </p>
        </div>
      </section>

      {removeTarget ? (
        <div className="modal-backdrop" role="presentation">
          <div className="modal-card" role="dialog" aria-modal="true" aria-labelledby="remove-provider-title">
            <h2 id="remove-provider-title">移除平台「{removeTarget.name}」？</h2>
            <p>
              {Object.values(snapshot.state.slots).some((slot) => slot.modelRef?.providerId === removeTarget.id)
                ? "这个平台正被已应用的位置使用。请先在「模型」页换掉对应位置并点击应用，再回来移除。"
                : "这会移除平台配置、模型库条目和已保存的 API Key。不会修改 Claude Desktop 的配置。"}
            </p>
            <div className="modal-actions">
              <button className="btn btn-secondary" type="button" onClick={() => setRemoveTarget(null)}>
                取消
              </button>
              <button className="btn btn-danger" type="button" onClick={() => void removeProvider(removeTarget)} disabled={busyId === removeTarget.id}>
                {busyId === removeTarget.id ? "正在移除…" : "移除平台"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
