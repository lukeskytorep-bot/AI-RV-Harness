import models from "../resources/openaiDirect.json";
import type { GenerationSettings, ModelCapabilities, ReasoningCapability, ReasoningEffort } from "./types";

// Exact Chat Completions IDs only. Responses has a different effort matrix.
export function openAiModel(id?: string) {
  return id && Object.hasOwn(models,id) ? models[id as keyof typeof models] : undefined;
}

export function allowSampling(id?: string, effort?: string) {
  const mode = openAiModel(id)?.sampling;
  return mode === "always" || (mode === "none" && (!effort || effort === "none"));
}

export function openAiReasoning(id: string, base: ReasoningCapability): ReasoningCapability {
  const m = openAiModel(id);
  const efforts = (m?.efforts ?? []) as ReasoningEffort[];
  return { ...base, registryModelId: id, registryStatus: m ? "known" : "unknown",
    registryVersion: "openai-chat-2026-12", supported: !!efforts.length, efforts,
    mandatory: !!efforts.length && !efforts.includes("none"), supportsMaxTokens: false,
    confidence: m ? "verified" : "unknown",
    options: efforts.map(value => ({ value, label: value.toUpperCase(), verification: "registry",
      transport: {kind:"effort",value} })),
  };
}

export function openAiCapabilities(id: string, base: ModelCapabilities): ModelCapabilities {
  const m = openAiModel(id);
  const sample = allowSampling(id);
  return { ...base, supportsStreaming: !!m,
    ...(m ? {contextTokens:m.context,maxOutputTokens:m.output} : {}),
    temperature: {supported:sample, min:0, max:2, confidence:m ? "verified":"unknown"},
    supportedParameters: ["max_completion_tokens", ...(m ? ["stream"] : []),
      ...(m?.efforts.length ? ["reasoning_effort"] : []), ...(sample ? ["temperature","top_p"] : [])],
  };
}

export function checkOpenAi(id: string | undefined, settings: GenerationSettings) {
  const {reasoningEffort, reasoningMaxTokens, topP, temperature, seed, topK} = settings;
  const m = openAiModel(id);
  if (seed !== undefined || topK !== undefined || reasoningMaxTokens !== undefined)
    throw new Error("OpenAI Chat Completions: reset seed, top_k and reasoning budget to Auto.");
  if (reasoningEffort !== undefined && !m?.efforts.includes(reasoningEffort))
    throw new Error("OpenAI Chat Completions: unsupported reasoning effort. Choose Auto.");
  if ((topP !== undefined || temperature !== undefined) && !allowSampling(id, reasoningEffort))
    throw new Error("OpenAI Chat Completions: set temperature and top_p to Auto for this model and effort.");
  if (temperature !== undefined && (!Number.isFinite(temperature) || temperature < 0 || temperature > 2))
    throw new RangeError("OpenAI temperature must be between 0 and 2.");
}
