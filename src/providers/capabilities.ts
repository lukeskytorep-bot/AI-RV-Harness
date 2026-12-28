import { openAiCapabilities, checkOpenAi } from "./openaiDirect";
import {ollamaThinkingCapability} from "./ollamaThinking";
import { assertDeepSeekDirectSettings, deepSeekDirectCapabilities } from "./deepseekDirect";
import type {
  EffectiveGenerationSettings,
  GenerationSettings,
  ModelCapabilities,
  ModelPricing,
  ProviderConfig,
  ProviderKind,
  ProviderModel,
  ReasoningEffort,
} from "./types";
import { canonicalZaiReasoningEffort, isKnownZaiModel, ZAI_TOP_P_MIN } from "./zaiDirectReasoning";
import { applyModelReasoningRegistry, findReasoningOption } from "./modelReasoningRegistry";

const REASONING_EFFORTS: ReasoningEffort[] = ["max", "xhigh", "high", "medium", "low", "minimal", "none"];

const RECOMMENDED_FAMILY_SEEDS = [
  "gemma",
  "gemini",
  "glm",
  "deepseek",
  "mistral",
  "qwen",
  "gpt-5.6",
  "claude-sonnet",
  "claude-opus",
];

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function stringArray(value: unknown): string[] {
  return asArray(value).filter((item): item is string => typeof item === "string");
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function boolValue(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function effortArray(value: unknown): ReasoningEffort[] {
  return stringArray(value)
    .map((item) => item.toLowerCase())
    .filter((item): item is ReasoningEffort => REASONING_EFFORTS.includes(item as ReasoningEffort));
}

export function isRecommendedModel(modelId: string, displayName = ""): boolean {
  const haystack = `${modelId} ${displayName}`.toLowerCase();
  if (/gpt[-_ ]?oss.*120b/.test(haystack)) return false;
  return RECOMMENDED_FAMILY_SEEDS.some((seed) => haystack.includes(seed));
}

function normalizeOpenRouter(raw: Record<string, unknown>, capturedAt: string): { capabilities: ModelCapabilities; pricing: ModelPricing } {
  const architecture = asRecord(raw.architecture);
  const topProvider = asRecord(raw.top_provider);
  const reasoning = asRecord(raw.reasoning);
  const pricingRaw = asRecord(raw.pricing);
  const supportedParameters = stringArray(raw.supported_parameters);
  const reasoningMandatory = boolValue(reasoning.mandatory);
  // Only expose exact effort levels published by the provider. `null`/missing is not
  // treated as "all levels": for an unknown model it means provider-default/AUTO
  // until a verified registry entry supplies an exact contract.
  const reasoningEfforts = effortArray(reasoning.supported_efforts)
    .filter((effort) => !(reasoningMandatory && effort === "none"));
  const reasoningAdvertised = supportedParameters.includes("reasoning") || supportedParameters.includes("reasoning_effort");
  const inputModalities = stringArray(architecture.input_modalities);
  const outputModalities = stringArray(architecture.output_modalities);

  return {
    capabilities: {
      contextTokens: numberValue(raw.context_length) ?? numberValue(topProvider.context_length),
      maxOutputTokens: numberValue(topProvider.max_completion_tokens),
      inputModalities: inputModalities.length ? inputModalities : ["text"],
      outputModalities: outputModalities.length ? outputModalities : ["text"],
      supportsVision: inputModalities.includes("image"),
      supportsStreaming: true,
      reasoning: {
        supported: reasoningAdvertised,
        efforts: reasoningEfforts,
        mandatory: reasoningMandatory,
        defaultEffort: effortArray([reasoning.default_effort])[0],
        supportsMaxTokens: boolValue(reasoning.supports_max_tokens),
        confidence: reasoningAdvertised ? "provider_metadata" : "unknown",
      },
      temperature: {
        supported: supportedParameters.includes("temperature"),
        confidence: supportedParameters.includes("temperature") ? "provider_metadata" : "unknown",
      },
      supportedParameters,
      source: "provider",
      capturedAt,
    },
    pricing: {
      promptPerToken: numberValue(pricingRaw.prompt),
      completionPerToken: numberValue(pricingRaw.completion),
      currency: "USD",
    },
  };
}

function normalizeGoogle(raw: Record<string, unknown>, capturedAt: string): { capabilities: ModelCapabilities; pricing: ModelPricing } {
  const methods = stringArray(raw.supportedGenerationMethods);
  const thinking = boolValue(raw.thinking) === true;
  const maxTemperature = numberValue(raw.maxTemperature);
  const defaultTemperature = numberValue(raw.temperature);
  const supportsTemperature = maxTemperature !== undefined || defaultTemperature !== undefined;

  return {
    capabilities: {
      contextTokens: numberValue(raw.inputTokenLimit),
      maxOutputTokens: numberValue(raw.outputTokenLimit),
      inputModalities: ["text"],
      outputModalities: ["text"],
      supportsVision: false,
      supportsStreaming: methods.some((item) => item.toLowerCase().includes("generatecontent")),
      reasoning: {
        supported: thinking,
        // Google advertises whether thinking exists in Models API, but not the per-model level set.
        // Research controls stay unavailable until an exact level set is known.
        efforts: [],
        confidence: thinking ? "provider_metadata" : "unknown",
      },
      temperature: {
        supported: supportsTemperature,
        min: supportsTemperature ? 0 : undefined,
        max: maxTemperature,
        default: defaultTemperature,
        confidence: supportsTemperature ? "provider_metadata" : "unknown",
      },
      supportedParameters: [
        ...(thinking ? ["thinking"] : []),
        ...(supportsTemperature ? ["temperature"] : []),
      ],
      source: "provider",
      capturedAt,
    },
    pricing: {},
  };
}

function veniceContextTokens(config: ProviderConfig, raw: Record<string, unknown>): number | undefined {
  if (config.provider !== "custom_openai" || !config.baseUrl) return undefined;
  try {
    const url = new URL(config.baseUrl);
    if (url.origin !== "https://api.venice.ai") return undefined;
  } catch {
    return undefined;
  }
  return numberValue(asRecord(raw.model_spec).availableContextTokens);
}

function normalizeCompatible(config: ProviderConfig, raw: Record<string, unknown>, capturedAt: string): { capabilities: ModelCapabilities; pricing: ModelPricing } {
  const capabilitiesRaw = asRecord(raw.capabilities);
  const supportedParameters = stringArray(raw.supported_parameters ?? raw.supportedParameters);
  const modalities = stringArray(raw.input_modalities ?? raw.inputModalities);
  const supportsVision =
    modalities.includes("image") ||
    boolValue(capabilitiesRaw.vision) === true ||
    boolValue(capabilitiesRaw.vision_understanding) === true;
  const reasoningEfforts = effortArray(raw.reasoning_efforts ?? raw.reasoningEfforts);
  const reasoningAdvertised =
    supportedParameters.includes("reasoning") ||
    supportedParameters.includes("reasoning_effort") ||
    reasoningEfforts.length > 0;
  const temperatureAdvertised = supportedParameters.includes("temperature");

  return {
    capabilities: {
      contextTokens:
        numberValue(raw.context_length) ??
        numberValue(raw.max_context_length) ??
        numberValue(capabilitiesRaw.max_context_length) ?? veniceContextTokens(config, raw),
      maxOutputTokens: numberValue(raw.max_output_tokens) ?? numberValue(raw.max_completion_tokens),
      inputModalities: modalities.length ? modalities : ["text"],
      outputModalities: ["text"],
      supportsVision,
      supportsStreaming: true,
      reasoning: {
        supported: reasoningAdvertised,
        efforts: reasoningEfforts,
        confidence: reasoningAdvertised ? "provider_metadata" : "unknown",
      },
      temperature: {
        supported: temperatureAdvertised,
        confidence: temperatureAdvertised ? "provider_metadata" : "unknown",
      },
      supportedParameters,
      source: "compatibility",
      capturedAt,
    },
    pricing: {},
  };
}

function normalizeOllamaCloud(capturedAt: string, modelId:string, raw:Record<string,unknown>): { capabilities: ModelCapabilities; pricing: ModelPricing } {
  return { capabilities: {
    inputModalities: ["text"], outputModalities: ["text"], supportsVision: false, supportsStreaming: true,
    reasoning: ollamaThinkingCapability(modelId,raw.thinking),
    // Wire options are supported; effective application by a hosted model is not verified by /tags.
    temperature: { supported: true, min: 0, max: 2, confidence: "unknown" },
    supportedParameters: ["temperature", "top_p", "top_k", "seed", "num_predict"],
    source: "compatibility", capturedAt,
  }, pricing: {} };
}

function extractRawModels(provider: ProviderKind, payload: unknown): Record<string, unknown>[] {
  const root = asRecord(payload);
  if (provider === "google") return asArray(root.models).map(asRecord);
  return asArray(root.data ?? root.models).map(asRecord);
}

function modelId(provider: ProviderKind, raw: Record<string, unknown>): string | undefined {
  if (provider === "google") {
    const base = typeof raw.baseModelId === "string" ? raw.baseModelId : undefined;
    const name = typeof raw.name === "string" ? raw.name.replace(/^models\//, "") : undefined;
    return base || name;
  }
  return typeof raw.id === "string" ? raw.id : typeof raw.name === "string" ? raw.name : undefined;
}

export function normalizeModelDiscovery(config: ProviderConfig, payload: unknown, capturedAt = new Date().toISOString()): ProviderModel[] {
  return extractRawModels(config.provider, payload)
    .map((raw): ProviderModel | null => {
      const id = modelId(config.provider, raw);
      if (!id) return null;
      const normalized =
        config.provider === "openrouter"
          ? normalizeOpenRouter(raw, capturedAt)
          : config.provider === "google"
            ? normalizeGoogle(raw, capturedAt)
            : config.provider === "ollama_cloud"
              ? normalizeOllamaCloud(capturedAt,id,raw)
              : normalizeCompatible(config, raw, capturedAt);
      const displayName =
        (typeof raw.displayName === "string" && raw.displayName) ||
        (typeof raw.display_name === "string" && raw.display_name) ||
        (typeof raw.name === "string" && raw.name) ||
        id;
      return {
        providerConfigId: config.id,
        provider: config.provider,
        modelId: id,
        displayName,
        route: `${config.provider}:${id}`,
        capabilities: {
          ...(config.provider === "openai" ? openAiCapabilities(id, normalized.capabilities) : config.provider === "deepseek" ? deepSeekDirectCapabilities(id, normalized.capabilities) : normalized.capabilities),
          ...(config.provider === "zai" ? { supportsStreaming: isKnownZaiModel(id) } : {}),
          reasoning: applyModelReasoningRegistry(config.provider, id, normalized.capabilities.reasoning),
        },
        pricing: normalized.pricing,
        recommended: isRecommendedModel(id, displayName),
        rawMetadata: raw,
        refreshedAt: capturedAt,
      };
    })
    .filter((item): item is ProviderModel => item !== null)
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

export function resolveGenerationSettings(
  capabilities: ModelCapabilities,
  requested: GenerationSettings,
  context?: { provider?: ProviderKind },
): EffectiveGenerationSettings {
  if (context?.provider === "openai") checkOpenAi(capabilities.reasoning.registryModelId, requested);
  if (context?.provider === "deepseek") {
    assertDeepSeekDirectSettings(capabilities.reasoning.registryModelId, requested);
  }
  const effective: GenerationSettings = {};
  const omitted: EffectiveGenerationSettings["omitted"] = [];
  let reasoningResolution: EffectiveGenerationSettings["reasoningResolution"];

  const compatibility = requested.customCompatibilityProfile;
  if (compatibility !== undefined) {
    if (context?.provider !== "custom_openai") throw new Error("Custom compatibility profile is only valid for Custom OpenAI-compatible routes.");
    if (compatibility !== "generic" && compatibility !== "llama_cpp") throw new Error("Invalid Custom OpenAI compatibility profile.");
    effective.customCompatibilityProfile = compatibility;
  }
  if (compatibility === "llama_cpp" && (requested.reasoningEffort !== undefined || requested.reasoningMaxTokens !== undefined)) {
    throw new Error("llama.cpp supports the Custom reasoning Auto/On/Off switch; reasoning effort and reasoning token budgets are not supported by this dialect.");
  }

  const customReasoningMode = context?.provider === "custom_openai" ? requested.customReasoningMode : undefined;
  if (requested.customReasoningMode !== undefined && context?.provider !== "custom_openai") {
    throw new Error("Custom reasoning override is only valid for Custom OpenAI-compatible routes.");
  }

  const suppressReasoningControls = customReasoningMode === "on" || customReasoningMode === "off";

  if (!suppressReasoningControls && requested.reasoningMaxTokens !== undefined) {
    if (capabilities.reasoning.supportsMaxTokens === true && requested.reasoningMaxTokens > 0) {
      effective.reasoningMaxTokens = Math.floor(requested.reasoningMaxTokens);
    } else {
      omitted.push("reasoningMaxTokens");
    }
  }

  if (!suppressReasoningControls && requested.reasoningEffort !== undefined) {
    if (effective.reasoningMaxTokens !== undefined) {
      omitted.push("reasoningEffort");
    } else {
      const effort = context?.provider === "zai"
        ? canonicalZaiReasoningEffort(capabilities.reasoning.registryModelId, requested.reasoningEffort)
        : requested.reasoningEffort;
      if (capabilities.reasoning.supported && capabilities.reasoning.efforts.includes(effort)) {
        effective.reasoningEffort = effort;
        const option = findReasoningOption(capabilities.reasoning, effort);
        reasoningResolution = {
          selected: effort,
          label: option?.label ?? effort.toUpperCase(),
          verification: option?.verification ?? (capabilities.reasoning.confidence === "verified" ? "registry" : "provider_metadata"),
          transport: option?.transport ?? { kind: "effort", value: effort },
        };
      } else {
        omitted.push("reasoningEffort");
      }
    }
  }

  if (customReasoningMode !== undefined) effective.customReasoningMode = customReasoningMode;

  const customTemperatureMode = context?.provider === "custom_openai" ? requested.customTemperatureMode : undefined;
  if (requested.customTemperatureMode !== undefined && context?.provider !== "custom_openai") {
    throw new Error("Custom temperature override is only valid for Custom OpenAI-compatible routes.");
  }
  if (customTemperatureMode === "manual" && requested.temperature === undefined) {
    throw new RangeError("Manual Custom temperature requires a finite temperature value.");
  }
  if (requested.temperature !== undefined) {
    if (customTemperatureMode === "provider_default") {
      // An explicit Custom provider-default intent suppresses any stale temperature value.
    } else if (customTemperatureMode === "manual") {
      if (!Number.isFinite(requested.temperature)) throw new RangeError("temperature must be a finite number.");
      effective.temperature = requested.temperature;
    } else {
      const { temperature } = capabilities;
      const inRange =
        (temperature.min === undefined || requested.temperature >= temperature.min) &&
        (temperature.max === undefined || requested.temperature <= temperature.max);
      if (temperature.supported && inRange) effective.temperature = requested.temperature;
      else omitted.push("temperature");
    }
  }

  if (requested.topP !== undefined) {
    if (!Number.isFinite(requested.topP) || requested.topP < 0 || requested.topP > 1) {
      throw new RangeError("topP must be a finite number between 0 and 1.");
    }
    if (context?.provider === "zai" && (!isKnownZaiModel(capabilities.reasoning.registryModelId) || requested.topP < ZAI_TOP_P_MIN)) {
      omitted.push("topP");
    } else {
      effective.topP = requested.topP;
    }
  }

  if (requested.topK !== undefined) {
    if (!Number.isSafeInteger(requested.topK) || requested.topK < 0) {
      throw new RangeError("topK must be a non-negative safe integer.");
    }
    if (context?.provider === "zai" || context?.provider === "deepseek") omitted.push("topK");
    else effective.topK = requested.topK;
  }

  if (requested.seed !== undefined) {
    if (!Number.isSafeInteger(requested.seed) || requested.seed < 0) {
      throw new RangeError("seed must be a non-negative safe integer.");
    }
    if (context?.provider === "zai" || context?.provider === "deepseek") omitted.push("seed");
    else effective.seed = requested.seed;
  }

  if (requested.maxOutputTokens !== undefined) {
    if (requested.maxOutputTokens > 0 && (!capabilities.maxOutputTokens || requested.maxOutputTokens <= capabilities.maxOutputTokens)) {
      effective.maxOutputTokens = Math.floor(requested.maxOutputTokens);
    } else {
      omitted.push("maxOutputTokens");
    }
  }

  return { requested: { ...requested }, effective, omitted, ...(reasoningResolution ? { reasoningResolution } : {}) };
}
