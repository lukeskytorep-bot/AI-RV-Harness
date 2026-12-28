import { checkOpenAi, openAiModel } from "../providers/openaiDirect";
import { assertDeepSeekDirectSettings, isKnownDeepSeekDirectModel } from "../providers/deepseekDirect";
import { isKnownZaiModel, ZAI_TOP_P_MIN } from "../providers/zaiDirectReasoning";
import { validateOpenRouterAdditionalSamplingSettings } from "../providers/openRouterSamplingSettings";
import type { GenerationSettings, ProviderModel } from "../providers/types";
import type { Profile } from "../types";
import type { ResearchSamplingConditionValues } from "./types";

export type ResearchSamplingParameter = "topP" | "topK" | "seed";
export type ResearchSamplingCapabilityState = "supported" | "unsupported" | "unknown";

export interface ResearchSamplingProfileSnapshot {
  source: "profile";
  profileId: string;
  topP?: number;
  topK?: number;
  seed?: number;
}

const WIRE_NAME: Record<ResearchSamplingParameter, "top_p" | "top_k" | "seed"> = {
  topP: "top_p",
  topK: "top_k",
  seed: "seed",
};

function rawSupportedParameters(model: ProviderModel): string[] | null {
  const raw = model.rawMetadata.supported_parameters;
  return Array.isArray(raw) && raw.every((item) => typeof item === "string") ? raw as string[] : null;
}

export function researchSamplingCapabilityState(
  model: ProviderModel,
  parameter: ResearchSamplingParameter,
): ResearchSamplingCapabilityState {
  if (model.provider === "openai") return parameter === "topP" && ["always","none"].includes(openAiModel(model.modelId)?.sampling ?? "") ? "supported" : "unsupported";
  if (model.provider === "deepseek") return parameter !== "topP" ? "unsupported" : isKnownDeepSeekDirectModel(model.modelId) ? "supported" : "unknown";
  if (model.provider === "zai") return parameter === "topP"
    ? (isKnownZaiModel(model.modelId) ? "supported" : "unknown")
    : "unsupported";
  if (model.provider === "custom_openai" || model.provider === "mistral" || model.provider === "blackbox" || model.provider === "ollama_cloud") return "supported";
  if (model.provider !== "openrouter") return "unsupported";
  const wireName = WIRE_NAME[parameter];
  if (model.capabilities.supportedParameters.includes(wireName)) return "supported";
  return rawSupportedParameters(model) ? "unsupported" : "unknown";
}

/**
 * Reads the user's stored OpenRouter/Custom sampling intent without passing through
 * capability resolution. Disabled/all-Auto profiles intentionally return an
 * empty GenerationSettings object. Zero remains a manual value.
 */
export function researchSamplingFromProfile(profile: Profile | null, provider: ProviderModel["provider"] | undefined): {
  requested: GenerationSettings;
  snapshot: ResearchSamplingProfileSnapshot;
} {
  const snapshot: ResearchSamplingProfileSnapshot = { source: "profile", profileId: profile?.id ?? "" };
  const stored = profile?.defaultViewerOpenRouterSampling;
  // A legacy profile can retain settings from a different provider.
  if (provider === "openai" && (profile?.credentialProvider !== "openai" || stored?.seed !== undefined || stored?.topK !== undefined)) return { requested: {}, snapshot };
  if (!stored || (provider !== "openrouter" && provider !== "custom_openai" && provider !== "mistral" && provider !== "blackbox" && provider !== "ollama_cloud" && provider !== "zai" && provider !== "openai" && provider !== "deepseek")) return { requested: {}, snapshot };
  const validated = validateOpenRouterAdditionalSamplingSettings(stored);
  if (!validated.enabled) return { requested: {}, snapshot };
  const requested: GenerationSettings = {
    ...(validated.topP !== undefined ? { topP: validated.topP } : {}),
    ...(provider !== "zai" && provider !== "openai" && provider !== "deepseek" && validated.topK !== undefined ? { topK: validated.topK } : {}),
    ...(provider !== "zai" && provider !== "openai" && provider !== "deepseek" && validated.seed !== undefined ? { seed: validated.seed } : {}),
  };
  return {
    requested,
    snapshot: {
      ...snapshot,
      ...(validated.topP !== undefined ? { topP: validated.topP } : {}),
      ...(provider !== "zai" && validated.topK !== undefined ? { topK: validated.topK } : {}),
      ...(provider !== "zai" && validated.seed !== undefined ? { seed: validated.seed } : {}),
    },
  };
}

export function assertResearchSamplingSupported(
  requested: GenerationSettings,
  models: ProviderModel[],
): void {
  const parameters = (["topP", "topK", "seed"] as const).filter((key) => requested[key] !== undefined);
  if (!parameters.length) return;
  if (!models.length) throw new Error("Research sampling cannot be verified because no Viewer route is selected.");
  for (const model of models) {
    for (const parameter of parameters) {
      if (model.provider === "zai" && parameter === "topP" && (requested.topP! < ZAI_TOP_P_MIN || requested.topP! > 1)) {
        throw new Error("Z.AI top_p must be between 0.01 and 1 before Experiment Lock.");
      }
      if (model.provider === "openai") checkOpenAi(model.modelId, requested);
      if (model.provider === "deepseek") {
        assertDeepSeekDirectSettings(model.modelId, requested);
      }
      const state = researchSamplingCapabilityState(model, parameter);
      if (state !== "supported") {
        const wireName = WIRE_NAME[parameter];
        throw new Error(`Research sampling ${wireName} is ${state} for Viewer route ${model.route}. Set it to Auto or use a route that confirms support before Experiment Lock.`);
      }
    }
  }
}

export function researchRequestedSamplingValue(
  requested: GenerationSettings | undefined,
  samplingValues: ResearchSamplingConditionValues | undefined,
  parameter: ResearchSamplingParameter,
): number | undefined {
  return requested?.[parameter] ?? samplingValues?.[parameter];
}

export function researchSamplingSignature(settings: GenerationSettings): string {
  return JSON.stringify({
    topP: settings.topP ?? null,
    topK: settings.topK ?? null,
    seed: settings.seed ?? null,
  });
}
