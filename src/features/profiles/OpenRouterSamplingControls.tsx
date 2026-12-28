import { allowSampling } from "../../providers/openaiDirect";
import { isKnownDeepSeekDirectModel } from "../../providers/deepseekDirect";
import { isKnownZaiModel, ZAI_TOP_P_MIN } from "../../providers/zaiDirectReasoning";
import type { getCopy } from "../../i18n";
import type { ProviderKind, ProviderModel } from "../../providers/types";
import { openRouterSamplingModelCapabilityState, type OpenRouterSamplingModelCapabilityState } from "./openRouterSamplingModelCapability";

export interface OpenRouterSamplingUiState {
  enabled: boolean;
  topP: string;
  topK: string;
  seed: string;
}

export interface OpenRouterSamplingControlsProps extends OpenRouterSamplingUiState {
  copy: ReturnType<typeof getCopy>;
  model: ProviderModel | null;
  providerKind?: ProviderKind;
  reasoning?: string;
  onEnabled: (value: boolean) => void;
  onTopP: (value: string) => void;
  onTopK: (value: string) => void;
  onSeed: (value: string) => void;
}

function capabilityLabel(copy: ReturnType<typeof getCopy>, state: OpenRouterSamplingModelCapabilityState): string {
  if (state === "supported") return copy.samplingSupported;
  if (state === "unsupported") return copy.samplingUnsupported;
  return copy.samplingUnknown;
}

function safeRandomSeed(): number {
  const words = new Uint32Array(2);
  globalThis.crypto.getRandomValues(words);
  // 21 high bits + 32 low bits = 53 bits, then clamp to MAX_SAFE_INTEGER.
  const high = words[0] & 0x1fffff;
  return Math.min(high * 0x1_0000_0000 + words[1], Number.MAX_SAFE_INTEGER);
}

