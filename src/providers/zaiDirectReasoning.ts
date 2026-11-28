import registry from "../resources/zaiDirectReasoning.json";
import type { ReasoningCapability, ReasoningEffort, ReasoningOption } from "./types";

interface ZaiReasoningContract {
  models: string[];
  mode: "toggle" | "effort";
  mandatory: boolean;
  options: ReasoningEffort[];
}

const contracts = registry as ZaiReasoningContract[];

export function zaiDirectReasoningCapability(modelId: string, discovered: ReasoningCapability): ReasoningCapability {
  const contract = contracts.find(({ models }) => models.includes(modelId));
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
