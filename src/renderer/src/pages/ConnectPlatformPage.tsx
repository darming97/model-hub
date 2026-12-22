import { useMemo, useState } from "react";
import {
  IconArrowRight,
  IconCircleCheck,
  IconInfoCircle,
  IconLock,
  IconPlus,
} from "@tabler/icons-react";
import {
  navigate,
  refreshSnapshot,
  showToast,
  useAppStore,
} from "../store/app-store.js";
import { PROVIDER_TEMPLATES, getProviderTemplate } from "../../../shared/templates.js";
import type {
  CredentialInput,
  DiscoveredModel,
  Provider,
  ProviderDraft,
  ProviderProtocol,
  ProviderTestResult,
  StoredModel,
} from "../../../shared/contracts.js";

interface FormState {
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  authKind: "apiKey" | "none";
  authStyle: "bearer" | "x-api-key";
  modelListUrl: string;
  note: string;
  discoveryParser?: "commandcode";
  sessionHeader: string;
  userAgent: string;
  templateId: string;
}

type TestState =
  | { status: "idle" }
  | { status: "testing" }
  | { status: "success" }
  | { status: "unsupported"; message: string }
  | { status: "error"; message: string };

function initialForm(existing: Provider | undefined, templateId: string | null): FormState {
  if (existing) {
    return {
      name: existing.name,
      protocol: existing.protocol,
      baseUrl: existing.baseUrl,
      authKind: existing.auth.kind,
      authStyle: existing.auth.kind === "apiKey" ? existing.auth.style : "bearer",
      modelListUrl: existing.modelListUrl ?? "",
      note: existing.note ?? "",
      ...(existing.discoveryParser ? { discoveryParser: existing.discoveryParser } : {}),
      sessionHeader: existing.sessionHeader ?? "",
      userAgent: existing.userAgent ?? "",
      templateId: "custom",
    };
  }
  if (templateId === "custom") {
    return {
      name: "自定义平台",
      protocol: "openai",
      baseUrl: "",
      authKind: "apiKey",
      authStyle: "bearer",
      modelListUrl: "",
      note: "",
      sessionHeader: "",
      userAgent: "",
      templateId: "custom",
    };
  }
  const template = getProviderTemplate(templateId ?? "openrouter") ?? PROVIDER_TEMPLATES[0]!;
  return {
    name: template.name,
    protocol: template.protocol,
    baseUrl: template.baseUrl,
    authKind: template.auth.kind,
    authStyle: template.auth.kind === "apiKey" ? template.auth.style : "bearer",
    modelListUrl: "",
    note: "",
    ...(template.discoveryParser ? { discoveryParser: template.discoveryParser } : {}),
    sessionHeader: template.sessionHeader ?? "",
    userAgent: template.userAgent ?? "",
    templateId: template.id,
  };
}