export function OpenRouterSamplingControls({
  copy,
  model,
  providerKind,
  reasoning,
  enabled,
  topP,
  topK,
  seed,
  onEnabled,
  onTopP,
  onTopK,
  onSeed,
}: OpenRouterSamplingControlsProps) {
  const customOpenAi = providerKind === "custom_openai";
  const mistralDirect = providerKind === "mistral";
  const blackboxDirect = providerKind === "blackbox";
  const ollamaCloud = providerKind === "ollama_cloud";
  const providerContractSampling = customOpenAi || mistralDirect || blackboxDirect || ollamaCloud;
  const zai = providerKind === "zai";
  const direct = providerKind === "openai";
  const deepseek = providerKind === "deepseek";
  const deepseekKnown = deepseek && isKnownDeepSeekDirectModel(model?.modelId);
  const deepseekThinking = reasoning !== "none"; // Auto is ON/high.
  const deepseekTopPSupported = deepseekKnown && (model?.modelId === "deepseek-flash" ? deepseekThinking : !deepseekThinking);
  const topPMin = zai ? ZAI_TOP_P_MIN : deepseek && deepseekThinking ? 0.95 : 0;
  const topPState = direct ? (allowSampling(model?.modelId,reasoning) ? "supported" : "unsupported") : deepseek ? (deepseekTopPSupported ? "supported" : deepseekKnown ? "unsupported" : "unknown") : zai ? (isKnownZaiModel(model?.modelId) ? "supported" : "unknown") : providerContractSampling ? "supported" : openRouterSamplingModelCapabilityState(model, "top_p");
  const topKState = deepseek ? "unsupported" : providerContractSampling ? "supported" : openRouterSamplingModelCapabilityState(model, "top_k");
  const seedState = deepseek ? "unsupported" : providerContractSampling ? "supported" : openRouterSamplingModelCapabilityState(model, "seed");
  const topPDisabled = !enabled || topPState !== "supported";
  const topKDisabled = !enabled || topKState !== "supported";
  const seedDisabled = !enabled || seedState !== "supported";
  const topPRange = topP === "" ? 1 : Math.max(topPMin, Math.min(1, Number(topP) || 0));
  const topKNumber = topK === "" ? 0 : Number(topK);
  const topKRange = Number.isFinite(topKNumber) ? Math.max(0, Math.min(200, topKNumber)) : 0;

  return <details className="openrouter-sampling-controls">
    <summary>{copy.additionalSamplingParameters}<span>{enabled ? copy.samplingEnabled : copy.samplingDisabled}</span></summary>
    <div className="openrouter-sampling-body">
      <label className="sampling-enable-row">
        <input type="checkbox" checked={enabled} onChange={(event) => onEnabled(event.target.checked)} />
        <span><strong>{copy.enableAdditionalSampling}</strong><small>{copy.additionalSamplingLead}</small></span>
      </label>
      <div className="sampling-parameter-grid">
        <label>
          <span>Top P <small className={`sampling-capability ${topPState}`}>{capabilityLabel(copy, topPState)}</small></span>
          <input aria-label="Top P" type="range" min={topPMin} max="1" step="0.01" value={topPRange} disabled={topPDisabled} onChange={(event) => onTopP(event.target.value)} />
          <input aria-label="Top P value" type="number" min={topPMin} max="1" step="any" inputMode="decimal" value={topP} disabled={topPDisabled} placeholder={copy.autoProviderDefault} onChange={(event) => onTopP(event.target.value)} />
          {enabled && topPState !== "supported" && topP !== "" && <button type="button" className="secondary-button sampling-auto-button" aria-label={`${copy.setSamplingAuto}: Top P`} onClick={() => onTopP("")}>{copy.setSamplingAuto}</button>}
          {topP === "" && <small className="sampling-auto-state">{copy.samplingAutoInactive}</small>}
          <small>{copy.topPLead}</small>
        </label>
        {!direct && !zai && !deepseek && <>
        <label>
          <span>Top K <small className={`sampling-capability ${topKState}`}>{capabilityLabel(copy, topKState)}</small></span>
          <input aria-label="Top K" type="range" min="0" max="200" step="1" value={topKRange} disabled={topKDisabled} onChange={(event) => onTopK(event.target.value)} />
          <input aria-label="Top K value" type="number" min="0" step="1" inputMode="numeric" value={topK} disabled={topKDisabled} placeholder={copy.autoProviderDefault} onChange={(event) => onTopK(event.target.value)} />
          {enabled && topKState !== "supported" && topK !== "" && <button type="button" className="secondary-button sampling-auto-button" aria-label={`${copy.setSamplingAuto}: Top K`} onClick={() => onTopK("")}>{copy.setSamplingAuto}</button>}
          {topK === "" && <small className="sampling-auto-state">{copy.samplingAutoInactive}</small>}
          <small>{copy.topKLead}</small>
        </label>
        <label>
          <span>Seed <small className={`sampling-capability ${seedState}`}>{capabilityLabel(copy, seedState)}</small></span>
          <div className="sampling-seed-row">
            <input aria-label="Seed value" type="number" min="0" max={Number.MAX_SAFE_INTEGER} step="1" inputMode="numeric" value={seed} disabled={seedDisabled} placeholder={copy.autoProviderDefault} onChange={(event) => onSeed(event.target.value)} />
            <button type="button" className="secondary-button" disabled={seedDisabled} onClick={() => onSeed(String(safeRandomSeed()))}>{copy.randomizeSeed}</button>
          </div>
          {enabled && seedState !== "supported" && seed !== "" && <button type="button" className="secondary-button sampling-auto-button" aria-label={`${copy.setSamplingAuto}: Seed`} onClick={() => onSeed("")}>{copy.setSamplingAuto}</button>}
          {seed === "" && <small className="sampling-auto-state">{copy.samplingAutoInactive}</small>}
          <small>{copy.seedLead}</small>
        </label>
        </>}
      </div>
      {deepseek && <small className="sampling-runtime-note">{copy.home === "Home" ? "DeepSeek direct: Flash uses top_p only with thinking ON (0.95–1); V4 Pro only with thinking OFF. top_k and seed are unavailable. Auto omits the parameter." : "DeepSeek direct: Flash używa top_p tylko przy myśleniu ON (0,95–1); V4 Pro tylko przy OFF. top_k i seed są niedostępne. Auto pomija parametr."}</small>}
      {!direct && !deepseek && <small className="sampling-runtime-note">{zai ? copy.samplingZaiRuntimeLead : customOpenAi ? copy.samplingCustomRuntimeLead : mistralDirect ? copy.samplingMistralRuntimeLead : blackboxDirect ? copy.samplingBlackboxRuntimeLead : ollamaCloud ? copy.samplingOllamaCloudRuntimeLead : copy.samplingRuntimeLead}</small>}
    </div>
  </details>;
}
