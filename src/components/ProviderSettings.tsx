import { Check, KeyRound, Plus, RefreshCw, Server, Settings2, ShieldCheck, Sparkles, Star, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { getCopy } from "../i18n";
import { useAppDialogs } from "./AppDialogProvider";
import { addProvider, rebindProviderCredential, refreshProviderModels, removeProvider, updateCustomOpenAiBaseUrl, updateCustomOpenAiWireSettings } from "../providers/service";
import { PROVIDER_KINDS, type CustomOpenAiCompatibilityProfile, type CustomOpenAiOutputTokenField, type ProviderConfig, type ProviderKind, type ProviderModel } from "../providers/types";
import { isTauriRuntime } from "../storage";
import type { AppRepository } from "../storage/repository";

type Copy = ReturnType<typeof getCopy>;

export const PROVIDER_LABELS: Record<ProviderKind, string> = {
  openrouter: "OpenRouter",
  google: "Google Gemini API",
  openai: "OpenAI",
  anthropic: "Anthropic",
  zai: "Z.AI",
  deepseek: "DeepSeek",
  mistral: "Mistral",
  blackbox: "Blackbox AI",
  custom_openai: "Custom OpenAI-compatible",
  ollama_cloud: "Ollama Cloud (native API)",
};

export function ProviderSettings({ copy, repository, section = "all", language = "en" }: { language?: "en" | "pl"; copy: Copy; repository: AppRepository | null; section?: "all" | "providers" | "models" }) {
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [models, setModels] = useState<ProviderModel[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [rebindConfig, setRebindConfig] = useState<ProviderConfig | null>(null);
  const [wireConfig, setWireConfig] = useState<ProviderConfig | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [wireError, setWireError] = useState<string | null>(null);
  const [endpointError, setEndpointError] = useState<string | null>(null);
  const [missingModels, setMissingModels] = useState<string[]>([]);
  const desktop = isTauriRuntime();
  const dialogs = useAppDialogs();

  const reload = async (failurePrefix?: string): Promise<boolean> => {
    if (!repository) return true;
    try {
      const [nextProviders, nextModels] = await Promise.all([
        repository.listProviderConfigs(),
        repository.listProviderModels(),
      ]);
      setProviders(nextProviders);
      setModels(nextModels);
      setRefreshFailed(false);
      return true;
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      setRefreshFailed(true);
      setError(failurePrefix ? `${failurePrefix} ${detail}`.trim() : detail);
      return false;
    }
  };

  const retryReload = async () => {
    if (!repository) return;
    setBusyId("reload");
    setError(null);
    try {
      await reload();
    } finally {
      setBusyId(null);
    }
  };

  useEffect(() => {
    void reload();
  }, [repository]);

  const refresh = async (config: ProviderConfig) => {
    if (!repository) return;
    setBusyId(config.id);
    setError(null);
    try {
      await refreshProviderModels(repository, config);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      await reload();
      setBusyId(null);
    }
  };

  const rebind = async (config: ProviderConfig, apiKey: string) => {
    if (!repository) return;
    setBusyId(config.id);
    setError(null);
    try {
      await rebindProviderCredential(repository, config, apiKey);
      setRebindConfig(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      await reload();
      setBusyId(null);
    }
  };

  const updateWireField = async (config: ProviderConfig, field: CustomOpenAiOutputTokenField | undefined, streamingEnabled: boolean, compatibilityProfile: CustomOpenAiCompatibilityProfile, rv: boolean, stable: boolean, keepThinking?:boolean) => {
    if (!repository) return;
    setBusyId(config.id);
    setWireError(null);
    setError(null);
    let saved = false;
    try {
      const settings = {
        ...(field !== undefined ? { customOutputTokenField: field } : {}),
        customStreamingEnabled: streamingEnabled,
        customCompatibilityProfile: compatibilityProfile,
        rvActivityHeaders: rv,
        stableViewerIdentity: stable,
      };
      await updateCustomOpenAiWireSettings(repository, config, keepThinking === undefined ? settings : {...settings,keepThinking});
      // A failed refresh must not reopen Wire with the pre-save values.
      setProviders(previous => previous.map(item => item.id === config.id
        ? { ...item, ...settings, customOutputTokenField: field }
        : item));
      saved = true;
      setWireConfig(null);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      setWireError(`${copy.wireSaveFailed} ${detail}`.trim());
    } finally {
      if (saved) {
        await reload(copy.wireSavedRefreshFailed);
      }
      setBusyId(null);
    }
  };

  const updateEndpoint = async (config: ProviderConfig, baseUrl: string) => {
    setBusyId(config.id);
    setEndpointError(null);
    setMissingModels([]);
    try {
      const missing = await updateCustomOpenAiBaseUrl(config, baseUrl, language);
      if (!missing) return;
      setMissingModels(missing);
      setWireConfig(null);
    } catch (cause) {
      setEndpointError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      await reload();
      setBusyId(null);
    }
  };

  const remove = async (config: ProviderConfig) => {
    if (!repository) return;
    const confirmed = await dialogs.confirm({ title: copy.dialogWarningTitle, description: copy.removeProviderConfirm, confirmLabel: copy.dialogDelete, cancelLabel: copy.cancel, severity: "destructive" });
    if (!confirmed) return;
    setBusyId(config.id);
    setError(null);
    try {
      await removeProvider(repository, config);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      await reload();
      setBusyId(null);
    }
  };

  const add = async (input: { provider: ProviderKind; label: string; apiKey: string; baseUrl?: string; customOutputTokenField?: CustomOpenAiOutputTokenField; stableViewerIdentity?: boolean; keepThinking?: boolean; rvActivityHeaders?: boolean; customStreamingEnabled?: boolean }) => {
    if (!repository) return;
    setBusyId("new");
    setError(null);
    try {
      const config = await addProvider(repository, input);
      setDialogOpen(false);
      await refresh(config);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusyId(null);
    }
  };

  const modelCount = useMemo(() => {
    const counts = new Map<string, number>();
    for (const model of models) counts.set(model.providerConfigId, (counts.get(model.providerConfigId) ?? 0) + 1);
    return counts;
  }, [models]);

  return (
    <>
      {section !== "models" && <section className="panel provider-settings wide-settings-panel">
        <div className="provider-heading">
          <div><span className="heading-orb"><KeyRound size={19} /></span><div><h2>{copy.providersApi}</h2><p>{copy.providersReady}</p></div></div>
          <button className="primary-button" onClick={() => setDialogOpen(true)} disabled={!desktop || !repository || busyId !== null}><Plus size={15} />{copy.addProvider}</button>
        </div>
        {!desktop && <div className="runtime-warning"><ShieldCheck size={16} />{copy.desktopProviderOnly}</div>}
        {error && <div className="provider-error" role="alert"><span>{error}</span>{refreshFailed && <button type="button" className="secondary-button" disabled={busyId !== null} onClick={() => void retryReload()}>{copy.retryRefresh}</button>}</div>}
        {missingModels.length > 0 && <div className="runtime-warning" role="status">
          {copy.customEndpointMissingModels} {missingModels.join(", ")}
        </div>}
        <div className="provider-list">
          {providers.length === 0 ? <p className="provider-empty">{copy.noProviders}</p> : providers.map((config) => (
            <article className="provider-row" key={config.id}>
              <span className="provider-logo"><Server size={18} /></span>
              <div className="provider-identity"><strong>{config.label}</strong><small>{PROVIDER_LABELS[config.provider]} · {config.credentialHint || "••••••••"}</small>{config.lastStatus === "error" && config.lastError && <small className="provider-inline-error">{config.lastError}</small>}</div>
              <div className="provider-count"><small>{copy.cachedModels}</small><strong>{modelCount.get(config.id) ?? 0}</strong></div>
              <span className={`connection-state ${config.lastStatus ?? "idle"}`}>
                {config.lastStatus === "ok" ? <Check size={13} /> : <span className="state-dot" />}
                {config.lastStatus === "ok" ? copy.connectionOk : config.lastStatus === "error" ? copy.connectionError : copy.notTested}
              </span>
              <div className="provider-actions">
                <button className="secondary-button" disabled={!desktop || busyId !== null} onClick={() => void refresh(config)} title={copy.testRefresh}>
                  <RefreshCw size={14} className={busyId === config.id ? "spin-icon" : ""} />{busyId === config.id ? copy.refreshing : copy.testRefresh}
                </button>
                {(config.provider === "custom_openai" || config.provider === "openrouter") && <button className="secondary-button" disabled={!desktop || busyId !== null} onClick={() => { setEndpointError(null); setWireError(null); setWireConfig(config); }} title={copy.customWireSettings}>
                  <Settings2 size={14} />{copy.customWireSettings}
                </button>}
                <button className="secondary-button" disabled={!desktop || busyId !== null} onClick={() => setRebindConfig(config)} title={copy.apiKey}>
                  <KeyRound size={14} />{copy.apiKey}
                </button>
                <button className="icon-button danger" disabled={!desktop || busyId !== null} onClick={() => void remove(config)} title={copy.removeProvider}><Trash2 size={16} /></button>
              </div>
            </article>
          ))}
        </div>
      </section>}
      {section !== "providers" && <ModelRegistry copy={copy} repository={repository} providers={providers} models={models} onChanged={async () => { await reload(); }} />}
      {dialogOpen && <AddProviderDialog language={language} copy={copy} busy={busyId === "new"} onClose={() => setDialogOpen(false)} onSubmit={add} />}
      {rebindConfig && <RebindCredentialDialog copy={copy} config={rebindConfig} busy={busyId === rebindConfig.id} onClose={() => setRebindConfig(null)} onSubmit={(apiKey) => rebind(rebindConfig, apiKey)} />}
      {wireConfig && <CustomWireSettingsDialog history={repository?.thinkingHistory} copy={copy} config={wireConfig} endpointError={endpointError} wireError={wireError} onSaveEndpoint={(baseUrl) => updateEndpoint(wireConfig, baseUrl)} busy={busyId === wireConfig.id} onClose={() => { setWireError(null); setWireConfig(null); }} onSubmit={(field, streamingEnabled, compatibilityProfile, rv, stable, keep) => updateWireField(wireConfig, field, streamingEnabled, compatibilityProfile, rv, stable, keep)} />}
    </>
  );
}

function ModelRegistry({ copy, repository, providers, models, onChanged }: { copy: Copy; repository: AppRepository | null; providers: ProviderConfig[]; models: ProviderModel[]; onChanged: () => Promise<void> }) {
  const [providerFilter, setProviderFilter] = useState("all");
  const [recommendedOnly, setRecommendedOnly] = useState(false);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const visible = models.filter((model) => (providerFilter === "all" || model.providerConfigId === providerFilter) && (!recommendedOnly || model.recommended) && (!favoritesOnly || model.favorite));
  const toggleFavorite = async (model: ProviderModel) => {
    if (!repository) return;
    await repository.setProviderModelFavorite(model.providerConfigId, model.modelId, !model.favorite);
    await onChanged();
  };
  return (
    <section className="panel model-registry wide-settings-panel">
      <div className="provider-heading registry-heading">
        <div><span className="heading-orb"><Sparkles size={19} /></span><div><h2>{copy.modelRegistry}</h2><p>{copy.modelRegistryLead}</p></div></div>
        <div className="registry-filters">
          <select value={providerFilter} onChange={(event) => setProviderFilter(event.target.value)}>
            <option value="all">{copy.provider}: all</option>
            {providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.label}</option>)}
          </select>
          <button className={favoritesOnly ? "filter-toggle active" : "filter-toggle"} onClick={() => setFavoritesOnly((value) => !value)}><Star size={13} fill={favoritesOnly ? "currentColor" : "none"} />{copy.favorites}</button>
          <button className={recommendedOnly ? "filter-toggle active" : "filter-toggle"} onClick={() => setRecommendedOnly((value) => !value)}><Sparkles size={13} />{copy.recommended}</button>
        </div>
      </div>
      {visible.length === 0 ? <p className="provider-empty">{copy.noModels}</p> : (
        <div className="model-table-wrap"><table className="model-table"><thead><tr><th>{copy.models}</th><th>{copy.context}</th><th>{copy.outputLimit}</th><th>{copy.reasoning}</th><th>{copy.temperature}</th></tr></thead><tbody>
          {visible.slice(0, 250).map((model) => <tr key={`${model.providerConfigId}:${model.modelId}`}>
            <td><span className="model-name-line"><button className={`favorite-button${model.favorite ? " active" : ""}`} type="button" title={copy.favoriteModel} aria-label={`${copy.favoriteModel}: ${model.displayName}`} onClick={() => void toggleFavorite(model)}><Star size={13} fill={model.favorite ? "currentColor" : "none"} /></button><strong>{model.displayName}</strong></span><small>{model.modelId}</small>{model.recommended && <span className="micro-tag"><Sparkles size={10} />{copy.recommended}</span>}</td>
            <td>{formatTokens(model.capabilities.contextTokens)}</td>
            <td>{formatTokens(model.capabilities.maxOutputTokens)}</td>
            <td>{model.capabilities.reasoning.efforts.length ? model.capabilities.reasoning.efforts.map((item) => item.toUpperCase()).join(" · ") : model.capabilities.reasoning.supported ? copy.unknown : "—"}</td>
            <td>{model.capabilities.temperature.supported ? `${copy.supported}${model.capabilities.temperature.max !== undefined ? ` ≤ ${model.capabilities.temperature.max}` : ""}` : "—"}</td>
          </tr>)}
        </tbody></table></div>
      )}
    </section>
  );
}

function AddProviderDialog({ language, copy, busy, onClose, onSubmit }: { language: "en" | "pl"; copy: Copy; busy: boolean; onClose: () => void; onSubmit: (input: { provider: ProviderKind; label: string; apiKey: string; baseUrl?: string; customOutputTokenField?: CustomOpenAiOutputTokenField; stableViewerIdentity?: boolean; keepThinking?: boolean; rvActivityHeaders?: boolean; customStreamingEnabled?: boolean }) => Promise<void> }) {
  const [provider, setProvider] = useState<ProviderKind>("openrouter");
  const [keepThinking,setKeepThinking] = useState(true);
  const [label, setLabel] = useState(PROVIDER_LABELS.openrouter);
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [customOutputTokenField, setCustomOutputTokenField] = useState<"default" | CustomOpenAiOutputTokenField>("default");
  const [stable, setStable] = useState(false);
  const [rv, setRv] = useState(false);
  const [streamingEnabled, setStreamingEnabled] = useState(true);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const secret = apiKey;
    setApiKey("");
    void onSubmit({ provider, label, apiKey: secret, ...((provider==="openrouter" || provider==="custom_openai") ? {keepThinking} : {}), ...(provider === "custom_openai" ? { ...(stable ? { stableViewerIdentity: true } : {}), ...(rv ? { rvActivityHeaders: true } : {}), customStreamingEnabled: streamingEnabled } : {}), ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}), ...(provider === "custom_openai" && customOutputTokenField !== "default" ? { customOutputTokenField } : {}) });
  };
  const changeProvider = (next: ProviderKind) => {
    setProvider(next);
    setKeepThinking(true);
    setLabel(PROVIDER_LABELS[next]);
    setBaseUrl("");
    setCustomOutputTokenField("default");
  };
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={busy ? undefined : onClose}>
      <section className="modal form-modal provider-options" role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-heading"><div><small>{copy.providersApi}</small><h2>{copy.addProvider}</h2><p>{copy.providersReady}</p></div><button className="icon-button" type="button" disabled={busy} onClick={onClose}><X size={19} /></button></div>
        <form onSubmit={submit}>
          <label>{copy.provider}<select value={provider} onChange={(event) => changeProvider(event.target.value as ProviderKind)}>{PROVIDER_KINDS.map((kind) => <option key={kind} value={kind}>{PROVIDER_LABELS[kind]}</option>)}</select></label>
          <label>{copy.providerLabel}<input value={label} onChange={(event) => setLabel(event.target.value)} required /></label>
          {provider === "ollama_cloud" && <p>{language === "pl" ? "Klucz zostanie wysłany do https://ollama.com, aby sprawdzić dostęp i pobrać modele. Wybierz model z listy i używaj połączenia w dostępnych trybach aplikacji." : "The key will be sent to https://ollama.com to verify access and list models. Choose a listed model and use the connection in the application workflows."}</p>}
          {(provider === "custom_openai" || provider === "blackbox") && <><label>{copy.baseUrl}<input type="url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder={provider === "blackbox" ? "https://enterprise.blackbox.ai" : "https://example.com/v1"} required={provider === "custom_openai"} /></label>{provider === "custom_openai" && <label>{copy.customOutputTokenField}<select value={customOutputTokenField} onChange={(event) => setCustomOutputTokenField(event.target.value as "default" | CustomOpenAiOutputTokenField)}><option value="default">{copy.customOutputTokenDefault}</option><option value="max_completion_tokens">{copy.customOutputTokenCompletion}</option></select><small>{copy.customOutputTokenFieldHelp}</small></label>}</>}
          {provider === "custom_openai" && <>
            <small>{language === "pl" ? "Dla serwera Ollama z interfejsem OpenAI podaj jego adres z końcówką /v1. Natywne API Ollama Cloud wybierzesz osobno na liście." : "For an Ollama server with an OpenAI-compatible API, enter its address ending in /v1. Ollama Cloud (native API) is a separate choice."}</small>
            <label className="checkbox-line"><input type="checkbox" checked={streamingEnabled} onChange={(event) => setStreamingEnabled(event.target.checked)} />{copy.customStreamingEnabled}</label>
            <small>{copy.customStreamingHelp}</small>
          <label className="checkbox-line"><input type="checkbox" checked={rv} onChange={event => setRv(event.target.checked)} />{copy.rvActivityHeaders}</label>
          <label className="checkbox-line"><input type="checkbox" checked={stable} onChange={event => setStable(event.target.checked)} />{copy.stableViewerIdentity}</label>
          </>}
          {(provider==="openrouter" || provider==="custom_openai") && <>
            <label className="checkbox-line"><input type="checkbox" checked={keepThinking} disabled={busy} onChange={event=>setKeepThinking(event.target.checked)}/>{copy.retainThinkingLabel}</label>
            <small>{copy.thinkingHint}</small>
          </>}
          <label>{copy.apiKey}<input type="password" autoComplete="off" value={apiKey} onChange={(event) => setApiKey(event.target.value)} required /></label>
          <div className="modal-actions"><button className="secondary-button" type="button" disabled={busy} onClick={onClose}>{copy.cancel}</button><button className="primary-button" type="submit" disabled={busy}>{busy ? copy.refreshing : copy.saveAndTest}</button></div>
        </form>
      </section>
    </div>
  );
}

