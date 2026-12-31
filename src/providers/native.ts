import { registerAutomaticEndpoint } from "../application/automaticRun";
import { assertDeepSeekDirectSettings } from "./deepseekDirect";
import { canonicalZaiReasoningEffort, isKnownZaiModel, isSupportedZaiReasoningEffort, ZAI_TOP_P_MIN } from "./zaiDirectReasoning";
import { nativeWorkflowBinding, providerAbortFromSignal } from "../application/abortOwnership";
import { parseProviderFinalCandidate } from "./finalCandidate";
import { parseProviderResponseEvidence } from "./responseEvidence";
import { Channel, invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../storage";
import { normalizeModelDiscovery } from "./capabilities";
import type { EffectiveRequestEnvelope } from "./effectiveRequestEnvelope";
import { detailedProviderDiagnosticsEnabled, recordProviderDebug } from "./debug";
import { normalizeProviderCallError, ProviderCallError } from "./providerError";
import type {
  EffectiveGenerationSettings,
  ProviderChatResponse,
  ProviderConfig,
  ProviderKind,
  ProviderMessage,
  ProviderModel,
  ProviderStreamEvent,
  OpenRouterProviderRouting,
} from "./types";
import type { ProviderTimeoutPolicy } from "./streamingPolicy";

type NativeChatResponse = {
  final_candidate?: unknown;
  response_evidence?: unknown;
  content: string;
  reasoning_content?: string | null;
  reasoning_details?: unknown[] | null;
  reasoning_source?: string | null;
  finish_reason?: string | null;
  actual_model?: string | null;
  usage?: {
    native_metrics?: import("./types").ProviderUsage["nativeMetrics"];
    input_tokens?: number | null;
    output_tokens?: number | null;
    reasoning_tokens?: number | null;
    total_tokens?: number | null;
    cost_usd?: number | null;
  };
  provider_request_id?: string | null;
  actual_provider?: string | null;
  continuation_diagnostics?: {
    raw_sse_events: number;
    received_reasoning_detail_items: number;
    logical_reasoning_blocks: number;
    reasoning_details_present: boolean;
  } | null;
  debug_payload?: {
    endpoint: string;
    request: unknown;
    response: unknown;
  } | null;
};

function requireDesktop(): void {
  if (!isTauriRuntime()) throw new Error("Provider operations require the desktop runtime.");
}

export async function storeCredentialSecret(
  credentialId: string,
  secret: string,
  provider: ProviderKind,
  baseUrl?: string,
): Promise<void> {
  requireDesktop();
  await invoke("store_credential", { credentialId, secret, provider, baseUrl });
}

export async function rebindCredentialSecret(
  credentialId: string,
  secret: string,
  provider: ProviderKind,
  baseUrl?: string,
): Promise<void> {
  requireDesktop();
  await invoke("rebind_credential", { credentialId, secret, provider, baseUrl });
}

export async function deleteCredentialSecret(credentialId: string): Promise<void> {
  requireDesktop();
  await invoke("delete_credential", { credentialId });
}

export async function hasCredentialSecret(credentialId: string): Promise<boolean> {
  requireDesktop();
  return invoke<boolean>("has_credential", { credentialId });
}

export async function credentialIdentityFingerprint(credentialId: string): Promise<string> {
  requireDesktop();
  return invoke<string>("credential_identity_fingerprint", { credentialId });
}


export async function providerBindingEndpoint(config: ProviderConfig): Promise<string> {
  requireDesktop();
  return invoke<string>("provider_binding_endpoint", { provider: config.provider, baseUrl: config.baseUrl });
}

export async function changeCustomOpenAiEndpoint(config: ProviderConfig, destination: string, language: "en" | "pl"): Promise<{ missingModelIds: string[] } | null> {
  requireDesktop();
  return invoke("change_custom_openai_endpoint", {
    connectionId: config.id,
    credentialId: config.credentialId,
    expectedEndpoint: config.baseUrl,
    destination,
    language,
  });
}

export async function discoverModels(config: ProviderConfig): Promise<ProviderModel[]> {
  requireDesktop();
  const payload = await invoke<unknown>("provider_discover_models", {
    request: nativeConfig(config),
  });
  return normalizeModelDiscovery(config, payload);
}

export async function discoverOpenRouterModelEndpoints(config: ProviderConfig, modelId: string): Promise<unknown> {
  requireDesktop();
  if (config.provider !== "openrouter") throw new Error("Endpoint capability discovery is available only for OpenRouter.");
  return invoke<unknown>("provider_discover_model_endpoints", {
    request: { ...nativeConfig(config), modelId },
  });
}

/** One physical HTTP attempt. Domain code must use requestExecutor instead. */
export async function providerChatAttempt(input: {
  dreamingStage?: "review" | "field_guide" | "viewer_notes" | "hypotheses_repair";
  rvActivity?: import("./rvActivity").RvActivity;
  config: ProviderConfig;
  modelId: string;
  messages: ProviderMessage[];
  settings: EffectiveGenerationSettings;
  timeoutMs?: number;
  timeoutPolicy?: ProviderTimeoutPolicy;
  signal?: AbortSignal;
  providerRouting?: OpenRouterProviderRouting;
  onStreamEvent?: (event: ProviderStreamEvent) => void;
  transportEnvelope?: EffectiveRequestEnvelope;
}): Promise<ProviderChatResponse> {
  requireDesktop();
  if (input.signal?.aborted) throw providerAbortFromSignal(input.signal);
  const zaiDirect = input.config.provider === "zai";
  if (input.config.provider === "deepseek") {
    try {
      assertDeepSeekDirectSettings(input.modelId, input.settings.requested);
      const a = input.settings.requested;
      const b = input.settings.effective;
      for (const key of ["reasoningEffort", "temperature", "topP", "topK", "seed", "reasoningMaxTokens"] as const) {
        if (a[key] !== b[key]) throw new Error(`Saved DeepSeek direct ${key} differs from its effective setting.`);
      }
    } catch (error) {
      throw new ProviderCallError({ code: "configuration", phase: "before_dispatch", message: error instanceof Error ? error.message : String(error) });
    }
  }
  const requestedEffort = input.settings.requested.reasoningEffort;
  const effectiveEffort = input.settings.effective.reasoningEffort;
  if (zaiDirect) {
    const canonicalRequested = requestedEffort === undefined ? undefined : canonicalZaiReasoningEffort(input.modelId, requestedEffort);
    const canonicalEffective = effectiveEffort === undefined ? undefined : canonicalZaiReasoningEffort(input.modelId, effectiveEffort);
    const hasReasoningIntent = requestedEffort !== undefined && isSupportedZaiReasoningEffort(input.modelId, requestedEffort);
    const requestedTopP = input.settings.requested.topP;
    const effectiveTopP = input.settings.effective.topP;
    const hasTopPIntent = requestedTopP !== undefined && requestedTopP >= ZAI_TOP_P_MIN && requestedTopP <= 1 && isKnownZaiModel(input.modelId);
    const reasoningMismatch = (hasReasoningIntent || effectiveEffort !== undefined) && canonicalRequested !== canonicalEffective;
    const topPMismatch = (hasTopPIntent || effectiveTopP !== undefined) && requestedTopP !== effectiveTopP;
    if (reasoningMismatch || topPMismatch) {
      throw new ProviderCallError({
        code: "configuration",
        phase: "before_dispatch",
        message: "Saved Z.AI settings do not match the selected reasoning effort or Top P.",
      });
    }
  }
  const { provider, rvActivityHeaders, credentialId, baseUrl } = input.config;
  const busy = provider === "custom_openai" && rvActivityHeaders && baseUrl
    ? await registerAutomaticEndpoint(input.signal, baseUrl, () => invoke<void>("provider_rv_idle", { credentialId, baseUrl }))
    : false;
  if (input.signal?.aborted) throw providerAbortFromSignal(input.signal);
  const requestId = crypto.randomUUID();
  const cancel = () => {
    void invoke("cancel_provider_request", { requestId }).catch(() => undefined);
  };
  input.signal?.addEventListener("abort", cancel, { once: true });
  const onStream = new Channel<ProviderStreamEvent>();
  let waiting = false;
  function setWaiting(value: boolean) {
    if (waiting === value) return;
    waiting = value;
    window.dispatchEvent(new CustomEvent("rv-ttt-wait", { detail: value ? 1 : -1 }));
  }
  onStream.onmessage = event => {
    if (String(event.event) === "tttWaiting") setWaiting(true);
    else if (String(event.event) === "tttReady") setWaiting(false);
    else input.onStreamEvent?.(event);
  };
  let response: NativeChatResponse;
  try {
    response = await invoke<NativeChatResponse>("provider_chat", {
      request: {
        ...nativeConfig(input.config),
        providerConfigId: input.config.id,
        ...(busy ? { rvRunBusy: true } : {}),
        ...(provider === "openai" && input.dreamingStage ? { dreamingStage: input.dreamingStage } : {}),
        requestId,
        ...(nativeWorkflowBinding(input.signal) ? { workflowOwnership: nativeWorkflowBinding(input.signal) } : {}),
        modelId: input.modelId,
        messages: input.messages,
        reasoningEffort: zaiDirect && effectiveEffort !== undefined
          ? canonicalZaiReasoningEffort(input.modelId, effectiveEffort)
          : effectiveEffort,
        reasoningMaxTokens: input.settings.effective.reasoningMaxTokens,
        reasoningTransportKind: input.config.provider === "custom_openai" && input.settings.effective.customReasoningMode && input.settings.effective.customReasoningMode !== "default" ? "enabled_boolean" : input.settings.reasoningResolution?.transport.kind,
        reasoningTransportValue: input.config.provider === "custom_openai" && input.settings.effective.customReasoningMode && input.settings.effective.customReasoningMode !== "default" ? String(input.settings.effective.customReasoningMode === "on") : input.settings.reasoningResolution?.transport.value,
        temperature: input.settings.effective.temperature,
        ...((input.config.provider === "openrouter" || input.config.provider === "custom_openai" || input.config.provider === "mistral" || input.config.provider === "blackbox" || input.config.provider === "ollama_cloud" || input.config.provider === "deepseek" || input.config.provider === "openai" || zaiDirect) && input.settings.effective.topP !== undefined ? { topP: input.settings.effective.topP } : {}),
        ...((input.config.provider === "openrouter" || input.config.provider === "custom_openai" || input.config.provider === "mistral" || input.config.provider === "blackbox" || input.config.provider === "ollama_cloud" || zaiDirect) && input.settings.effective.topK !== undefined ? { topK: input.settings.effective.topK } : {}),
        ...((input.config.provider === "openrouter" || input.config.provider === "custom_openai" || input.config.provider === "mistral" || input.config.provider === "blackbox" || input.config.provider === "ollama_cloud" || zaiDirect) && input.settings.effective.seed !== undefined ? { seed: input.settings.effective.seed } : {}),
        maxOutputTokens: input.settings.effective.maxOutputTokens,
        ...(input.config.provider === "custom_openai" && input.config.customOutputTokenField ? { customOutputTokenField: input.config.customOutputTokenField } : {}),
        ...(input.config.provider === "custom_openai" ? { customCompatibilityProfile: input.settings.effective.customCompatibilityProfile ?? "generic" } : {}),
        ...(input.config.provider === "custom_openai" && input.config.rvActivityHeaders ? { rvTtt: input.rvActivity ?? "unclassified" } : {}),
        ...(input.config.provider === "custom_openai" ? { customStreamingEnabled: input.config.customStreamingEnabled ?? false } : {}),
        timeoutMs: input.timeoutMs,
        timeoutPolicy: input.timeoutPolicy,
        detailedDiagnostics: detailedProviderDiagnosticsEnabled(),
        ...(input.config.provider === "openrouter" && input.providerRouting ? { providerRouting: input.providerRouting } : {}),
      },
      onStream,
      emitStreamEvents: Boolean(input.onStreamEvent),
    });
  } catch (cause) {
    const original = normalizeProviderCallError(cause);
    const normalized = new ProviderCallError({ ...original.details, transportRequestId: requestId }, { cause: original });
    recordProviderDebug({
      provider: input.config.provider,
      modelId: input.modelId,
      status: "error",
      error: normalized.message,
      ...(input.transportEnvelope ? { transport: structuredClone(input.transportEnvelope) } : {}),
    });
    if (input.signal?.aborted) throw providerAbortFromSignal(input.signal, normalized);
    throw normalized;
  } finally {
    setWaiting(false);
    input.signal?.removeEventListener("abort", cancel);
  }
  recordProviderDebug({
    provider: input.config.provider,
    modelId: input.modelId,
    status: "ok",
    providerRequestId: response.provider_request_id ?? undefined,
    endpoint: response.debug_payload?.endpoint,
    request: response.debug_payload?.request,
    response: response.debug_payload?.response,
    usage: {
      ...(response.usage?.native_metrics ? { nativeMetrics: response.usage.native_metrics } : {}),
      inputTokens: response.usage?.input_tokens ?? undefined,
      outputTokens: response.usage?.output_tokens ?? undefined,
      reasoningTokens: response.usage?.reasoning_tokens ?? undefined,
      totalTokens: response.usage?.total_tokens ?? undefined,
      costUsd: response.usage?.cost_usd ?? undefined,
    },
    reasoning: response.reasoning_content ? {
      source: response.reasoning_source ?? "unavailable",
      characterCount: response.reasoning_content.length,
      detailCount: response.reasoning_details?.length ?? 0,
    } : undefined,
    continuation: response.continuation_diagnostics ? {
      transport: "openrouter",
      rawSseEvents: response.continuation_diagnostics.raw_sse_events,
      receivedReasoningDetailItems: response.continuation_diagnostics.received_reasoning_detail_items,
      logicalReasoningBlocks: response.continuation_diagnostics.logical_reasoning_blocks,
      reasoningDetailsPresent: response.continuation_diagnostics.reasoning_details_present,
    } : undefined,
    ...(input.transportEnvelope ? { transport: structuredClone(input.transportEnvelope) } : {}),
  });
  return {
    ...(parseProviderFinalCandidate(response.final_candidate) ? { finalCandidate: parseProviderFinalCandidate(response.final_candidate) } : {}),
    transportRequestId: requestId,
    ...(parseProviderResponseEvidence(response.response_evidence) ? { responseEvidence: parseProviderResponseEvidence(response.response_evidence) } : {}),
    content: response.content,
    reasoningContent: response.reasoning_content ?? undefined,
    ...(response.reasoning_source === "zai_reasoning_content" ? { zaiReasoningVisibleContent: response.content } : {}),
    reasoningDetails: response.reasoning_details ?? undefined,
    reasoningSource: response.reasoning_source ?? undefined,
    finishReason: response.finish_reason ?? undefined,
    actualModel: response.actual_model ?? undefined,
    usage: {
      ...(response.usage?.native_metrics ? { nativeMetrics: response.usage.native_metrics } : {}),
      inputTokens: response.usage?.input_tokens ?? undefined,
      outputTokens: response.usage?.output_tokens ?? undefined,
      reasoningTokens: response.usage?.reasoning_tokens ?? undefined,
      totalTokens: response.usage?.total_tokens ?? undefined,
      costUsd: response.usage?.cost_usd ?? undefined,
    },
    providerRequestId: response.provider_request_id ?? undefined,
    actualProvider: response.actual_provider ?? undefined,
    continuationDiagnostics: response.continuation_diagnostics ? {
      transport: "openrouter",
      rawSseEvents: response.continuation_diagnostics.raw_sse_events,
      receivedReasoningDetailItems: response.continuation_diagnostics.received_reasoning_detail_items,
      logicalReasoningBlocks: response.continuation_diagnostics.logical_reasoning_blocks,
      reasoningDetailsPresent: response.continuation_diagnostics.reasoning_details_present,
    } : undefined,
  };
}

function nativeConfig(config: ProviderConfig): {
  provider: ProviderKind;
  credentialId: string;
  baseUrl?: string;
} {
  return {
    provider: config.provider,
    credentialId: config.credentialId,
    ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
  };
}

/** Pending identity metadata, never a generation or authentication success response. */
export async function inspectNativeConnectionBinding(binding: import("./nativeConnectionIdentity").NativeConnectionSnapshot): Promise<{binding:import("./nativeConnectionIdentity").NativeConnectionSnapshot;generationAvailable:false}> {
  requireDesktop();
  return invoke("native_connection_binding", { binding });
}

export async function activateOllamaCloud(binding: import("./nativeConnectionIdentity").NativeConnectionSnapshot): Promise<string> {
  requireDesktop();
  return invoke("activate_ollama_cloud", { binding });
}
