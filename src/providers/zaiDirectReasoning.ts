import registry from "../resources/zaiDirectReasoning.json";
import type { ReasoningCapability, ReasoningEffort, ReasoningOption } from "./types";

interface ZaiReasoningContract {
  models: string[];
  mode: "toggle" | "effort";
  mandatory: boolean;
  options: ReasoningEffort[];
  legacyEfforts: Partial<Record<ReasoningEffort, ReasoningEffort>>;
}

const contracts = registry as ZaiReasoningContract[];

export const ZAI_TOP_P_MIN = 0.01;

function zaiContract(modelId: string | undefined): ZaiReasoningContract | undefined {
  return contracts.find(({ models }) => modelId !== undefined && models.includes(modelId));
}

export function isKnownZaiModel(modelId: string | undefined): boolean {
  return Boolean(zaiContract(modelId));
}

export function canonicalZaiReasoningEffort(modelId: string | undefined, effort: ReasoningEffort): ReasoningEffort {
  return zaiContract(modelId)?.legacyEfforts[effort] ?? effort;
}

export function supportsZaiPreservedThinking(modelId: string): boolean {
  return modelId !== "glm-4.6" && isKnownZaiModel(modelId);
}

export function isSupportedZaiReasoningEffort(modelId: string, effort: ReasoningEffort): boolean {
  return zaiContract(modelId)?.options.includes(canonicalZaiReasoningEffort(modelId, effort)) ?? false;
}

export function zaiDirectReasoningCapability(modelId: string, discovered: ReasoningCapability): ReasoningCapability {
  const contract = zaiContract(modelId);
  if (!contract) {
    return {
      supported: discovered.supported,
      efforts: [],
      options: [],
      confidence: "unknown",
      registryStatus: "unknown",
    };
  }

  const options = contract.options.map((effort): ReasoningOption => {
    const toggle = effort === "none" || contract.mode === "toggle";
    return {
      value: effort,
      label: toggle ? (effort === "none" ? "NONE / OFF" : "ENABLED / ON") : effort.toUpperCase(),
      verification: "registry",
      transport: toggle
        ? { kind: "enabled_boolean", value: String(effort !== "none") }
        : { kind: "effort", value: effort },
    };
  });

  return {
    supported: true,
    efforts: [...contract.options],
    options,
    mandatory: contract.mandatory,
    confidence: "verified",
    registryStatus: "known",
    registryModelId: modelId,
    registryVersion: "zai-direct-v1",
    verificationSource: "https://docs.z.ai/api-reference/llm/chat-completion",
  };
}
