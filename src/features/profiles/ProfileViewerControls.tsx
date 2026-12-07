import { LockKeyhole } from "lucide-react";

import type { getCopy } from "../../i18n";
import { reasoningOptions } from "../../providers/modelReasoningRegistry";
import { reasoningCapabilityLead, reasoningOptionLabel } from "../../providers/reasoningPresentation";
import type { CustomReasoningMode, ProviderKind, ProviderModel, ReasoningEffort } from "../../providers/types";
import { OpenRouterSamplingControls, type OpenRouterSamplingUiState } from "./OpenRouterSamplingControls";
import {
  buildEffectiveViewerPrompt,
  factoryViewerFieldGuide,
  lockedViewerBaseVocabulary,
  lockedViewerIdentity,
  stripKnownLockedBaseVocabulary,
} from "../../resources/systemPrompts";
import type { CustomTemperatureMode, InterfaceLanguage } from "../../types";

export interface ProfileViewerControlsProps {
  cleanStart?: boolean;
  copy: ReturnType<typeof getCopy>;
  model: ProviderModel | null;
  reasoning: "" | ReasoningEffort;
  temperature: string;
  temperatureMode?: CustomTemperatureMode | "legacy";
  customReasoningMode?: CustomReasoningMode;
  systemPrompt: string;
  providerKind?: ProviderKind;
  sampling?: OpenRouterSamplingUiState;
  onSamplingEnabled?: (value: boolean) => void;
  onSamplingTopP?: (value: string) => void;
  onSamplingTopK?: (value: string) => void;
  onSamplingSeed?: (value: string) => void;
  onReasoning: (value: "" | ReasoningEffort) => void;
  onTemperature: (value: string) => void;
  onTemperatureMode?: (value: CustomTemperatureMode) => void;
  onCustomReasoningMode?: (value: CustomReasoningMode) => void;
}

