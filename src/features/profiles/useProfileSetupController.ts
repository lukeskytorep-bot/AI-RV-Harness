import { useEffect, useMemo, useState } from "react";

import { PROVIDER_LABELS } from "../../components/ProviderSettings";
import type { getCopy } from "../../i18n";
import { isRouteAllowedForCredential, preferredModelOrder } from "../../modelRoutes";
import { defaultTemperatureForModel, reasoningEffortForModel } from "../../profileViewerDefaults";
import { addProvider, blackboxRequiresManualModel, blackboxRouteNeedsManualModel, refreshProviderModels, registerManualBlackboxModel } from "../../providers/service";
import { PROVIDER_KINDS, type CustomReasoningMode, type ProviderConfig, type ProviderKind, type ProviderModel, type ReasoningEffort } from "../../providers/types";
import { factoryViewerEditablePrompt, localizedMonitorEditablePrompt } from "../../resources/systemPrompts";
import { isTauriRuntime } from "../../storage";
import type { AppRepository } from "../../storage/repository";
import type { CustomTemperatureMode, InterfaceLanguage, Profile, ProfileAiConfigurationInput } from "../../types";
import { buildProfileAiConfiguration, parseOpenRouterAdditionalSamplingInputs } from "./profileAiConfiguration";

export const NEW_PROFILE_PROVIDER_CHOICE = "__new__";

export interface ProfileSetupControllerOptions {
  copy: ReturnType<typeof getCopy>;
  repository: AppRepository;
  existingProfile?: Profile | null;
}

export interface ProfileSetupController {
  providers: ProviderConfig[];
  models: ProviderModel[];
  connectionChoice: string;
  providerKind: ProviderKind;
  providerLabel: string;
  apiKey: string;
  keepThinking: boolean;
  setKeepThinking: (value:boolean)=>void;
  rvActivityHeaders: boolean;
  stableViewerIdentity: boolean;
  setRvActivityHeaders: (value: boolean) => void;
  setStableViewerIdentity: (value: boolean) => void;
  baseUrl: string;
  blackboxManualModelId: string;
  blackboxManualModelRequired: boolean;
  viewerModelId: string;
  viewerReasoning: "" | ReasoningEffort;
  viewerTemperature: string;
  viewerTemperatureMode: CustomTemperatureMode | "legacy";
  viewerCustomReasoningMode: CustomReasoningMode;
  viewerSamplingEnabled: boolean;
  viewerTopP: string;
  viewerTopK: string;
  viewerSeed: string;
  viewerSystemPrompt: string;
  modelSearch: string;
  judgeModelKey: string;
  monitorModelKey: string;
  busy: boolean;
  error: string | null;
  desktop: boolean;
  selectedProvider: ProviderConfig | null;
  providerModels: ProviderModel[];
  visibleViewerModels: ProviderModel[];
  viewerModel: ProviderModel | null;
  cachedModelCount: number;
  providerKinds: readonly ProviderKind[];
  setProviderLabel: (value: string) => void;
  setApiKey: (value: string) => void;
  setBaseUrl: (value: string) => void;
  setBlackboxManualModelId: (value: string) => void;
  setViewerReasoning: (value: "" | ReasoningEffort) => void;
  setViewerTemperature: (value: string) => void;
  setViewerTemperatureMode: (value: CustomTemperatureMode) => void;
  setViewerCustomReasoningMode: (value: CustomReasoningMode) => void;
  setViewerSamplingEnabled: (value: boolean) => void;
  setViewerTopP: (value: string) => void;
  setViewerTopK: (value: string) => void;
  setViewerSeed: (value: string) => void;
  setModelSearch: (value: string) => void;
  setJudgeModelKey: (value: string) => void;
  setMonitorModelKey: (value: string) => void;
  setError: (value: string | null) => void;
  changeProviderKind: (kind: ProviderKind) => void;
  changeConnection: (providerId: string) => void;
  selectViewerModel: (modelId: string) => void;
  reloadInventory: (preferredProviderId?: string) => Promise<void>;
  connectProvider: () => Promise<ProviderConfig | null>;
  prepareCachedModels: () => void;
  resetAdvancedOptions: () => void;
  buildAiConfiguration: (skipOptional?: boolean) => ProfileAiConfigurationInput;
}

