import type { GenerationSettings, ModelCapabilities, ReasoningCapability, ReasoningEffort, ReasoningOption } from "./types";

// DeepSeek Chat Completions, verified against the direct API on 2026-12-07.
// This is intentionally NOT used for DeepSeek models routed via OpenRouter.
export type DeepSeekDirectModel = "deepseek-flash" | "deepseek-v4-pro";
export const DEEPSEEK_DIRECT_VERSION = "direct-deepseek-2026-12-07";
export function isKnownDeepSeekDirectModel(id: string | undefined): id is DeepSeekDirectModel {
  return id === "deepseek-flash" || id === "deepseek-v4-pro";
}

export function deepSeekDirectReasoning(modelId: string, discovered: ReasoningCapability): ReasoningCapability {
  if (!isKnownDeepSeekDirectModel(modelId)) {
    // Never reinterpret old aliases or guess capabilities of new IDs.
    return { ...discovered, supported: false, efforts: [], options: [], registryStatus: "unknown" };
  }
  const efforts: ReasoningEffort[] = ["none", "low", "high", "max"];
  const options: ReasoningOption[] = efforts.map((value) => ({
    value, label: value === "none" ? "NONE / OFF" : value.toUpperCase(),
    verification: "registry",
    transport: value === "none" ? { kind: "enabled_boolean", value: "false" } : { kind: "effort", value },
  }));
  return {
    ...discovered, supported: true, efforts, options, mandatory: false,
    defaultEffort: "high", confidence: "verified", registryStatus: "known",
    registryModelId: modelId, registryVersion: DEEPSEEK_DIRECT_VERSION,
    verificationSource: "https://api-docs.deepseek.com/guides/thinking_mode/",
    supportsMaxTokens: false,
  };
}

export function deepSeekDirectCapabilities(modelId: string, base: ModelCapabilities): ModelCapabilities {
  const known = isKnownDeepSeekDirectModel(modelId);
  return {
    ...base,
    ...(known ? {
      contextTokens: base.contextTokens ?? 1_048_576,
      maxOutputTokens: base.maxOutputTokens ?? 393_216,
      supportsStreaming: true,
      supportsVision: modelId === "deepseek-flash",
      inputModalities: modelId === "deepseek-flash" ? ["text", "image"] : ["text"],
      temperature: { supported: true, min: 0, max: 2, confidence: "verified" as const },
      supportedParameters: ["thinking", "reasoning_effort", "temperature", "top_p", "max_tokens", "stream"],
    } : {
      // Unknown model IDs retain discovery metadata but no invented manual controls.
      temperature: { supported: false, confidence: "unknown" as const },
      supportedParameters: [],
    }),
    reasoning: deepSeekDirectReasoning(modelId, base.reasoning),
  };
}

/** Strict fail-closed contract. Never silently omit or clamp an explicit user choice. */
export function assertDeepSeekDirectSettings(modelId: string | undefined, requested: GenerationSettings): void {
  const known = isKnownDeepSeekDirectModel(modelId);
  if (requested.topK !== undefined || requested.seed !== undefined) {
    throw new Error("DeepSeek direct Chat Completions does not support manual top_k or seed. Set these to Auto.");
  }
  if (requested.reasoningMaxTokens !== undefined) {
    throw new Error("DeepSeek direct has no separate reasoning token budget. Use the existing total output limit.");
  }
  if (requested.reasoningEffort !== undefined && !(["none", "low", "high", "max"] as string[]).includes(requested.reasoningEffort)) {
    throw new Error("DeepSeek direct accepts only reasoning OFF, LOW, HIGH or MAX. Change the saved setting explicitly.");
  }
  if (!known) {
    if (requested.reasoningEffort !== undefined || requested.temperature !== undefined || requested.topP !== undefined) {
      throw new Error("DeepSeek direct model ID is not verified for manual reasoning or sampling. Refresh models or set the controls to Auto.");
    }
    return;
  }
  const thinking = requested.reasoningEffort !== "none"; // Auto is ON/high at the provider.
  if (requested.temperature !== undefined) {
    if (!Number.isFinite(requested.temperature) || requested.temperature < 0 || requested.temperature > 2) {
      throw new RangeError("DeepSeek temperature must be between 0 and 2.");
    }
    if (thinking) throw new Error("DeepSeek thinking mode ignores temperature. Set Temperature to Auto or select reasoning OFF.");
  }
  if (requested.topP !== undefined) {
    if (!Number.isFinite(requested.topP) || requested.topP <= 0 || requested.topP > 1) {
      throw new RangeError("DeepSeek top_p must be above 0 and at most 1.");
    }
    if (modelId === "deepseek-flash" && !thinking) {
      throw new Error("DeepSeek Flash ignores top_p with reasoning OFF. Set Top P to Auto or select reasoning ON.");
    }
    if (modelId === "deepseek-flash" && requested.topP < 0.95) {
      throw new RangeError("DeepSeek Flash with thinking enabled clamps top_p below 0.95. Choose 0.95–1.0 or Auto.");
    }
    if (modelId === "deepseek-v4-pro" && thinking) {
      throw new Error("DeepSeek V4 Pro ignores top_p in thinking mode. Set Top P to Auto or select reasoning OFF.");
    }
  }
}
