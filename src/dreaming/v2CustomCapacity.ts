import { ANALYTICAL_CONTEXT_SAFETY_TOKENS } from "../providers/outputRecovery";
import type { ModelCapabilities } from "../providers/types";

// A practical, not guaranteed ceiling for compatible servers which omit max_output_tokens.
// A known provider limit always wins. The policy is frozen in the V2 snapshot budgets.
export const DREAMING_CUSTOM_UNKNOWN_OUTPUT_CEILING = 16_384;
export const DREAMING_CUSTOM_CAPACITY_POLICY = "custom_advisory_v1" as const;

function positiveLimit(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function customDreamingOutputCeiling(capabilities: ModelCapabilities): number {
  return positiveLimit(capabilities.maxOutputTokens) ?? DREAMING_CUSTOM_UNKNOWN_OUTPUT_CEILING;
}

export function customDreamingExplicitlyNonText(capabilities: ModelCapabilities): boolean {
  const inputs = Array.isArray(capabilities.inputModalities) ? capabilities.inputModalities : [];
  const outputs = Array.isArray(capabilities.outputModalities) ? capabilities.outputModalities : [];
  return (inputs.length > 0 && !inputs.includes("text")) || (outputs.length > 0 && !outputs.includes("text"));
}

/** A speculative maximum-size retry may be warned about; a known impossible ACTUAL request must not be sent. */
export function assessCustomDreamingCapacity(capabilities: ModelCapabilities, inputTokens: number, outputTokens: number) {
  const requiredContext = inputTokens + outputTokens + ANALYTICAL_CONTEXT_SAFETY_TOKENS;
  const knownContext = positiveLimit(capabilities.contextTokens);
  const knownOutput = positiveLimit(capabilities.maxOutputTokens);
  const knownIncompatible = customDreamingExplicitlyNonText(capabilities)
    || (knownContext !== undefined && requiredContext > knownContext)
    || (knownOutput !== undefined && outputTokens > knownOutput);
  const confirmed = !knownIncompatible && knownContext !== undefined && knownOutput !== undefined
    && Array.isArray(capabilities.inputModalities) && capabilities.inputModalities.includes("text")
    && Array.isArray(capabilities.outputModalities) && capabilities.outputModalities.includes("text")
    && (capabilities.source === "provider" || capabilities.source === "compatibility");
  return { allowed: !knownIncompatible, confirmed, requiredContext, knownContext, knownOutput };
}
