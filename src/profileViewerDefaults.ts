import { supportsAdditionalSamplingProvider } from "./providers/openRouterSamplingSettings";
import { canonicalZaiReasoningEffort } from "./providers/zaiDirectReasoning";
import { resolveGenerationSettings } from "./providers/capabilities";
import type { GenerationSettings, ProviderModel, ReasoningEffort } from "./providers/types";
import type { InterfaceLanguage, Profile, ViewerSystemPromptSnapshot } from "./types";
import { buildEffectiveViewerPrompt, buildLegacyEffectiveViewerPrompt, FACTORY_PROMPT_VERSION, factoryViewerEditablePrompt } from "./resources/systemPrompts";

export const DEFAULT_VIEWER_TEMPERATURE = 0.9;
export const MAX_PROFILE_SYSTEM_PROMPT_LENGTH = 100_000;

export function defaultTemperatureForModel(model: ProviderModel | null): number | undefined {
  if (!model?.capabilities.temperature.supported || model.provider === "deepseek" || model.provider === "openai") return undefined;
  const { min, max } = model.capabilities.temperature;
  return Math.min(max ?? DEFAULT_VIEWER_TEMPERATURE, Math.max(min ?? DEFAULT_VIEWER_TEMPERATURE, DEFAULT_VIEWER_TEMPERATURE));
}

export function reasoningEffortForModel(
  model: ProviderModel | null,
  effort?: ReasoningEffort,
): ReasoningEffort | undefined {
  if (!model || !effort || !model.capabilities.reasoning.supported) return undefined;
  if (model.provider === "zai") effort = canonicalZaiReasoningEffort(model.modelId, effort);
  if (model.capabilities.reasoning.mandatory && effort === "none") return undefined;
  return model.capabilities.reasoning.efforts.includes(effort) ? effort : undefined;
}

export function profileGenerationDefaults(
  profile: Profile | null,
  model: ProviderModel | null,
): GenerationSettings {
  if (!model) return {};
  const useCalibratedPair = profile?.defaultViewerModelId === model.modelId
    && (!profile.credentialProvider || profile.credentialProvider === model.provider);
  const customTemperatureMode = model.provider === "custom_openai" && useCalibratedPair
    ? profile?.defaultViewerCustomTemperatureMode
    : undefined;
  const customReasoningMode = model.provider === "custom_openai" && useCalibratedPair
    ? profile?.defaultViewerCustomReasoningMode
    : undefined;
  const requested: GenerationSettings = {
    ...(customTemperatureMode ? { customTemperatureMode } : {}),
    ...(customReasoningMode ? { customReasoningMode } : {}),
    ...(useCalibratedPair && profile?.defaultViewerReasoningEffort &&
      (model.provider === "openai" || model.provider === "deepseek" || reasoningEffortForModel(model, profile.defaultViewerReasoningEffort))
      ? { reasoningEffort: profile.defaultViewerReasoningEffort }
      : {}),
    ...(model.provider === "custom_openai" && useCalibratedPair && profile?.defaultViewerCustomTemperatureMode === "provider_default"
      ? {}
      : model.provider === "custom_openai" && useCalibratedPair && profile?.defaultViewerCustomTemperatureMode === "manual"
        ? (profile.defaultViewerTemperature !== undefined ? { temperature: profile.defaultViewerTemperature } : {})
        : model.provider === "deepseek" || model.provider === "openai"
          ? (useCalibratedPair && profile?.defaultViewerTemperature !== undefined
              ? { temperature: profile.defaultViewerTemperature } : {})
          : model.capabilities.temperature.supported
          ? {
              temperature:
                useCalibratedPair && profile?.defaultViewerTemperature !== undefined
                  ? profile.defaultViewerTemperature
                  : defaultTemperatureForModel(model),
            }
          : {}),
    ...(supportsAdditionalSamplingProvider(model.provider) && !(profile?.credentialProvider === "openai" && model.provider !== "openai") && profile?.defaultViewerOpenRouterSampling?.enabled === true
      && (model.provider !== "openai" || (profile.credentialProvider === "openai" && useCalibratedPair && profile.defaultViewerOpenRouterSampling.seed === undefined && profile.defaultViewerOpenRouterSampling.topK === undefined))
      ? {
          ...(profile.defaultViewerOpenRouterSampling.topP !== undefined ? { topP: profile.defaultViewerOpenRouterSampling.topP } : {}),
          ...(profile.defaultViewerOpenRouterSampling.topK !== undefined ? { topK: profile.defaultViewerOpenRouterSampling.topK } : {}),
          ...(profile.defaultViewerOpenRouterSampling.seed !== undefined ? { seed: profile.defaultViewerOpenRouterSampling.seed } : {}),
        }
      : {}),
  };
  // Never erase stored DeepSeek or OpenAI intent merely because the refreshed model list
  // no longer supports it. An old effort (e.g. medium), legacy alias or manual
  // temperature must fail closed at preflight rather than becoming Auto/ON.
  // Other providers retain their existing capability-filtered defaults.
  let effective: GenerationSettings;
  try {
    effective = resolveGenerationSettings(model.capabilities, requested, { provider: model.provider }).effective;
  } catch (error) {
    if (model.provider !== "deepseek" && model.provider !== "openai") throw error;
    effective = requested;
  }
  return {
    ...effective,
    ...(customTemperatureMode ? { customTemperatureMode } : {}),
    ...(customReasoningMode ? { customReasoningMode } : {}),
  };
}

export function normalizeProfileSystemPrompt(value: string): string | undefined {
  const content = value.trim();
  if (!content) return undefined;
  if (content.length > MAX_PROFILE_SYSTEM_PROMPT_LENGTH) {
    throw new RangeError(`Viewer System Prompt must not exceed ${MAX_PROFILE_SYSTEM_PROMPT_LENGTH.toLocaleString()} characters.`);
  }
  return content;
}

export async function profileSystemPromptSnapshot(
  profile: Profile | null,
  language: InterfaceLanguage = "en",
): Promise<ViewerSystemPromptSnapshot | undefined> {
  if (!profile) return undefined;
  const storedEditable = normalizeProfileSystemPrompt(profile.defaultViewerSystemPrompt ?? "");
  const isBundledFactoryEditable = storedEditable === factoryViewerEditablePrompt("pl")
    || storedEditable === factoryViewerEditablePrompt("en");
  const editable = !storedEditable || isBundledFactoryEditable
    ? factoryViewerEditablePrompt(language)
    : storedEditable;
  const content = profile.cleanStart ? buildEffectiveViewerPrompt(language, "", false) : buildLegacyEffectiveViewerPrompt(language, editable);
  return {
    id: `profile_viewer_prompt_${profile.id}`,
    version: `${FACTORY_PROMPT_VERSION}:${profile.updatedAt}`,
    ...(profile.cleanStart ? { baseVocabularyEnabled: false as const } : {}),
    content,
    contentSha256: await sha256Text(content),
  };
}

export async function customSystemPromptSnapshot(
  editableInput: string,
  id: string,
  language: InterfaceLanguage = "en",
): Promise<ViewerSystemPromptSnapshot | undefined> {
  const editable = normalizeProfileSystemPrompt(editableInput);
  if (!editable) return undefined;
  const content = buildLegacyEffectiveViewerPrompt(language, editable);
  return { id, version: "1", content, contentSha256: await sha256Text(content) };
}

async function sha256Text(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
}