export function ProfileViewerControls({ copy, model, reasoning, temperature, temperatureMode = "legacy", customReasoningMode = "default", systemPrompt, cleanStart = false, providerKind, sampling, onSamplingEnabled, onSamplingTopP, onSamplingTopK, onSamplingSeed, onReasoning, onTemperature, onTemperatureMode, onCustomReasoningMode }: ProfileViewerControlsProps) {
  const reasoningChoices = model ? reasoningOptions(model.capabilities.reasoning) : [];
  const staleDeepSeekReasoning = providerKind === "deepseek" && reasoning !== "" && model
    && !reasoningChoices.some((option) => option.value === reasoning);
  const temperatureCapability = model?.capabilities.temperature;
  const language: InterfaceLanguage = copy.home === "Home" ? "en" : "pl";
  const legacyFieldGuide = cleanStart ? ""
    : systemPrompt.trim() ? stripKnownLockedBaseVocabulary(systemPrompt) : factoryViewerFieldGuide(language);
  return <div className="profile-viewer-controls">
    <label><span>{copy.viewerReasoningLevel}</span><select value={reasoning} onChange={(event) => onReasoning(event.target.value as "" | ReasoningEffort)} disabled={!model}><option value="">{copy.autoProviderDefault}</option>{staleDeepSeekReasoning && <option value={reasoning} disabled>{reasoning} · {language === "pl" ? "zapisana, nieobsługiwana wartość" : "saved, unsupported value"}</option>}{reasoningChoices.map((option) => <option key={option.value} value={option.value}>{reasoningOptionLabel(copy, option)}</option>)}</select><small>{!model ? copy.selectModelFirst : reasoningCapabilityLead(copy, model)}</small>{staleDeepSeekReasoning && <small role="alert">{language === "pl" ? "Zapisany poziom reasoning nie jest obsługiwany przez ten model. Wybierz dostępny poziom albo Auto i zapisz Profil. Do tego czasu uruchomienie będzie odrzucone." : "Saved reasoning is not supported by this model. Select a supported level or Auto and save the Profile. Until then, dispatch will be rejected."}</small>}</label>
    {providerKind === "custom_openai" && onCustomReasoningMode && <label><span>{copy.customReasoningSwitch}</span><select value={customReasoningMode} onChange={(event) => onCustomReasoningMode(event.target.value as CustomReasoningMode)} disabled={!model}><option value="default">{copy.customReasoningDefault}</option><option value="on">{copy.customReasoningOn}</option><option value="off">{copy.customReasoningOff}</option></select><small>{copy.customReasoningLead}</small></label>}
    {providerKind === "custom_openai" && onTemperatureMode ? <label><span>{copy.viewerTemperature}</span><select value={temperatureMode} onChange={(event) => onTemperatureMode(event.target.value as CustomTemperatureMode)} disabled={!model}>{temperatureMode === "legacy" && <option value="legacy">{copy.temperatureLegacy}</option>}<option value="provider_default">{copy.temperatureProviderDefault}</option><option value="manual">{copy.temperatureManual}</option></select>{temperatureMode === "manual" && <input type="number" step="0.1" value={temperature} onChange={(event) => onTemperature(event.target.value)} placeholder="0.9" />}<small>{temperatureMode === "legacy" ? copy.temperatureLegacyLead : temperatureMode === "manual" ? copy.temperatureCustomManualLead : copy.temperatureProviderDefaultLead}</small></label> : <label><span>{copy.viewerTemperature}</span><input type="number" step="0.1" value={temperature} onChange={(event) => onTemperature(event.target.value)} disabled={!temperatureCapability?.supported} min={temperatureCapability?.min} max={temperatureCapability?.max} placeholder={temperatureCapability?.supported ? "0.9" : copy.notSupported} /><small>{providerKind === "deepseek" ? (language === "pl" ? "DeepSeek: przy reasoning Auto/ON ręczna temperatura jest ignorowana. Ustaw Auto lub reasoning OFF." : "DeepSeek: manual temperature is ignored in reasoning Auto/ON. Use Auto or reasoning OFF.") : temperatureCapability?.supported ? `${copy.temperatureDefaultLead}${temperatureCapability.min !== undefined || temperatureCapability.max !== undefined ? ` (${temperatureCapability.min ?? "−∞"}–${temperatureCapability.max ?? "+∞"})` : ""}` : copy.temperatureUnavailable}</small></label>}
    {(providerKind === "openrouter" || providerKind === "custom_openai" || providerKind === "mistral" || providerKind === "blackbox" || providerKind === "ollama_cloud" || providerKind === "zai" || providerKind === "deepseek") && sampling && onSamplingEnabled && onSamplingTopP && onSamplingTopK && onSamplingSeed && <OpenRouterSamplingControls copy={copy} model={model} providerKind={providerKind} reasoning={reasoning} {...sampling} onEnabled={onSamplingEnabled} onTopP={onSamplingTopP} onTopK={onSamplingTopK} onSeed={onSamplingSeed} />}
    <div className="profile-system-prompt-field viewer-field-guide-readonly"><span>{language === "pl" ? "Przewodnik Pola" : "Field Guide"}<small>{language === "pl" ? "tylko do odczytu w Profilu" : "read-only in Profile"}</small></span><pre>{cleanStart ? copy.profileCleanFieldGuide : legacyFieldGuide}</pre><small>{language === "pl" ? "Przewodnikiem Pola, jego historią i pojemnością zarządza ekran Nauka Viewera. Istniejąca treść Profilu jest zachowywana jako legacy baseline i nie jest tutaj edytowana." : "Field Guide content, history, and capacity are managed in Viewer Learning. Existing Profile content is preserved as a legacy baseline and is not edited here."}</small></div>
    <div className="viewer-locked-prompts">
      <div className="locked-prompt-block"><LockKeyhole size={15} /><div><strong>{language === "pl" ? "Locked Core Identity" : "Locked Core Identity"}</strong><pre>{lockedViewerIdentity(language)}</pre></div></div>
      {!cleanStart && <div className="locked-prompt-block"><LockKeyhole size={15} /><div><strong>{language === "pl" ? "Locked Base Vocabulary" : "Locked Base Vocabulary"}</strong><pre>{lockedViewerBaseVocabulary(language)}</pre></div></div>}
      <details className="effective-prompt-preview"><summary>{language === "pl" ? "Pokaż cały skuteczny prompt Viewera" : "Show the complete effective Viewer prompt"}</summary><pre>{buildEffectiveViewerPrompt(language, legacyFieldGuide, !cleanStart)}</pre></details>
    </div>
  </div>;
}