export function useProfileSetupController({ copy, repository, existingProfile = null }: ProfileSetupControllerOptions): ProfileSetupController {
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [models, setModels] = useState<ProviderModel[]>([]);
  const [connectionChoice, setConnectionChoice] = useState(NEW_PROFILE_PROVIDER_CHOICE);
  const [providerKind, setProviderKind] = useState<ProviderKind>("openrouter");
  const [providerLabel, setProviderLabel] = useState(PROVIDER_LABELS.openrouter);
  const [apiKey, setApiKey] = useState("");
  const [keepThinking,setKeepThinking] = useState(true);
  const [rvActivityHeaders, setRvActivityHeaders] = useState(false);
  const [stableViewerIdentity, setStableViewerIdentity] = useState(false);
  const [baseUrl, setBaseUrl] = useState("");
  const [blackboxManualModelId, setBlackboxManualModelId] = useState("");
  const [viewerModelId, setViewerModelId] = useState("");
  const [viewerReasoning, setViewerReasoning] = useState<"" | ReasoningEffort>("");
  const [viewerTemperature, setViewerTemperature] = useState("");
  const [viewerTemperatureMode, setViewerTemperatureMode] = useState<CustomTemperatureMode | "legacy">(existingProfile?.defaultViewerCustomTemperatureMode ?? (existingProfile ? "legacy" : "provider_default"));
  const [viewerCustomReasoningMode, setViewerCustomReasoningMode] = useState<CustomReasoningMode>(existingProfile?.defaultViewerCustomReasoningMode ?? "default");
  const [viewerSamplingEnabled, setViewerSamplingEnabled] = useState(existingProfile?.defaultViewerOpenRouterSampling?.enabled ?? false);
  const [viewerTopP, setViewerTopP] = useState(existingProfile?.defaultViewerOpenRouterSampling?.topP === undefined ? "" : String(existingProfile.defaultViewerOpenRouterSampling.topP));
  const [viewerTopK, setViewerTopK] = useState(existingProfile?.defaultViewerOpenRouterSampling?.topK === undefined ? "" : String(existingProfile.defaultViewerOpenRouterSampling.topK));
  const [viewerSeed, setViewerSeed] = useState(existingProfile?.defaultViewerOpenRouterSampling?.seed === undefined ? "" : String(existingProfile.defaultViewerOpenRouterSampling.seed));
  const [modelSearch, setModelSearch] = useState("");
  const [judgeModelKey, setJudgeModelKey] = useState("");
  const [monitorModelKey, setMonitorModelKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const desktop = isTauriRuntime();
  const setupLanguage: InterfaceLanguage = copy.home === "Home" ? "en" : "pl";
  const viewerSystemPrompt = existingProfile?.defaultViewerSystemPrompt ?? factoryViewerEditablePrompt(setupLanguage);

  const selectedProvider = providers.find((provider) => provider.id === connectionChoice) ?? null;
  const blackboxManualModelRequired = selectedProvider?.provider === "blackbox"
    ? blackboxRouteNeedsManualModel(selectedProvider.baseUrl)
    : providerKind === "blackbox" && blackboxRouteNeedsManualModel(baseUrl);
  const providerModels = useMemo(
    () => preferredModelOrder(models.filter((model) => model.providerConfigId === selectedProvider?.id)),
    [models, selectedProvider?.id],
  );
  const visibleViewerModels = useMemo(() => {
    const query = modelSearch.trim().toLowerCase();
    const matching = query
      ? providerModels.filter((model) => `${model.displayName} ${model.modelId}`.toLowerCase().includes(query))
      : providerModels;
    return matching.slice(0, 250);
  }, [modelSearch, providerModels]);
  const viewerModel = providerModels.find((model) => model.modelId === viewerModelId) ?? null;
  const cachedModelCount = models.filter((model) => model.providerConfigId === selectedProvider?.id).length;

  const reloadInventory = async (preferredProviderId?: string) => {
    const [nextProviders, nextModels] = await Promise.all([
      repository.listProviderConfigs(),
      repository.listProviderModels(),
    ]);
    setProviders(nextProviders);
    setModels(nextModels);
    setConnectionChoice((current) => {
      if (preferredProviderId && nextProviders.some((provider) => provider.id === preferredProviderId)) return preferredProviderId;
      if (nextProviders.some((provider) => provider.id === current)) return current;
      const bound = nextProviders.find((provider) => provider.credentialId === existingProfile?.credentialId);
      return bound?.id ?? nextProviders[0]?.id ?? NEW_PROFILE_PROVIDER_CHOICE;
    });
  };

  useEffect(() => {
    let cancelled = false;
    void Promise.all([repository.listProviderConfigs(), repository.listProviderModels()])
      .then(([nextProviders, nextModels]) => {
        if (cancelled) return;
        setProviders(nextProviders);
        setModels(nextModels);
        setConnectionChoice((current) => {
          if (nextProviders.some((provider) => provider.id === current)) return current;
          const bound = nextProviders.find((provider) => provider.credentialId === existingProfile?.credentialId);
          return bound?.id ?? nextProviders[0]?.id ?? NEW_PROFILE_PROVIDER_CHOICE;
        });
      })
      .catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => { cancelled = true; };
  }, [existingProfile?.credentialId, repository]);

  const resetViewerSelections = () => {
    setViewerSamplingEnabled(false);
    setViewerTopP("");
    setViewerTopK("");
    setViewerSeed("");
    setViewerModelId("");
    setViewerReasoning("");
    setViewerTemperature("");
    setViewerTemperatureMode(existingProfile ? "legacy" : "provider_default");
    setViewerCustomReasoningMode("default");
    setModelSearch("");
    setJudgeModelKey("");
    setMonitorModelKey("");
  };

  const changeProviderKind = (kind: ProviderKind) => {
    setProviderKind(kind);
    setProviderLabel(PROVIDER_LABELS[kind]);
    setKeepThinking(true);
    setRvActivityHeaders(false);
    setStableViewerIdentity(false);
    setBaseUrl("");
    setBlackboxManualModelId("");
  };

  const changeConnection = (providerId: string) => {
    setConnectionChoice(providerId);
    resetViewerSelections();
  };

  const connectProvider = async (): Promise<ProviderConfig | null> => {
    if (busy || !desktop) return null;
    setBusy(true);
    setError(null);
    let provider = selectedProvider;
    try {
      if (!provider) {
        provider = await addProvider(repository, {
          provider: providerKind,
          label: providerLabel,
          apiKey,
          ...((providerKind === "custom_openai" || providerKind === "openrouter") ? {keepThinking} : {}),
          ...(providerKind === "custom_openai" && rvActivityHeaders ? { rvActivityHeaders: true } : {}),
          ...(providerKind === "custom_openai" && stableViewerIdentity ? { stableViewerIdentity: true } : {}),
          ...((providerKind === "custom_openai" || providerKind === "blackbox") && baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
        });
        setApiKey("");
      }
      const manualBlackbox = await blackboxRequiresManualModel(provider);
      if (manualBlackbox) {
        const manualModel = await registerManualBlackboxModel(repository, provider, blackboxManualModelId);
        await reloadInventory(provider.id);
        resetViewerSelections();
        setViewerModelId(manualModel.modelId);
      } else {
        await refreshProviderModels(repository, provider);
        await reloadInventory(provider.id);
        resetViewerSelections();
      }
      return provider;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      await reloadInventory(provider?.id).catch(() => undefined);
      return null;
    } finally {
      setBusy(false);
    }
  };

  const selectViewerModel = (modelId: string) => {
    const model = providerModels.find((item) => item.modelId === modelId) ?? null;
    const sameStoredPair = (!existingProfile?.credentialProvider || existingProfile.credentialProvider === selectedProvider?.provider) && existingProfile?.credentialId === selectedProvider?.credentialId
      && existingProfile?.defaultViewerModelId === modelId;
    setViewerModelId(modelId);
    setViewerReasoning(sameStoredPair && model?.provider === "openai"
      ? existingProfile?.defaultViewerReasoningEffort ?? ""
      : sameStoredPair ? reasoningEffortForModel(model, existingProfile?.defaultViewerReasoningEffort) ?? "" : "");
    const temperature = sameStoredPair && existingProfile?.defaultViewerTemperature !== undefined
      ? existingProfile.defaultViewerTemperature
      : defaultTemperatureForModel(model);
    setViewerTemperature(temperature === undefined ? "" : String(temperature));
    setViewerTemperatureMode(selectedProvider?.provider === "custom_openai" ? (sameStoredPair ? existingProfile?.defaultViewerCustomTemperatureMode ?? "legacy" : "provider_default") : "legacy");
    setViewerCustomReasoningMode(selectedProvider?.provider === "custom_openai" ? (sameStoredPair ? existingProfile?.defaultViewerCustomReasoningMode ?? "default" : "default") : "default");
  };

  const prepareCachedModels = () => {
    setViewerModelId("");
    setModelSearch("");
  };

  const resetAdvancedOptions = () => {
    setViewerReasoning("");
    const temperature = defaultTemperatureForModel(viewerModel);
    setViewerTemperature(temperature === undefined ? "" : String(temperature));
    setViewerTemperatureMode(selectedProvider?.provider === "custom_openai" ? "provider_default" : "legacy");
    setViewerCustomReasoningMode("default");
    setJudgeModelKey("");
    setMonitorModelKey("");
    setViewerSamplingEnabled(false);
    setViewerTopP("");
    setViewerTopK("");
    setViewerSeed("");
  };

  const buildAiConfiguration = (skipOptional = false): ProfileAiConfigurationInput => {
    const monitorKey = !skipOptional && selectedProvider
      && isRouteAllowedForCredential(monitorModelKey, selectedProvider.credentialId, providers, models)
      ? monitorModelKey
      : "";
    const judgeKey = !skipOptional && selectedProvider
      && isRouteAllowedForCredential(judgeModelKey, selectedProvider.credentialId, providers, models)
      ? judgeModelKey
      : "";
    return {
      ...buildProfileAiConfiguration(
        copy,
        selectedProvider,
        viewerModel,
        viewerReasoning,
        viewerTemperature,
        existingProfile?.defaultViewerSystemPrompt ?? "",
        monitorKey,
        judgeKey,
        providers,
        models,
        (selectedProvider?.provider === "openrouter" || selectedProvider?.provider === "custom_openai" || selectedProvider?.provider === "mistral" || selectedProvider?.provider === "blackbox" || selectedProvider?.provider === "ollama_cloud" || selectedProvider?.provider === "zai" || selectedProvider?.provider === "openai" || selectedProvider?.provider === "deepseek")
          ? parseOpenRouterAdditionalSamplingInputs(copy, viewerSamplingEnabled, viewerTopP, viewerTopK, viewerSeed, selectedProvider?.provider)
          : undefined,
        selectedProvider?.provider === "custom_openai" ? viewerTemperatureMode : undefined,
        selectedProvider?.provider === "custom_openai" ? viewerCustomReasoningMode : undefined,
      ),
      defaultMonitorSystemPrompt: localizedMonitorEditablePrompt(existingProfile?.defaultMonitorSystemPrompt, setupLanguage),
    };
  };

  return {
    providers,
    models,
    connectionChoice,
    providerKind,
    providerLabel,
    apiKey,
    baseUrl,
    blackboxManualModelId,
    blackboxManualModelRequired,
    viewerModelId,
    viewerReasoning,
    viewerTemperature,
    viewerTemperatureMode,
    viewerCustomReasoningMode,
    viewerSamplingEnabled,
    viewerTopP,
    viewerTopK,
    viewerSeed,
    viewerSystemPrompt,
    modelSearch,
    judgeModelKey,
    monitorModelKey,
    busy,
    error,
    desktop,
    selectedProvider,
    providerModels,
    visibleViewerModels,
    viewerModel,
    cachedModelCount,
    providerKinds: PROVIDER_KINDS,
    setProviderLabel,
    setApiKey,
    keepThinking, setKeepThinking, rvActivityHeaders, setRvActivityHeaders,
    stableViewerIdentity, setStableViewerIdentity,
    setBaseUrl,
    setBlackboxManualModelId,
    setViewerReasoning,
    setViewerTemperature,
    setViewerTemperatureMode,
    setViewerCustomReasoningMode,
    setViewerSamplingEnabled,
    setViewerTopP,
    setViewerTopK,
    setViewerSeed,
    setModelSearch,
    setJudgeModelKey,
    setMonitorModelKey,
    setError,
    changeProviderKind,
    changeConnection,
    selectViewerModel,
    reloadInventory,
    connectProvider,
    prepareCachedModels,
    resetAdvancedOptions,
    buildAiConfiguration,
  };
}
