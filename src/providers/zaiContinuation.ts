import { replayFingerprintsCompatible, validateProviderContinuationState, type ProviderContinuationState } from "./continuationContract";
import type { ProviderChatResponse, ProviderConfig } from "./types";
import { supportsZaiPreservedThinking } from "./zaiDirectReasoning";

export const ZAI_DIRECT_ENDPOINT = "https://api.z.ai/api/paas/v4";

export function zaiContinuationFingerprint(config: ProviderConfig, modelId: string, endpoint: string) {
  if (config.provider !== "zai" || endpoint !== ZAI_DIRECT_ENDPOINT || !supportsZaiPreservedThinking(modelId)) return undefined;
  return {
    transport: "zai-direct",
    normalizedEndpoint: endpoint,
    providerConfigId: config.id,
    credentialId: config.credentialId,
    requestedModelId: modelId,
    stateFormat: "zai-reasoning-content",
    stateFormatVersion: 1,
  } as const;
}

export function captureZaiContinuation(input: {
  config: ProviderConfig;
  modelId: string;
  endpoint: string;
  response: ProviderChatResponse;
}) {
  const { response } = input;
  if (response.finishReason !== "stop" || response.reasoningSource !== "zai_reasoning_content" || !response.reasoningContent?.trim()) return {};
  const replayFingerprint = zaiContinuationFingerprint(input.config, input.modelId, input.endpoint);
  if (!replayFingerprint) return {};
  if (response.zaiReasoningVisibleContent !== undefined && response.zaiReasoningVisibleContent !== response.content) {
    return { issue: { code: "incompatible_replay" as const, message: "Z.AI preserved reasoning does not match the accepted assistant text." } };
  }
  const checked = validateProviderContinuationState({
    schemaVersion: 1,
    transport: "zai-direct",
    format: "zai-reasoning-content",
    replayFingerprint,
    reasoningContent: response.reasoningContent,
    visibleContent: response.content,
  });
  return checked.ok ? { state: checked.value } : { issue: { code: checked.code, message: checked.message } };
}

export function validateZaiReplay(input: {
  state: ProviderContinuationState;
  config: ProviderConfig;
  modelId: string;
  endpoint: string;
  visibleContent: string;
}) {
  const checked = validateProviderContinuationState(input.state);
  if (!checked.ok) return { ok: false as const, issue: { code: checked.code, message: checked.message } };
  const fingerprint = zaiContinuationFingerprint(input.config, input.modelId, input.endpoint);
  if (checked.value.transport !== "zai-direct" || !fingerprint
    || !replayFingerprintsCompatible(checked.value.replayFingerprint, fingerprint)
    || checked.value.visibleContent !== input.visibleContent) {
    return { ok: false as const, issue: { code: "incompatible_replay" as const, message: "Z.AI preserved reasoning does not match the active route or assistant message." } };
  }
  return { ok: true as const, state: checked.value };
}