function CustomWireSettingsDialog({ history, copy, config, busy: parentBusy, endpointError, wireError, onClose, onSubmit, onSaveEndpoint }: {
  history?: AppRepository["thinkingHistory"];
  copy: Copy; config: ProviderConfig; busy: boolean; endpointError: string | null; wireError: string | null; onClose: () => void;
  onSubmit: (field: CustomOpenAiOutputTokenField | undefined, streamingEnabled: boolean, compatibilityProfile: CustomOpenAiCompatibilityProfile, rv: boolean, stable: boolean, keepThinking?:boolean) => Promise<void>;
  onSaveEndpoint: (baseUrl: string) => Promise<void>;
}) {
  const [baseUrl, setBaseUrl] = useState(config.baseUrl ?? "");
  const [value, setValue] = useState<"default" | CustomOpenAiOutputTokenField>(config.customOutputTokenField ?? "default");
  const [stable, setStable] = useState(!!config.stableViewerIdentity);
  const [rv, setRv] = useState(!!config.rvActivityHeaders);
  const [streamingEnabled, setStreamingEnabled] = useState(config.customStreamingEnabled ?? false);
  const [compatibilityProfile, setCompatibilityProfile] = useState<CustomOpenAiCompatibilityProfile>(config.customCompatibilityProfile ?? "generic");
  const [initial,setInitial] = useState<boolean>();
  const [keep,setKeep] = useState(true);
  const [pending,setPending] = useState(false);
  const [failed,setFailed] = useState(false);
  const busy = parentBusy || pending;
  useEffect(()=>{
    let active = true;
    if (history?.retention) void history.retention(config.id).then(result=>{
      if (active) { setInitial(result); setKeep(result); }
    }).catch(()=>{if(active) setFailed(true);});
    return ()=>{active=false;};
  },[history,config.id]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (config.provider === "openrouter" && initial !== undefined && initial !== keep && history?.setRetention) {
      setPending(true);
      try { await history.setRetention(config.id,keep); setInitial(keep); setFailed(false); }
      catch { setFailed(true); return; }
      finally { setPending(false); }
    }
    if (config.provider === "openrouter") { onClose(); return; }
    void onSubmit(value === "default" ? undefined : value, streamingEnabled, compatibilityProfile, rv, stable, initial !== undefined && initial !== keep ? keep : undefined);
  };
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={busy ? undefined : onClose}>
      <section className="modal form-modal provider-options" role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-heading"><div><small>{PROVIDER_LABELS[config.provider]}</small><h2>{copy.customWireSettings}</h2><p>{config.label}</p></div><button className="icon-button" type="button" disabled={busy} onClick={onClose}><X size={19} /></button></div>
        {config.provider === "custom_openai" && <form onSubmit={(event) => { event.preventDefault(); if (stable === !!config.stableViewerIdentity) void onSaveEndpoint(baseUrl.trim()); }}>
          <label>{copy.customApiBaseUrl}<input type="url" value={baseUrl} required disabled={busy} onChange={(event) => setBaseUrl(event.target.value)} /></label>
          {stable !== !!config.stableViewerIdentity && <small>{copy.stableViewerSaveHint}</small>}
          {endpointError && <div className="provider-error" role="alert">{endpointError}</div>}
          <div className="modal-actions"><button className="primary-button" type="submit" disabled={busy || stable !== !!config.stableViewerIdentity || !baseUrl.trim() || baseUrl.trim() === config.baseUrl}>{copy.saveAndTest}</button></div>
        </form>}
        <form onSubmit={submit}>
          {config.provider === "custom_openai" && <>
          <label>{copy.customOutputTokenField}<select value={value} onChange={(event) => setValue(event.target.value as "default" | CustomOpenAiOutputTokenField)}><option value="default">{copy.customOutputTokenDefault}</option><option value="max_completion_tokens">{copy.customOutputTokenCompletion}</option></select><small>{copy.customOutputTokenFieldHelp}</small></label>
          <label>{copy.customCompatibilityProfile}<select value={compatibilityProfile} disabled={busy} onChange={event => setCompatibilityProfile(event.target.value as CustomOpenAiCompatibilityProfile)}><option value="generic">Generic (OpenAI-compatible)</option><option value="llama_cpp">llama.cpp</option></select><small>{copy.customCompatibilityHelp}</small></label>
          <label className="checkbox-line"><input type="checkbox" checked={streamingEnabled} onChange={(event) => setStreamingEnabled(event.target.checked)} />{copy.customStreamingEnabled}</label>
          <small>{copy.customStreamingHelp}</small>
          <label className="checkbox-line"><input type="checkbox" checked={rv} onChange={event => setRv(event.target.checked)} />{copy.rvActivityHeaders}</label>
          <label className="checkbox-line"><input type="checkbox" checked={stable} onChange={event => setStable(event.target.checked)} />{copy.stableViewerIdentity}</label>
          </>}
          {history?.retention && <>
            <label className="checkbox-line"><input type="checkbox" checked={keep} disabled={busy || initial === undefined} onChange={event=>setKeep(event.target.checked)}/>{copy.retainThinkingLabel}</label>
            <small>{copy.thinkingHint}</small>
            {failed && <div role="alert" className="provider-error">{copy.wireSaveFailed}</div>}
          </>}
          {wireError && <div className="provider-error" role="alert">{wireError}</div>}
          <div className="modal-actions"><button className="secondary-button" type="button" disabled={busy} onClick={onClose}>{copy.cancel}</button><button className="primary-button" type="submit" disabled={busy}>{copy.saveWireSettings}</button></div>
        </form>
      </section>
    </div>
  );
}

