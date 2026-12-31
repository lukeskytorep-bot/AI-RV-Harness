import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearOpenRouterEndpointCapabilityCache } from "./openRouterEndpointCapability";
import { estimateProviderInputTokens } from "./inputTokenEstimate";
import { resolveEffectiveRequestEnvelope } from "./effectiveRequestEnvelope";
import type { EffectiveGenerationSettings, ProviderConfig, ProviderMessage } from "./types";

const openrouter: ProviderConfig = {
  id: "pc-i1",
  provider: "openrouter",
  label: "OpenRouter",
  credentialId: "cred",
  enabled: true,
  createdAt: "now",
  updatedAt: "now",
};

const openai: ProviderConfig = { ...openrouter, id: "pc-openai", provider: "openai" };
const settings = (maxOutputTokens = 4096) => ({
  requested: { maxOutputTokens },
  effective: { maxOutputTokens },
  omitted: [] as [],
});

beforeEach(() => clearOpenRouterEndpointCapabilityCache());

describe("I1 effective request envelope", () => {
  it("keeps a small Conversation on ordinary routing while resolving S1/S2/ORP1 in one envelope", async () => {
    const discover = vi.fn();
    const result = await resolveEffectiveRequestEnvelope({
      config: openrouter,
      modelId: "qwen/qwen3-32b",
      messages: [{ role: "user", content: "hello" }],
      settings: settings(),
      operationKind: "conversation",
      streamWorkflowContext: "conversation",
      endpointDiscovery: discover,
      timeoutMs: 120_000,
    });

    expect(discover).not.toHaveBeenCalled();
    expect(result.envelope).toMatchObject({
      operationKind: "conversation",
      capacityRoutingPolicy: "default_auto",
      routeCertainty: "not_required",
      streamingMode: "streaming",
      timeoutClass: "interactive",
      retryClass: "configured_transport",
      presentationMode: "live",
      eligibleProviderRoutes: [],
      unknownProviderRoutes: [],
    });
    expect(result.timeoutPolicy.timeoutClass).toBe("interactive");
    expect(result.providerRouting).toBeUndefined();
  });

  it("reports native DeepSeek SSE instead of non-streaming while leaving OpenAI direct unchanged", async () => {
    const direct = { ...openai, id: "pc-deepseek", provider: "deepseek" as const };
    for (const modelId of ["deepseek-flash", "deepseek-v4-pro", "deepseek-chat", "deepseek-unverified"]) {
      const result = await resolveEffectiveRequestEnvelope({ config: direct, modelId, messages: [{ role: "user", content: "x" }], settings: settings(), operationKind: "conversation" });
      expect(result.envelope.streamingMode).toBe(modelId === "deepseek-flash" || modelId === "deepseek-v4-pro" ? "streaming" : "non_streaming");
    }
    const ordinary = await resolveEffectiveRequestEnvelope({ config: openai, modelId: "gpt-model", messages: [{ role: "user", content: "x" }], settings: settings(), operationKind: "conversation" });
    expect(ordinary.envelope.streamingMode).toBe("non_streaming");
  });

  it("keeps Custom OpenAI non-streaming by default and enables streaming only when explicitly configured", async () => {
    const customBase: ProviderConfig = { ...openrouter, id: "pc-custom", provider: "custom_openai", baseUrl: "https://example.test/v1" };
    const nonStreaming = await resolveEffectiveRequestEnvelope({ config: customBase, modelId: "m", messages: [{ role: "user", content: "x" }], settings: settings(), operationKind: "conversation" });
    expect(nonStreaming.envelope.streamingMode).toBe("non_streaming");
    const streaming = await resolveEffectiveRequestEnvelope({ config: { ...customBase, customStreamingEnabled: true }, modelId: "m", messages: [{ role: "user", content: "x" }], settings: settings(), operationKind: "conversation" });
    expect(streaming.envelope.streamingMode).toBe("streaming");
  });

  it("uses the complete continuation-bearing logical payload for sizing before endpoint routing", async () => {
    const messages: ProviderMessage[] = [
      { role: "user", content: "question" },
      {
        role: "assistant",
        content: "visible",
        continuationState: {
          schemaVersion: 1,
          transport: "openrouter",
          format: "openrouter-reasoning-details",
          replayFingerprint: {
            transport: "openrouter",
            normalizedEndpoint: "https://openrouter.ai/api/v1",
            providerConfigId: "pc-i1",
            credentialId: "cred",
            requestedModelId: "qwen/qwen3-32b",
            stateFormat: "openrouter-reasoning-details",
            stateFormatVersion: 1,
          },
          reasoningDetails: [{ type: "reasoning.text", text: "hidden", signature: "sig", id: "r1", format: "openai-responses-v1" }],
        },
      },
    ];
    const expected = estimateProviderInputTokens(messages).estimatedInputTokens;
    const result = await resolveEffectiveRequestEnvelope({
      config: openrouter,
      modelId: "qwen/qwen3-32b",
      messages,
      settings: settings(),
      operationKind: "conversation",
      streamWorkflowContext: "conversation",
      endpointDiscovery: vi.fn(),
    });
    expect(result.envelope.estimatedInputTokens).toBe(expected);
    expect(expected).toBeGreaterThan(estimateProviderInputTokens([{ role: "user", content: "question" }, { role: "assistant", content: "visible" }]).estimatedInputTokens);
  });

  it("combines Judge capacity protection, verified endpoint routing, long timeout and structured-final presentation", async () => {
    const result = await resolveEffectiveRequestEnvelope({
      config: openrouter,
      modelId: "reasoning/model",
      messages: [{ role: "user", content: "x".repeat(80_000) }],
      settings: settings(16_384),
      operationKind: "judge",
      streamWorkflowContext: "rv_session",
      endpointDiscovery: async () => ({ data: { endpoints: [
        { tag: "small", context_length: 40_960, max_completion_tokens: 16_384 },
        { tag: "large", context_length: 131_072, max_completion_tokens: 32_768 },
      ] } }),
      timeoutMs: 120_000,
    });

    expect(result.providerRouting).toEqual({ only: ["large"], allowFallbacks: true });
    expect(result.envelope).toMatchObject({
      operationKind: "judge",
      capacityRoutingPolicy: "prefer_verified_fit",
      eligibleProviderRoutes: ["large"],
      routeCertainty: "verified_fit",
      streamingMode: "streaming",
      timeoutClass: "long_reasoning",
      retryClass: "analytical_output_recovery",
      presentationMode: "structured-final",
    });
    expect(result.timeoutPolicy.timeoutClass).toBe("long_reasoning");
  });

  it("keeps Research Judge hidden while preserving the same resource and capacity decisions", async () => {
    const result = await resolveEffectiveRequestEnvelope({
      config: openrouter,
      modelId: "reasoning/model",
      messages: [{ role: "user", content: "judge" }],
      settings: settings(16_384),
      operationKind: "judge",
      streamWorkflowContext: "research",
      endpointDiscovery: async () => ({ data: { endpoints: [
        { tag: "large", context_length: 131_072, max_completion_tokens: 32_768 },
      ] } }),
    });
    expect(result.envelope.presentationMode).toBe("hidden");
    expect(result.envelope.timeoutClass).toBe("long_reasoning");
    expect(result.envelope.capacityRoutingPolicy).toBe("prefer_verified_fit");
  });

  it("reports only routes still eligible after existing provider restrictions are intersected", async () => {
    const result = await resolveEffectiveRequestEnvelope({
      config: openrouter,
      modelId: "qwen/qwen3-32b",
      messages: [{ role: "user", content: "x".repeat(100_000) }],
      settings: settings(8192),
      operationKind: "judge",
      providerRouting: { only: ["provider-a"], allowFallbacks: false },
      endpointDiscovery: async () => ({ data: { endpoints: [
        { tag: "provider-a/region-1", context_length: 131_072, max_completion_tokens: 16_384 },
        { tag: "provider-b", context_length: 131_072, max_completion_tokens: 16_384 },
      ] } }),
    });
    expect(result.envelope.eligibleProviderRoutes).toEqual(["provider-a/region-1"]);
    expect(result.providerRouting?.only).toEqual(["provider-a"]);
    expect(result.providerRouting?.allowFallbacks).toBe(false);
  });

  it("represents UNKNOWN fallback without converting it to a rejection", async () => {
    const result = await resolveEffectiveRequestEnvelope({
      config: openrouter,
      modelId: "qwen/qwen3-32b",
      messages: [{ role: "user", content: "x".repeat(100_000) }],
      settings: settings(8192),
      operationKind: "conversation",
      streamWorkflowContext: "conversation",
      endpointDiscovery: async () => ({ data: { endpoints: [
        { tag: "known-small", context_length: 40_960, max_completion_tokens: 8192 },
        { tag: "unknown-route", provider_name: "Provider X" },
      ] } }),
    });
    expect(result.endpointRoutingMode).toBe("unknown_attempt");
    expect(result.envelope.routeCertainty).toBe("unknown");
    expect(result.envelope.unknownProviderRoutes).toEqual(["unknown-route"]);
    expect(result.providerRouting).toEqual({ ignore: ["known-small"], allowFallbacks: true });
    expect(result.localStopMessage).toBeUndefined();
  });

  it("returns a blocked envelope instead of dispatch parameters when every route is PROVEN_NO", async () => {
    const result = await resolveEffectiveRequestEnvelope({
      config: openrouter,
      modelId: "qwen/qwen3-32b",
      messages: [{ role: "user", content: "x".repeat(100_000) }],
      settings: settings(16_384),
      operationKind: "judge",
      endpointDiscovery: async () => ({ data: { endpoints: [
        { tag: "small-a", context_length: 40_960, max_completion_tokens: 8192 },
        { tag: "small-b", context_length: 49_152, max_completion_tokens: 8192 },
      ] } }),
    });
    expect(result.endpointRoutingMode).toBe("local_stop");
    expect(result.envelope.routeCertainty).toBe("blocked");
    expect(result.localStopMessage).toContain("larger context window");
  });

  it("stays neutral for non-OpenRouter transports while resolving the same ORP1/S2/S1 metadata", async () => {
    const result = await resolveEffectiveRequestEnvelope({
      config: openai,
      modelId: "gpt-compatible",
      messages: [{ role: "user", content: "hello" }],
      settings: settings(),
      operationKind: "manual_rv_viewer",
      streamWorkflowContext: "manual_rv",
      timeoutMs: 120_000,
    });
    expect(result.envelope).toMatchObject({
      operationKind: "manual_rv_viewer",
      routeCertainty: "not_applicable",
      streamingMode: "non_streaming",
      timeoutClass: "interactive",
      presentationMode: "live",
    });
    expect(result.endpointRoutingMode).toBeUndefined();
    expect(result.providerRouting).toBeUndefined();
  });

  it("treats hard order without fallbacks as the final allowed provider set", async () => {
    const result = await resolveEffectiveRequestEnvelope({
      config: openrouter,
      modelId: "qwen/qwen3-32b",
      messages: [{ role: "user", content: "x".repeat(100_000) }],
      settings: settings(8192),
      operationKind: "judge",
      providerRouting: { order: ["provider-a"], allowFallbacks: false },
      endpointDiscovery: async () => ({ data: { endpoints: [
        { tag: "provider-a/region-1", context_length: 131_072, max_completion_tokens: 16_384 },
        { tag: "provider-b", context_length: 131_072, max_completion_tokens: 16_384 },
      ] } }),
    });
    expect(result.envelope.eligibleProviderRoutes).toEqual(["provider-a/region-1"]);
    expect(result.envelope.routeCertainty).toBe("verified_fit");
    expect(result.providerRouting?.order).toEqual(["provider-a"]);
    expect(result.providerRouting?.allowFallbacks).toBe(false);
  });

  it("keeps a hard-selected provider absent from discovery as UNKNOWN for one attempt", async () => {
    const result = await resolveEffectiveRequestEnvelope({
      config: openrouter,
      modelId: "qwen/qwen3-32b",
      messages: [{ role: "user", content: "x".repeat(100_000) }],
      settings: settings(8192),
      operationKind: "judge",
      providerRouting: { order: ["provider-z"], allowFallbacks: false },
      endpointDiscovery: async () => ({ data: { endpoints: [
        { tag: "provider-a", context_length: 131_072, max_completion_tokens: 16_384 },
        { tag: "provider-b", context_length: 131_072, max_completion_tokens: 16_384 },
      ] } }),
    });
    expect(result.endpointRoutingMode).toBe("unknown_attempt");
    expect(result.envelope.routeCertainty).toBe("unknown");
    expect(result.envelope.eligibleProviderRoutes).toEqual([]);
    expect(result.envelope.unknownProviderRoutes).toEqual(["provider-z"]);
    expect(result.providerRouting).toMatchObject({ order: ["provider-z"], allowFallbacks: false });
    expect(result.localStopMessage).toBeUndefined();
  });

  it("matches a hard base-provider selector to a discovered endpoint variant", async () => {
    const result = await resolveEffectiveRequestEnvelope({
      config: openrouter,
      modelId: "qwen/qwen3-32b",
      messages: [{ role: "user", content: "x".repeat(100_000) }],
      settings: settings(8192),
      operationKind: "judge",
      providerRouting: { order: ["provider-a"], allowFallbacks: false },
      endpointDiscovery: async () => ({ data: { endpoints: [
        { tag: "provider-a/region-1", context_length: 131_072, max_completion_tokens: 16_384 },
      ] } }),
    });
    expect(result.envelope.eligibleProviderRoutes).toEqual(["provider-a/region-1"]);
    expect(result.envelope.routeCertainty).toBe("verified_fit");
  });

  it("honors a full endpoint slug in a hard order", async () => {
    const result = await resolveEffectiveRequestEnvelope({
      config: openrouter,
      modelId: "qwen/qwen3-32b",
      messages: [{ role: "user", content: "x".repeat(100_000) }],
      settings: settings(8192),
      operationKind: "judge",
      providerRouting: { order: ["provider-a/region-1"], allowFallbacks: false },
      endpointDiscovery: async () => ({ data: { endpoints: [
        { tag: "provider-a/region-1", context_length: 131_072, max_completion_tokens: 16_384 },
        { tag: "provider-a/region-2", context_length: 131_072, max_completion_tokens: 16_384 },
      ] } }),
    });
    expect(result.envelope.eligibleProviderRoutes).toEqual(["provider-a/region-1"]);
  });

  it("local-stops when the only hard-order route is PROVEN_NO", async () => {
    const result = await resolveEffectiveRequestEnvelope({
      config: openrouter,
      modelId: "qwen/qwen3-32b",
      messages: [{ role: "user", content: "x".repeat(100_000) }],
      settings: settings(16_384),
      operationKind: "judge",
      providerRouting: { order: ["provider-a"], allowFallbacks: false },
      endpointDiscovery: async () => ({ data: { endpoints: [
        { tag: "provider-a", context_length: 40_960, max_completion_tokens: 8192 },
        { tag: "provider-b", context_length: 131_072, max_completion_tokens: 32_768 },
      ] } }),
    });
    expect(result.endpointRoutingMode).toBe("local_stop");
    expect(result.envelope.routeCertainty).toBe("blocked");
    expect(result.envelope.eligibleProviderRoutes).toEqual([]);
    expect(result.localStopMessage).toBeTruthy();
  });

  it("does not remain verified_fit when ignore removes every discovered fitting route", async () => {
    const result = await resolveEffectiveRequestEnvelope({
      config: openrouter,
      modelId: "qwen/qwen3-32b",
      messages: [{ role: "user", content: "x".repeat(100_000) }],
      settings: settings(8192),
      operationKind: "judge",
      providerRouting: { ignore: ["provider-a", "provider-b"] },
      endpointDiscovery: async () => ({ data: { endpoints: [
        { tag: "provider-a", context_length: 131_072, max_completion_tokens: 16_384 },
        { tag: "provider-b", context_length: 131_072, max_completion_tokens: 16_384 },
      ] } }),
    });
    expect(result.endpointRoutingMode).toBe("local_stop");
    expect(result.envelope.routeCertainty).toBe("blocked");
    expect(result.envelope.eligibleProviderRoutes).toEqual([]);
  });

  it("treats order as preference when fallbacks remain enabled", async () => {
    const result = await resolveEffectiveRequestEnvelope({
      config: openrouter,
      modelId: "qwen/qwen3-32b",
      messages: [{ role: "user", content: "x".repeat(100_000) }],
      settings: settings(8192),
      operationKind: "judge",
      providerRouting: { order: ["provider-a"], allowFallbacks: true },
      endpointDiscovery: async () => ({ data: { endpoints: [
        { tag: "provider-a/region-1", context_length: 131_072, max_completion_tokens: 16_384 },
        { tag: "provider-b", context_length: 131_072, max_completion_tokens: 16_384 },
      ] } }),
    });
    expect(result.envelope.eligibleProviderRoutes).toEqual(["provider-a/region-1", "provider-b"]);
    expect(result.envelope.routeCertainty).toBe("verified_fit");
  });


  it("forces OpenRouter endpoint preflight for small manual sampling requests while Auto keeps the legacy short path", async () => {
    const manualSettings: EffectiveGenerationSettings = {
      requested: { topK: 64, maxOutputTokens: 4096 },
      effective: { topK: 64, maxOutputTokens: 4096 },
      omitted: [],
    };
    const discover = vi.fn(async () => ({ data: { endpoints: [
      { tag: "provider-a/fp8", context_length: 131_072, max_completion_tokens: 16_384, supported_parameters: ["top_k"] },
    ] } }));

    const manual = await resolveEffectiveRequestEnvelope({
      config: openrouter,
      modelId: "sampling/model",
      messages: [{ role: "user", content: "small request" }],
      settings: manualSettings,
      operationKind: "conversation",
      streamWorkflowContext: "conversation",
      endpointDiscovery: discover,
    });

    expect(discover).toHaveBeenCalledTimes(1);
    expect(manual.envelope.routeCertainty).toBe("verified_fit");
    expect(manual.providerRouting).toEqual({
      only: ["provider-a/fp8"],
      allowFallbacks: true,
      requireParameters: true,
    });

    const autoDiscover = vi.fn();
    const auto = await resolveEffectiveRequestEnvelope({
      config: openrouter,
      modelId: "sampling/model",
      messages: [{ role: "user", content: "small request" }],
      settings: settings(4096),
      operationKind: "conversation",
      streamWorkflowContext: "conversation",
      endpointDiscovery: autoDiscover,
    });
    expect(autoDiscover).not.toHaveBeenCalled();
    expect(auto.envelope.routeCertainty).toBe("not_required");
    expect(auto.providerRouting).toBeUndefined();
  });

  it("keeps manual sampling fail-closed when metadata is unavailable even if an existing provider selector would otherwise be UNKNOWN", async () => {
    const manualSettings: EffectiveGenerationSettings = {
      requested: { seed: 42, maxOutputTokens: 4096 },
      effective: { seed: 42, maxOutputTokens: 4096 },
      omitted: [],
    };
    const result = await resolveEffectiveRequestEnvelope({
      config: openrouter,
      modelId: "sampling/model",
      messages: [{ role: "user", content: "small request" }],
      settings: manualSettings,
      operationKind: "conversation",
      providerRouting: { only: ["provider-z"] },
      endpointDiscovery: async () => { throw new Error("offline"); },
    });
    expect(result.endpointRoutingMode).toBe("local_stop");
    expect(result.envelope.routeCertainty).toBe("blocked");
    expect(result.localStopMessage).toContain("cannot be verified");
  });


});

it("delegates Dreaming limits to OpenRouter without weakening manual sampling or explicit routing", async () => {
  const endpointDiscovery = vi.fn().mockRejectedValue(new Error("offline"));
  const request = { config: openrouter, modelId: "google/gemma-3-27b-it",
    messages: [{ role: "user" as const, content: "test" }],
    settings: { ...settings(50176), effective: { maxOutputTokens: 50176, topK: 100, seed: 42 } },
    endpointDiscovery, providerRouting: { only: ["chosen"], allowFallbacks: false }, dreamingAdvisory: true };
  const result = await resolveEffectiveRequestEnvelope({ ...request, operationId: "dreaming.field_guide" });
  expect(result.localStopMessage).toBeUndefined();
  expect(result.providerRouting).toEqual({ ...request.providerRouting, requireParameters: true });
  expect(endpointDiscovery).not.toHaveBeenCalled();
  const ordinary = await resolveEffectiveRequestEnvelope({ ...request, operationId: "conversation" });
  expect(ordinary.localStopMessage).toBeTruthy();
});