export function ConnectPlatformPage() {
  const snapshot = useAppStore((state) => state.snapshot);
  const connectProviderId = useAppStore((state) => state.connectProviderId);
  const connectTemplateId = useAppStore((state) => state.connectTemplateId);
  const existing = snapshot?.state.providers.find((provider) => provider.id === connectProviderId);
  const [form, setForm] = useState<FormState>(() => initialForm(existing, connectTemplateId));
  const [apiKey, setApiKey] = useState("");
  const [testState, setTestState] = useState<TestState>({ status: "idle" });
  const [discovered, setDiscovered] = useState<DiscoveredModel[]>([]);
  const [manualModels, setManualModels] = useState<StoredModel[]>(() =>
    existing ? existing.models.filter((model) => model.origin === "manual") : [],
  );
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(existing ? existing.models.map((model) => model.id) : []),
  );
  const [manualInput, setManualInput] = useState("");
  const [saving, setSaving] = useState(false);

  const editing = Boolean(existing && snapshot?.state.providers.some((provider) => provider.id === existing.id));
  const headingName = existing?.name ?? form.name.trim() ?? "";
  const selectedCount = useMemo(() => {
    const ids = new Set<string>([...discovered.map((model) => model.id), ...manualModels.map((model) => model.id)]);
    return [...selected].filter((id) => ids.has(id)).length;
  }, [discovered, manualModels, selected]);

  function resetValidation() {
    setTestState({ status: "idle" });
    setDiscovered([]);
    if (!existing) {
      setManualModels([]);
      setSelected(new Set());
    }
  }

  function patchForm(patch: Partial<FormState>) {
    setForm((previous) => ({ ...previous, ...patch }));
    resetValidation();
  }

  function chooseTemplate(templateId: string) {
    const template = getProviderTemplate(templateId);
    setApiKey("");
    setManualModels([]);
    setSelected(new Set());
    setTestState({ status: "idle" });
    setDiscovered([]);
    if (!template) {
      setForm({
        name: "自定义平台",
        protocol: "openai",
        baseUrl: "",
        authKind: "apiKey",
        authStyle: "bearer",
        modelListUrl: "",
        note: "",
        sessionHeader: "",
        userAgent: "",
        templateId: "custom",
      });
      return;
    }
    setForm({
      name: template.name,
      protocol: template.protocol,
      baseUrl: template.baseUrl,
      authKind: template.auth.kind,
      authStyle: template.auth.kind === "apiKey" ? template.auth.style : "bearer",
      modelListUrl: "",
      note: "",
      ...(template.discoveryParser ? { discoveryParser: template.discoveryParser } : {}),
      sessionHeader: template.sessionHeader ?? "",
      userAgent: template.userAgent ?? "",
      templateId: template.id,
    });
  }

  function buildDraft(): { draft?: ProviderDraft; error?: string } {
    if (!form.name.trim()) return { error: "请填写平台显示名称。" };
    if (!form.baseUrl.trim()) return { error: "请填写 Base URL。" };
    if (form.authKind === "apiKey" && !apiKey.trim() && !editing) {
      return { error: "请填写 API Key。" };
    }
    let credential: CredentialInput | undefined;
    if (form.authKind === "none") credential = { action: "clear" };
    else if (apiKey.trim()) credential = { action: "set", apiKey: apiKey.trim() };
    const draft: ProviderDraft = {
      ...(existing ? { providerId: existing.id } : {}),
      name: form.name.trim(),
      protocol: form.protocol,
      baseUrl: form.baseUrl.trim(),
      auth:
        form.authKind === "apiKey"
          ? { kind: "apiKey", style: form.authStyle }
          : { kind: "none" },
      ...(form.modelListUrl.trim() ? { modelListUrl: form.modelListUrl.trim() } : {}),
      ...(form.note.trim() ? { note: form.note.trim() } : {}),
      ...(form.discoveryParser ? { discoveryParser: form.discoveryParser } : {}),
      ...(form.sessionHeader.trim() ? { sessionHeader: form.sessionHeader.trim() } : {}),
      ...(form.userAgent.trim() ? { userAgent: form.userAgent.trim() } : {}),
      ...(credential ? { credential } : {}),
    };
    return { draft };
  }

  async function verify() {
    if (testState.status === "testing") return;
    const built = buildDraft();
    if (built.error || !built.draft) {
      setTestState({ status: "error", message: built.error ?? "请检查连接信息。" });
      return;
    }
    setTestState({ status: "testing" });
    setDiscovered([]);
    try {
      const result: ProviderTestResult = await window.modelDock.testProvider(built.draft);
      if (result.ok) {
        setDiscovered(result.models);
        const existingModels = existing?.models ?? [];
        const discoveredIds = new Set(result.models.map((model) => model.id));
        // Existing library entries are never silently dropped by a refresh/edit.
        setManualModels(existingModels.filter((model) => model.origin === "manual" || !discoveredIds.has(model.id)));
        setSelected(
          new Set(
            existing
              ? existingModels.map((model) => model.id)
              : result.models.map((model) => model.id),
          ),
        );
        setTestState({ status: "success" });
        return;
      }
      if (result.code === "model_list_unsupported") {
        const existingModels = existing?.models ?? [];
        setManualModels(existingModels);
        setSelected(new Set(existingModels.map((model) => model.id)));
        setTestState({ status: "unsupported", message: result.message });
        return;
      }
      setTestState({ status: "error", message: result.message });
    } catch (error) {
      setTestState({ status: "error", message: error instanceof Error ? error.message : "验证失败。" });
    }
  }

  function toggleModel(id: string, checked: boolean) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function addManualModel() {
    const raw = manualInput.trim();
    if (!raw) return;
    if (discovered.some((model) => model.id === raw)) {
      setSelected((previous) => new Set(previous).add(raw));
      setManualInput("");
      return;
    }
    setManualModels((previous) => {
      if (previous.some((model) => model.id === raw)) return previous;
      return [...previous, { id: raw, origin: "manual" }];
    });
    setSelected((previous) => new Set(previous).add(raw));
    setManualInput("");
    if (testState.status === "error") setTestState({ status: "unsupported", message: "手动填写的模型已加入模型库，但未验证平台连接。" });
  }

  const canSave = (testState.status === "success" || testState.status === "unsupported") && selectedCount > 0;

  async function save() {
    if (!canSave || saving) return;
    const built = buildDraft();
    if (built.error || !built.draft) {
      showToast({ kind: "error", message: built.error ?? "请检查连接信息。" });
      return;
    }
    const discoveredSelected = discovered
      .filter((model) => selected.has(model.id))
      .map((model) => ({ ...model, origin: "discovered" as const }));
    const preservedSelected = manualModels
      .filter((model) => selected.has(model.id))
      .filter((model) => !discovered.some((item) => item.id === model.id));
    const selectedModels: StoredModel[] = [...discoveredSelected, ...preservedSelected];
    if (!selectedModels.length) {
      showToast({ kind: "error", message: "至少选择一个模型加入模型库。" });
      return;
    }
    setSaving(true);
    try {
      const result = await window.modelDock.saveProvider(built.draft, selectedModels);
      if (!result.ok) {
        showToast({ kind: "error", message: result.error.message });
        return;
      }
      showToast({ kind: "success", message: "已保存平台，模型已加入模型库。" });
      await refreshSnapshot();
      navigate("platforms");
    } catch (error) {
      showToast({ kind: "error", message: `保存失败：${error instanceof Error ? error.message : "未知错误"}` });
    } finally {
      setSaving(false);
    }
  }

  const protocolGlyph = (model: DiscoveredModel) => (model.protocol ?? form.protocol) === "anthropic" ? "glyph-claude" : "glyph-deepseek";
  const protocolGlyphLetter = (model: DiscoveredModel) => (model.protocol ?? form.protocol) === "anthropic" ? "C" : "D";

  return (
    <>
      <button className="back-link link-button" type="button" onClick={() => navigate("platforms")}>
        <IconArrowRight className="icon" aria-hidden="true" stroke={1.8} />
        平台
      </button>
      <header className="page-head compact">
        <div className="page-heading">
          <p className="kicker">{editing ? "编辑平台" : "接入平台"}</p>
          <h1>{editing ? `编辑 ${headingName} 的平台配置。` : `接入 ${headingName || "新平台"}。`}</h1>
          <p className="lede">
            填入接口地址和 Key，验证连接后模型坞会自动读取可用模型。任何 OpenAI 或 Anthropic 兼容的平台都可以这样接入。
          </p>
        </div>
      </header>

      <div className="add-layout">
        <section className="form-panel" aria-labelledby="connection-title">
          <div className="panel-head">
            <div>
              <h2 id="connection-title">连接信息</h2>
              <p className="panel-sub">
                {editing ? "密钥留空表示保持已保存的 Key；修改后需要重新验证连接。" : "可以选模板快速填入，也可以直接改下面每一项。"}
              </p>
            </div>
          </div>

          {!editing ? (
            <div className="field">
              <div className="field-top">
                <label htmlFor="templateSelect">从模板开始</label>
              </div>
              <select
                className="select-input"
                id="templateSelect"
                value={form.templateId}
                onChange={(event) => chooseTemplate(event.target.value)}
              >
                {PROVIDER_TEMPLATES.map((template) => (
                  <option key={template.id} value={template.id}>{template.label}</option>
                ))}
                <option value="custom">自定义兼容平台</option>
              </select>
            </div>
          ) : null}

          <div className="field">
            <div className="field-top">
              <label htmlFor="providerName">显示名称</label>
              <span className="field-note">只用于在模型坞里识别它</span>
            </div>
            <input
              className="text-input"
              id="providerName"
              type="text"
              value={form.name}
              autoComplete="off"
              onChange={(event) => patchForm({ name: event.target.value })}
            />
          </div>

          <div className="field">
            <div className="field-top">
              <label htmlFor="providerProtocol">接口协议</label>
              <span className="field-note">按平台提供的 API 类型选</span>
            </div>
            <select
              className="select-input"
              id="providerProtocol"
              value={form.protocol}
              onChange={(event) => patchForm({ protocol: event.target.value as ProviderProtocol })}
            >
              <option value="openai">OpenAI 兼容</option>
              <option value="anthropic">Anthropic 兼容</option>
            </select>
          </div>

          <div className="field">
            <div className="field-top">
              <label htmlFor="providerBaseUrl">Base URL</label>
              <span className="field-note">填平台文档里的 API 根地址</span>
            </div>
            <input
              className="text-input mono"
              id="providerBaseUrl"
              type="text"
              value={form.baseUrl}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => patchForm({ baseUrl: event.target.value })}
            />
          </div>

          {form.authKind === "apiKey" ? (
            <div className="field">
              <div className="field-top">
                <label htmlFor="providerKey">API Key</label>
                <span className="field-note">
                  {editing ? "留空表示保持已保存的 Key" : "只保存在这台 Mac"}
                </span>
              </div>
              <input
                className="text-input mono"
                id="providerKey"
                type="password"
                value={apiKey}
                placeholder={editing ? "留空保持已保存的 Key" : "粘贴平台的 API Key"}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => {
                  setApiKey(event.target.value);
                  resetValidation();
                }}
              />
            </div>
          ) : (
            <p className="form-success">
              <IconCircleCheck className="icon" aria-hidden="true" stroke={1.7} />
              这个平台不需要 API Key。
            </p>
          )}

          <details className="advanced">
            <summary>高级选项</summary>
            <div className="advanced-body">
              <div className="field-row">
                <div className="field">
                  <label htmlFor="authKind">鉴权方式</label>
                  <select
                    className="select-input"
                    id="authKind"
                    value={form.authKind}
                    onChange={(event) => {
                      const authKind = event.target.value as "apiKey" | "none";
                      if (authKind === "none") setApiKey("");
                      patchForm({ authKind });
                    }}
                  >
                    <option value="apiKey">使用 API Key</option>
                    <option value="none">无需鉴权</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="authStyle">鉴权头</label>
                  <select
                    className="select-input"
                    id="authStyle"
                    value={form.authStyle}
                    disabled={form.authKind === "none"}
                    onChange={(event) => patchForm({ authStyle: event.target.value as "bearer" | "x-api-key" })}
                  >
                    <option value="bearer">Bearer</option>
                    <option value="x-api-key">x-api-key</option>
                  </select>
                </div>
              </div>
              <div className="field">
                <div className="field-top">
                  <label htmlFor="modelListUrl">模型列表地址（可选）</label>
                </div>
                <input
                  className="text-input mono"
                  id="modelListUrl"
                  type="text"
                  value={form.modelListUrl}
                  placeholder="默认按协议从 Base URL 推导"
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => patchForm({ modelListUrl: event.target.value })}
                />
              </div>
              <div className="field">
                <div className="field-top">
                  <label htmlFor="providerNote">备注（可选）</label>
                  <span className="field-note">例如「按量计费」「5 小时额度」</span>
                </div>
                <input
                  className="text-input"
                  id="providerNote"
                  type="text"
                  value={form.note}
                  onChange={(event) => patchForm({ note: event.target.value })}
                />
              </div>
              <div className="field-row">
                <div className="field">
                  <div className="field-top">
                    <label htmlFor="sessionHeader">会话请求头（可选）</label>
                  </div>
                  <input
                    className="text-input mono"
                    id="sessionHeader"
                    type="text"
                    value={form.sessionHeader}
                    placeholder="例如 x-opencode-session"
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(event) => patchForm({ sessionHeader: event.target.value })}
                  />
                </div>
                <div className="field">
                  <div className="field-top">
                    <label htmlFor="userAgent">User-Agent（可选）</label>
                  </div>
                  <input
                    className="text-input mono"
                    id="userAgent"
                    type="text"
                    value={form.userAgent}
                    placeholder="ModelHub/0.2.0"
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(event) => patchForm({ userAgent: event.target.value })}
                  />
                </div>
              </div>
              {editing && existing?.auth.kind === "apiKey" && form.authKind === "none" ? (
                <p className="form-error">
                  <IconInfoCircle className="icon" aria-hidden="true" />
                  <span>保存后会移除这个平台已保存的 API Key，并改为无需鉴权。</span>
                </p>
              ) : null}
            </div>
          </details>

          <p className="form-footnote">
            <IconLock className="icon" aria-hidden="true" stroke={1.7} />
            <span>接入后会使用模型坞的本地网关，不需要手动改 Claude Desktop 的配置。密钥不会写进 Claude 的配置文件。</span>
          </p>

          <div className="buttons mt-12">
            <button className="btn btn-secondary" type="button" onClick={() => void verify()} disabled={testState.status === "testing"}>
              {testState.status === "testing" ? "正在验证…" : "验证并读取模型"}
            </button>
          </div>
        </section>

        <section className="discovery-panel" aria-labelledby="discovery-title">
          {testState.status === "idle" ? (
            <>
              <div className="discovery-head">
                <h2 id="discovery-title">验证后读取模型</h2>
              </div>
              <p className="panel-sub">
                填入连接信息后点「验证并读取模型」。模型坞会读取平台返回的模型列表，供你勾选加入模型库。
              </p>
            </>
          ) : null}

          {testState.status === "testing" ? (
            <>
              <div className="discovery-head">
                <h2 id="discovery-title">正在验证连接…</h2>
                <span className="spinner" aria-hidden="true" />
              </div>
              <p className="panel-sub">正在请求平台的模型列表。</p>
            </>
          ) : null}

          {testState.status === "error" ? (
            <>
              <div className="discovery-head">
                <h2 id="discovery-title">连接未通过</h2>
              </div>
              <p className="form-error" role="alert">
                <IconInfoCircle className="icon" aria-hidden="true" />
                <span>{testState.message}</span>
              </p>
              <p className="panel-sub mt-12">检查地址和 Key 后再试一次。不会保存未验证通过的平台。</p>
            </>
          ) : null}

          {testState.status === "success" || testState.status === "unsupported" ? (
            <>
              <div className="discovery-head">
                {testState.status === "success" ? (
                  <IconCircleCheck className="icon" aria-hidden="true" stroke={1.8} />
                ) : (
                  <IconInfoCircle className="icon" aria-hidden="true" stroke={1.8} />
                )}
                <h2 id="discovery-title">{testState.status === "success" ? "连接成功" : "平台没有提供模型列表"}</h2>
                {testState.status === "success" ? (
                  <span className="discovery-count">读取到 {discovered.length} 个模型</span>
                ) : null}
              </div>
              <p className="panel-sub">
                {testState.status === "success"
                  ? "勾选要加入模型库的模型。未勾选的模型不会出现在「模型」页。"
                  : `${testState.message} 在下面手动填写模型 ID 后再保存。`}
              </p>

              <div className="pick-list" role="group" aria-label="选择要加入模型库的模型">
                {discovered.map((model) => (
                  <label className="pick-row" key={model.id}>
                    <input
                      type="checkbox"
                      checked={selected.has(model.id)}
                      onChange={(event) => toggleModel(model.id, event.target.checked)}
                    />
                    <span className={`pick-glyph ${protocolGlyph(model)}`} aria-hidden="true">
                      {protocolGlyphLetter(model)}
                    </span>
                    <span className="pick-text">
                      <span className="pick-name">{model.displayName?.trim() || model.id}</span>
                      <span className="pick-id">{model.id}</span>
                    </span>
                  </label>
                ))}
                {manualModels.map((model) => (
                  <label className="pick-row" key={`manual-${model.id}`}>
                    <input
                      type="checkbox"
                      checked={selected.has(model.id)}
                      onChange={(event) => toggleModel(model.id, event.target.checked)}
                    />
                    <span className={`pick-glyph ${form.protocol === "anthropic" ? "glyph-claude" : "glyph-deepseek"}`} aria-hidden="true">
                      {form.protocol === "anthropic" ? "C" : "D"}
                    </span>
                    <span className="pick-text">
                      <span className="pick-name">{model.displayName?.trim() || model.id}</span>
                      <span className="pick-id">{model.id} · {model.origin === "manual" ? "手动填写" : "已保存"}</span>
                    </span>
                  </label>
                ))}
              </div>

              <div className="manual-box">
                <div className="field-top">
                  <label htmlFor="manualModelId">找不到要用的模型？手动填写模型 ID</label>
                </div>
                <div className="manual-row">
                  <input
                    className="text-input mono"
                    id="manualModelId"
                    type="text"
                    value={manualInput}
                    placeholder="例如 deepseek-v4-pro"
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(event) => setManualInput(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        addManualModel();
                      }
                    }}
                  />
                  <button className="btn btn-secondary btn-sm" type="button" onClick={addManualModel} disabled={!manualInput.trim()}>
                    <IconPlus className="icon" aria-hidden="true" stroke={1.8} />
                    添加到模型库
                  </button>
                </div>
                <p className="manual-note">手动填写的模型会按这个平台的协议、地址和 Key 使用；平台不支持时会返回上游错误。</p>
              </div>
            </>
          ) : null}
        </section>
      </div>

      <div className="apply-bar">
        <div className="apply-copy">
          <strong>
            {testState.status === "success" || testState.status === "unsupported"
              ? selectedCount
                ? `保存后，${selectedCount} 个模型会进入模型库`
                : "勾选要加入模型库的模型"
              : "先验证连接，再保存平台"}
          </strong>
          <div className="apply-line">
            <span>{form.name.trim() || "新平台"}</span>
            <span aria-hidden="true">·</span>
            <span>{editing ? "编辑已有平台" : "新平台"}</span>
            <span aria-hidden="true">·</span>
            <span>不会替换现在的 3 个位置</span>
          </div>
        </div>
        <div className="apply-side">
          <button className="btn btn-primary" type="button" disabled={!canSave || saving} onClick={() => void save()}>
            {saving ? "正在保存…" : `保存并加入模型库${selectedCount ? ` (${selectedCount})` : ""}`}
          </button>
        </div>
      </div>
    </>
  );
}