function RebindCredentialDialog({ copy, config, busy, onClose, onSubmit }: { copy: Copy; config: ProviderConfig; busy: boolean; onClose: () => void; onSubmit: (apiKey: string) => Promise<void> }) {
  const [apiKey, setApiKey] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const secret = apiKey;
    setApiKey("");
    void onSubmit(secret);
  };
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={busy ? undefined : onClose}>
      <section className="modal form-modal" role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-heading"><div><small>{PROVIDER_LABELS[config.provider]}</small><h2>{copy.apiKey}</h2><p>{config.label}</p></div><button className="icon-button" type="button" disabled={busy} onClick={onClose}><X size={19} /></button></div>
        <form onSubmit={submit}>
          {(config.provider === "custom_openai" || config.provider === "blackbox") && config.baseUrl && <label>{copy.baseUrl}<input value={config.baseUrl} readOnly /></label>}
          <label>{copy.apiKey}<input type="password" autoComplete="off" value={apiKey} onChange={(event) => setApiKey(event.target.value)} required /></label>
          <div className="modal-actions"><button className="secondary-button" type="button" disabled={busy} onClick={onClose}>{copy.cancel}</button><button className="primary-button" type="submit" disabled={busy}>{busy ? copy.refreshing : copy.saveAndTest}</button></div>
        </form>
      </section>
    </div>
  );
}

function formatTokens(value?: number): string {
  if (!value) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value % 1_000_000 === 0 ? 0 : 1)}M`;
  if (value >= 1000) return `${Math.round(value / 1000)}k`;
  return String(value);
}
