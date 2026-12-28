import { describe, expect, it, vi } from "vitest";
import anthropicFixture from "../providers/continuation-fixtures/anthropic-thinking-blocks.json";
import googleFixture from "../providers/continuation-fixtures/google-thought-signature.json";
import mistralFixture from "../providers/continuation-fixtures/mistral-assistant-content.json";
import type { ProviderContinuationState } from "../providers/continuationContract";
import { captureGoogleContinuationState } from "../providers/googleContinuation";
import { captureOpenRouterContinuationState } from "../providers/openRouterContinuation";
import type { ProviderConfig, ProviderModel } from "../providers/types";
import type { AppRepository } from "../storage/repository";
import type { ProviderContinuationStateBinding } from "../storage/providerContinuationState";
import type { SessionEventInput, SessionEventRecord, SessionSnapshot } from "./types";
import {
  ANTHROPIC_SANITIZED_TURN_AUTO_STOP_REASON,
  captureSessionContinuationRoute,
  captureSessionContinuationState,
  hydrateSessionMessageContinuation,
  persistSessionAssistantResponse,
  requiresAnthropicContinuationStopAfterContentMutation,
  SessionContinuationError,
  validateFrozenSessionContinuationRequest,
  validateFrozenSessionContinuationRoute,
} from "./providerContinuation";

const config: ProviderConfig = {
  id: "provider-config",
  provider: "openrouter",
  label: "OpenRouter",
  credentialId: "credential",
  enabled: true,
  createdAt: "now",
  updatedAt: "now",
};

const model: ProviderModel = {
  providerConfigId: config.id,
  provider: "openrouter",
  modelId: "model-a",
  displayName: "Model A",
  route: "openrouter:model-a",
  capabilities: {
    inputModalities: ["text"], outputModalities: ["text"], supportsVision: false, supportsStreaming: true,
    reasoning: { supported: true, efforts: ["high"], confidence: "verified" },
    temperature: { supported: false, confidence: "unknown" }, supportedParameters: [], source: "provider", capturedAt: "now",
  },
  pricing: {}, recommended: false, rawMetadata: {}, refreshedAt: "now",
};

const reasoningDetails = [
  { type: "reasoning.summary", summary: "summary", id: "s1", format: "openai-responses-v1", index: 0 },
  { type: "reasoning.encrypted", data: "RklYVFVSRQ==", id: "e1", format: "openai-responses-v1", index: 1 },
] as const;

function snapshot(): SessionSnapshot {
  const route = captureSessionContinuationRoute(config, model);
  if (!route) throw new Error("Expected OpenRouter route.");
  return {
    schemaVersion: 4,
    sessionId: "session-1",
    sessionCode: "RV-1",
    profileId: "profile",
    workspaceId: "workspace",
    providerConfigId: config.id,
    credentialId: config.credentialId,
    provider: "openrouter",
    modelId: model.modelId,
    modelRoute: model.route,
    continuationRoute: route,
    capabilitySnapshot: {},
    capabilityCapturedAt: "now",
    generationSettings: { requested: {}, effective: {}, omitted: [] },
    sessionLanguage: "en",
    protocol: { id: "rv-lite", version: "1.1.0", language: "en", contentSha256: "a".repeat(64), fullContent: "protocol" },
    controllerPrompt: { id: "controller", version: "1", language: "en" },
    revealSource: "external",
    applicationVersion: "0.7.13",
    createdAt: "now",
  };
}

function binding(state: NonNullable<ReturnType<typeof captureOpenRouterContinuationState>["state"]>): ProviderContinuationStateBinding {
  return {
    ownerId: "event-1",
    format: state.format,
    formatVersion: state.schemaVersion,
    transport: state.transport,
    replayFingerprint: state.replayFingerprint,
    state,
    payloadSha256: "a".repeat(64),
    payloadSizeBytes: 1,
    createdAt: "now",
  };
}

describe("provider continuation session bridge", () => {
  it("freezes and validates the exact OpenRouter provider, credential, endpoint and model route", () => {
    const frozen = snapshot();
    expect(validateFrozenSessionContinuationRoute(frozen, config, model)).toEqual(frozen.continuationRoute);
    expect(() => validateFrozenSessionContinuationRoute(frozen, { ...config, credentialId: "other" }, model)).toThrow(SessionContinuationError);
    expect(() => validateFrozenSessionContinuationRoute(frozen, config, { ...model, modelId: "model-b" })).toThrow(SessionContinuationError);
  });

  it("atomically persists a valid assistant response state on the exact Session event", async () => {
    const appendSessionEvent = vi.fn(async () => undefined);
    const appendSessionEventWithProviderState = vi.fn(async (_sessionId: string, event: SessionEventInput) => ({
      ...event, id: "event-1", sessionId: "session-1", sequenceNumber: 1, createdAt: "now",
    } as SessionEventRecord));
    const route = snapshot().continuationRoute;
    const persisted = await persistSessionAssistantResponse({
      repository: { appendSessionEvent, appendSessionEventWithProviderState },
      sessionId: "session-1",
      event: { eventType: "VIEWER_RESPONSE", role: "assistant", content: "answer" },
      response: { content: "answer", reasoningDetails: [...reasoningDetails], usage: {} },
      providerConfig: config,
      model,
      route,
    });
    expect(appendSessionEvent).not.toHaveBeenCalled();
    expect(appendSessionEventWithProviderState).toHaveBeenCalledTimes(1);
    expect(appendSessionEventWithProviderState.mock.calls[0]?.[1]).toEqual(expect.objectContaining({
      eventType: "VIEWER_RESPONSE",
      metadata: { continuationState: { status: "stored", format: "openrouter-reasoning-details", version: 1 } },
    }));
    expect(persisted.state?.transport).toBe("openrouter");
    if (!persisted.state || persisted.state.transport !== "openrouter") {
      throw new Error("Expected OpenRouter continuation state.");
    }
    expect(persisted.state.reasoningDetails).toEqual(reasoningDetails);
  });

  it("persists, hydrates and replays an explicit empty OpenRouter reasoning_details array", async () => {
    let storedState: ProviderContinuationState | undefined;
    const appendSessionEvent = vi.fn(async () => undefined);
    const appendSessionEventWithProviderState = vi.fn(async (_sessionId: string, event: SessionEventInput, state: ProviderContinuationState) => {
      storedState = structuredClone(state);
      return { ...event, id: "empty-event", sessionId: "session-1", sequenceNumber: 1, createdAt: "now" } as SessionEventRecord;
    });
    const route = snapshot().continuationRoute;
    const persisted = await persistSessionAssistantResponse({
      repository: { appendSessionEvent, appendSessionEventWithProviderState },
      sessionId: "session-1",
      event: { eventType: "VIEWER_RESPONSE", role: "assistant", content: "answer" },
      response: { content: "answer", reasoningDetails: [], usage: {} },
      providerConfig: config,
      model,
      route,
    });
    expect(appendSessionEvent).not.toHaveBeenCalled();
    expect(appendSessionEventWithProviderState).toHaveBeenCalledTimes(1);
    expect(persisted.state?.transport).toBe("openrouter");
    expect(persisted.state && "reasoningDetails" in persisted.state ? persisted.state.reasoningDetails : undefined).toEqual([]);
    if (!storedState) throw new Error("Expected explicit empty continuation state to be persisted.");

    const event: SessionEventRecord = {
      id: "empty-event", sessionId: "session-1", sequenceNumber: 1, createdAt: "now",
      eventType: "VIEWER_RESPONSE", role: "assistant", content: "answer",
      metadata: { continuationState: { status: "stored", format: "openrouter-reasoning-details", version: 1 } },
    };
    const hydrated = await hydrateSessionMessageContinuation({
      repository: { getSessionEventProviderState: vi.fn(async () => ({
        ownerId: "empty-event",
        format: storedState!.format,
        formatVersion: storedState!.schemaVersion,
        transport: storedState!.transport,
        replayFingerprint: storedState!.replayFingerprint,
        state: structuredClone(storedState!),
        payloadSha256: "a".repeat(64),
        payloadSizeBytes: JSON.stringify(storedState).length,
        createdAt: "now",
      })) },
      snapshot: snapshot(), config, model, event,
      message: { role: "assistant", content: "answer" },
    });
    expect(hydrated.continuationState?.transport).toBe("openrouter");
    expect(hydrated.continuationState && "reasoningDetails" in hydrated.continuationState ? hydrated.continuationState.reasoningDetails : undefined).toEqual([]);
  });

  it("fails closed when a persisted event says state was stored but the exact binding is missing", async () => {
    const event: SessionEventRecord = {
      id: "event-1", sessionId: "session-1", sequenceNumber: 1, createdAt: "now",
      eventType: "VIEWER_RESPONSE", role: "assistant", content: "answer",
      metadata: { continuationState: { status: "stored", format: "openrouter-reasoning-details", version: 1 } },
    };
    const repository = { getSessionEventProviderState: vi.fn(async () => null) } as Pick<AppRepository, "getSessionEventProviderState">;
    await expect(hydrateSessionMessageContinuation({
      repository,
      snapshot: snapshot(),
      config,
      model,
      event,
      message: { role: "assistant", content: "answer" },
    })).rejects.toThrow("Required provider continuation state is missing");
  });

  it("replays only a state compatible with the frozen route", async () => {
    const captured = captureOpenRouterContinuationState({
      config,
      requestedModelId: model.modelId,
      normalizedEndpoint: "https://openrouter.ai/api/v1",
      reasoningDetails: [...reasoningDetails],
    });
    if (!captured.state) throw new Error("Expected captured state.");
    const event: SessionEventRecord = {
      id: "event-1", sessionId: "session-1", sequenceNumber: 1, createdAt: "now",
      eventType: "VIEWER_RESPONSE", role: "assistant", content: "answer",
      metadata: { continuationState: { status: "stored" } },
    };
    const repository = { getSessionEventProviderState: vi.fn(async () => binding(captured.state!)) } as Pick<AppRepository, "getSessionEventProviderState">;
    const hydrated = await hydrateSessionMessageContinuation({ repository, snapshot: snapshot(), config, model, event, message: { role: "assistant", content: "answer" } });
    expect(hydrated.continuationState).toEqual(captured.state);
    await expect(hydrateSessionMessageContinuation({
      repository,
      snapshot: snapshot(),
      config: { ...config, credentialId: "other" },
      model,
      event,
      message: { role: "assistant", content: "answer" },
    })).rejects.toThrow(SessionContinuationError);
  });
  it("fails closed on an unsupported persisted continuation transport before state hydration or capture", async () => {
    const googleConfig: ProviderConfig = { ...config, id: "google-config", provider: "google", label: "Google" };
    const googleModel: ProviderModel = { ...model, providerConfigId: googleConfig.id, provider: "google", modelId: "gemini-3.8-flash", route: "google:gemini-3.8-flash" };
    const validRoute = captureSessionContinuationRoute(googleConfig, googleModel);
    if (!validRoute) throw new Error("Expected Google continuation route.");
    const malformedSnapshot = {
      ...snapshot(),
      providerConfigId: googleConfig.id,
      credentialId: googleConfig.credentialId,
      provider: "google",
      modelId: googleModel.modelId,
      modelRoute: googleModel.route,
      continuationRoute: { ...validRoute, transport: "future-native" },
    } as unknown as SessionSnapshot;

    expect(() => validateFrozenSessionContinuationRequest(malformedSnapshot, googleConfig, googleModel.modelId))
      .toThrow("Unsupported frozen provider continuation transport.");

    const getSessionEventProviderState = vi.fn();
    const event: SessionEventRecord = {
      id: "event-unsupported", sessionId: "session-1", sequenceNumber: 1, createdAt: "now",
      eventType: "VIEWER_RESPONSE", role: "assistant", content: "answer",
      metadata: { continuationState: { status: "stored" } },
    };
    await expect(hydrateSessionMessageContinuation({
      repository: { getSessionEventProviderState },
      snapshot: malformedSnapshot,
      config: googleConfig,
      model: googleModel,
      event,
      message: { role: "assistant", content: "answer" },
    })).rejects.toThrow("Unsupported frozen provider continuation transport.");
    expect(getSessionEventProviderState).not.toHaveBeenCalled();

    expect(() => captureSessionContinuationState({
      response: { content: "answer", reasoningDetails: structuredClone(googleFixture.providerResponse.candidates[0].content.parts), usage: {} },
      providerConfig: googleConfig,
      model: googleModel,
      route: malformedSnapshot.continuationRoute,
    })).toThrow("Unsupported frozen provider continuation transport.");
  });

  it("freezes, persists and rehydrates Google native thoughtSignature state on the exact Session event", async () => {
    const googleConfig: ProviderConfig = { ...config, id: "google-config", provider: "google", label: "Google" };
    const googleModel: ProviderModel = { ...model, providerConfigId: googleConfig.id, provider: "google", modelId: "gemini-3.8-flash", route: "google:gemini-3.8-flash" };
    const route = captureSessionContinuationRoute(googleConfig, googleModel);
    expect(route).toMatchObject({ transport: "google-native", stateFormat: "google-thought-parts" });
    if (!route) throw new Error("Expected Google continuation route.");
    const googleSnapshot: SessionSnapshot = { ...snapshot(), providerConfigId: googleConfig.id, credentialId: googleConfig.credentialId, provider: "google", modelId: googleModel.modelId, modelRoute: googleModel.route, continuationRoute: route };
    expect(validateFrozenSessionContinuationRoute(googleSnapshot, googleConfig, googleModel)).toEqual(route);

    let storedState: ProviderContinuationStateBinding | undefined;
    const appendSessionEventWithProviderState = vi.fn(async (_sessionId: string, event: SessionEventInput, state: ProviderContinuationState) => {
      storedState = { ownerId: "google-event", format: state.format, formatVersion: state.schemaVersion, transport: state.transport, replayFingerprint: state.replayFingerprint, state: structuredClone(state), payloadSha256: "a".repeat(64), payloadSizeBytes: JSON.stringify(state).length, createdAt: "now" };
      return { ...event, id: "google-event", sessionId: "session-1", sequenceNumber: 1, createdAt: "now" } as SessionEventRecord;
    });
    const parts = structuredClone(googleFixture.providerResponse.candidates[0].content.parts);
    const persisted = await persistSessionAssistantResponse({
      repository: { appendSessionEvent: vi.fn(async () => undefined), appendSessionEventWithProviderState },
      sessionId: "session-1",
      event: { eventType: "VIEWER_RESPONSE", role: "assistant", content: "Visible fixture answer." },
      response: { content: "Visible fixture answer.", reasoningDetails: parts, reasoningSource: "google_thought_parts", usage: {} },
      providerConfig: googleConfig,
      model: googleModel,
      route,
    });
    expect(persisted.state?.transport).toBe("google-native");
    expect(appendSessionEventWithProviderState).toHaveBeenCalledTimes(1);
    if (!storedState) throw new Error("Expected persisted Google state.");
    const event: SessionEventRecord = { id: "google-event", sessionId: "session-1", sequenceNumber: 1, createdAt: "now", eventType: "VIEWER_RESPONSE", role: "assistant", content: "Visible fixture answer.", metadata: { continuationState: { status: "stored" } } };
    const hydrated = await hydrateSessionMessageContinuation({
      repository: { getSessionEventProviderState: vi.fn(async () => storedState!) },
      snapshot: googleSnapshot, config: googleConfig, model: googleModel, event,
      message: { role: "assistant", content: "Visible fixture answer." },
    });
    expect(hydrated.continuationState?.transport).toBe("google-native");
    expect(hydrated.continuationState && "parts" in hydrated.continuationState ? hydrated.continuationState.parts : undefined).toEqual(parts);
  });

  it("fails closed when an Anthropic frozen route loses its append-only prefix policy", () => {
    const anthropicConfig: ProviderConfig = { ...config, id: "anthropic-config", provider: "anthropic", label: "Anthropic", credentialId: "anthropic-credential" };
    const anthropicModel: ProviderModel = { ...model, providerConfigId: anthropicConfig.id, provider: "anthropic", modelId: "claude-fixture", route: "anthropic:claude-fixture" };
    const route = captureSessionContinuationRoute(anthropicConfig, anthropicModel);
    if (!route || route.transport !== "anthropic-native") throw new Error("Expected Anthropic continuation route.");
    const malformedSnapshot = {
      ...snapshot(),
      providerConfigId: anthropicConfig.id,
      credentialId: anthropicConfig.credentialId,
      provider: "anthropic",
      modelId: anthropicModel.modelId,
      modelRoute: anthropicModel.route,
      continuationRoute: { ...route, prefixPolicy: "mutable" },
    } as unknown as SessionSnapshot;

    expect(() => validateFrozenSessionContinuationRequest(malformedSnapshot, anthropicConfig, anthropicModel.modelId))
      .toThrow(SessionContinuationError);
  });

  it("freezes, persists and rehydrates Anthropic thinking blocks on the exact Session event", async () => {
    const anthropicConfig: ProviderConfig = { ...config, id: "anthropic-config", provider: "anthropic", label: "Anthropic", credentialId: "anthropic-credential" };
    const anthropicModel: ProviderModel = { ...model, providerConfigId: anthropicConfig.id, provider: "anthropic", modelId: "claude-fixture", route: "anthropic:claude-fixture" };
    const route = captureSessionContinuationRoute(anthropicConfig, anthropicModel);
    expect(route).toMatchObject({ transport: "anthropic-native", stateFormat: "anthropic-thinking-blocks", prefixPolicy: "append-only" });
    if (!route) throw new Error("Expected Anthropic continuation route.");
    const anthropicSnapshot: SessionSnapshot = {
      ...snapshot(), providerConfigId: anthropicConfig.id, credentialId: anthropicConfig.credentialId, provider: "anthropic",
      modelId: anthropicModel.modelId, modelRoute: anthropicModel.route, continuationRoute: route,
    };
    expect(validateFrozenSessionContinuationRoute(anthropicSnapshot, anthropicConfig, anthropicModel)).toEqual(route);

    let storedState: ProviderContinuationStateBinding | undefined;
    const appendSessionEventWithProviderState = vi.fn(async (_sessionId: string, event: SessionEventInput, state: ProviderContinuationState) => {
      storedState = { ownerId: "anthropic-event", format: state.format, formatVersion: state.schemaVersion, transport: state.transport, replayFingerprint: state.replayFingerprint, state: structuredClone(state), payloadSha256: "a".repeat(64), payloadSizeBytes: JSON.stringify(state).length, createdAt: "now" };
      return { ...event, id: "anthropic-event", sessionId: "session-1", sequenceNumber: 1, createdAt: "now" } as SessionEventRecord;
    });
    const blocks = structuredClone(anthropicFixture.continuationState.blocks);
    const persisted = await persistSessionAssistantResponse({
      repository: { appendSessionEvent: vi.fn(async () => undefined), appendSessionEventWithProviderState },
      sessionId: "session-1",
      event: { eventType: "VIEWER_RESPONSE", role: "assistant", content: "Visible fixture answer." },
      response: { content: "Visible fixture answer.", reasoningDetails: blocks, reasoningSource: "anthropic_thinking_blocks", usage: {} },
      providerConfig: anthropicConfig, model: anthropicModel, route,
    });
    expect(persisted.state?.transport).toBe("anthropic-native");
    expect(appendSessionEventWithProviderState).toHaveBeenCalledTimes(1);
    if (!storedState) throw new Error("Expected persisted Anthropic state.");
    const event: SessionEventRecord = { id: "anthropic-event", sessionId: "session-1", sequenceNumber: 1, createdAt: "now", eventType: "VIEWER_RESPONSE", role: "assistant", content: "Visible fixture answer.", metadata: { continuationState: { status: "stored" } } };
    const hydrated = await hydrateSessionMessageContinuation({
      repository: { getSessionEventProviderState: vi.fn(async () => storedState!) },
      snapshot: anthropicSnapshot, config: anthropicConfig, model: anthropicModel, event,
      message: { role: "assistant", content: "Visible fixture answer." },
    });
    expect(hydrated.continuationState?.transport).toBe("anthropic-native");
    expect(hydrated.continuationState && "blocks" in hydrated.continuationState ? hydrated.continuationState.blocks : undefined).toEqual(blocks);
  });

  it("flags only Anthropic signed continuation when persisted visible content differs from the provider turn", () => {
    const anthropicConfig: ProviderConfig = { ...config, id: "anthropic-config", provider: "anthropic", label: "Anthropic", credentialId: "anthropic-credential" };
    const anthropicModel: ProviderModel = { ...model, providerConfigId: anthropicConfig.id, provider: "anthropic", modelId: "claude-fixture", route: "anthropic:claude-fixture" };
    const anthropicRoute = captureSessionContinuationRoute(anthropicConfig, anthropicModel);
    const openRouterRoute = captureSessionContinuationRoute(config, model);
    expect(requiresAnthropicContinuationStopAfterContentMutation(anthropicRoute, "raw", "sanitized")).toBe(true);
    expect(requiresAnthropicContinuationStopAfterContentMutation(anthropicRoute, "same", "same")).toBe(false);
    expect(requiresAnthropicContinuationStopAfterContentMutation(openRouterRoute, "raw", "sanitized")).toBe(false);
    expect(ANTHROPIC_SANITIZED_TURN_AUTO_STOP_REASON).toContain("Anthropic continuation");
  });

  it("freezes, persists and rehydrates Mistral complete assistant content on the exact Session event", async () => {
    const mistralConfig: ProviderConfig = { ...config, id: "mistral-pc", provider: "mistral", label: "Mistral", credentialId: "mistral-cred" };
    const mistralModel: ProviderModel = { ...model, providerConfigId: mistralConfig.id, provider: "mistral", modelId: "mistral-large-latest", route: "mistral:mistral-large-latest" };
    const route = captureSessionContinuationRoute(mistralConfig, mistralModel);
    expect(route).toMatchObject({ transport: "mistral-native", stateFormat: "mistral-assistant-content" });
    if (!route) throw new Error("Expected Mistral continuation route.");
    const mistralSnapshot: SessionSnapshot = {
      ...snapshot(), providerConfigId: mistralConfig.id, credentialId: mistralConfig.credentialId, provider: "mistral",
      modelId: mistralModel.modelId, modelRoute: mistralModel.route, continuationRoute: route,
    };
    expect(validateFrozenSessionContinuationRoute(mistralSnapshot, mistralConfig, mistralModel)).toEqual(route);

    let storedState: ProviderContinuationStateBinding | undefined;
    const appendSessionEventWithProviderState = vi.fn(async (_sessionId: string, event: SessionEventInput, state: ProviderContinuationState) => {
      storedState = { ownerId: "mistral-event", format: state.format, formatVersion: state.schemaVersion, transport: state.transport, replayFingerprint: state.replayFingerprint, state: structuredClone(state), payloadSha256: "a".repeat(64), payloadSizeBytes: JSON.stringify(state).length, createdAt: "now" };
      return { ...event, id: "mistral-event", sessionId: "session-1", sequenceNumber: 1, createdAt: "now" } as SessionEventRecord;
    });
    const chunks = structuredClone(mistralFixture.continuationState.content);
    const persisted = await persistSessionAssistantResponse({
      repository: { appendSessionEvent: vi.fn(async () => undefined), appendSessionEventWithProviderState },
      sessionId: "session-1",
      event: { eventType: "VIEWER_RESPONSE", role: "assistant", content: "final" },
      response: { content: "final", reasoningContent: "reasoning", reasoningDetails: chunks, reasoningSource: "mistral_thinking", usage: {} },
      providerConfig: mistralConfig, model: mistralModel, route,
    });
    expect(persisted.state?.transport).toBe("mistral-native");
    expect(appendSessionEventWithProviderState).toHaveBeenCalledTimes(1);
    if (!storedState) throw new Error("Expected persisted Mistral state.");
    const event: SessionEventRecord = { id: "mistral-event", sessionId: "session-1", sequenceNumber: 1, createdAt: "now", eventType: "VIEWER_RESPONSE", role: "assistant", content: "final", metadata: { continuationState: { status: "stored" } } };
    const hydrated = await hydrateSessionMessageContinuation({
      repository: { getSessionEventProviderState: vi.fn(async () => storedState!) },
      snapshot: mistralSnapshot, config: mistralConfig, model: mistralModel, event,
      message: { role: "assistant", content: "final" },
    });
    expect(hydrated.continuationState?.transport).toBe("mistral-native");
    expect(hydrated.continuationState && "content" in hydrated.continuationState ? hydrated.continuationState.content : undefined).toEqual(chunks);
  });

  it("freezes, stores and rehydrates exact Z.AI continuation only on the matching Session route", async () => {
    const zai = { ...config, provider: "zai" as const };
    const zaiModel = { ...model, provider: "zai" as const, modelId: "glm-5.2", route: "zai:glm-5.2" };
    const route = captureSessionContinuationRoute(zai, zaiModel);
    expect(route?.transport).toBe("zai-direct");
    expect(captureSessionContinuationRoute(zai, { ...zaiModel, modelId: "glm-4.6" })).toBeUndefined();
    const response = { content: "Final", reasoningContent: "  exact \n reasoning  ", reasoningSource: "zai_reasoning_content", finishReason: "stop", usage: {} };
    const event: SessionEventRecord = {
      id: "zai-answer", sessionId: "session-1", sequenceNumber: 1, createdAt: "now",
      eventType: "VIEWER_RESPONSE", role: "assistant", content: "Final", metadata: { continuationState: { status: "stored" } },
    };
    const appendSessionEventWithProviderState = vi.fn(async () => event);
    const persisted = await persistSessionAssistantResponse({
      repository: { appendSessionEvent: vi.fn(), appendSessionEventWithProviderState },
      sessionId: event.sessionId, event, response, providerConfig: zai, model: zaiModel, route,
    });
    expect(persisted.state).toMatchObject({ transport: "zai-direct", reasoningContent: response.reasoningContent });
    expect(appendSessionEventWithProviderState).toHaveBeenCalledOnce();
    const state = persisted.state!;
    const binding: ProviderContinuationStateBinding = {
      ownerId: event.id, format: state.format, formatVersion: 1, transport: state.transport,
      replayFingerprint: state.replayFingerprint, state: structuredClone(state),
      payloadSha256: "test", payloadSizeBytes: 100, createdAt: "now",
    };
    const hydrate = (content: string, frozen = route) => hydrateSessionMessageContinuation({
      repository: { getSessionEventProviderState: async () => binding },
      snapshot: { ...snapshot(), continuationRoute: frozen },
      config: zai, model: zaiModel, event, message: { role: "assistant", content },
    });
    await expect(hydrate("Final")).resolves.toMatchObject({ continuationState: state });
    await expect(hydrate("Changed")).rejects.toThrow(/does not match/);
    const legacy = await hydrateSessionMessageContinuation({
      repository: { getSessionEventProviderState: vi.fn() }, snapshot: { ...snapshot(), continuationRoute: undefined },
      config: zai, model: zaiModel, event, message: { role: "assistant", content: "Final" },
    });
    expect(legacy.continuationState).toBeUndefined();
    expect(captureSessionContinuationState({ response: { ...response, finishReason: "length" }, providerConfig: zai, model: zaiModel, route })).toEqual({});
    expect(captureSessionContinuationState({
      response: { ...response, zaiReasoningVisibleContent: "Changed by controller" },
      providerConfig: zai, model: zaiModel, route,
    })).toMatchObject({ issue: { code: "incompatible_replay" } });
    expect(captureSessionContinuationState({ response: { ...response, reasoningSource: "openai_reasoning" }, providerConfig: zai, model: zaiModel, route })).toEqual({});
  });

});

it("retains accepted Custom RV reasoning after losing the preview, excluding non-RV calls", async () => {
  const {connectThinkingHistory,setThinkingRetention}=await import("../providers/thinkingHistory");
  const {clearDisplayThinking}=await import("../providers/displayThinking");
  const save=vi.fn(async()=>true);
  await connectThinkingHistory({list:async()=>[],read:async()=>undefined,save});
  setThinkingRetention(true);
  try {
    for(const displayViewerThinking of [false,true]) {
      clearDisplayThinking();
      await persistSessionAssistantResponse({
        repository:{appendSessionEvent:async()=>{}},sessionId:"session",displayViewerThinking,
        event:{eventType:"VIEWER_RESPONSE",role:"assistant",content:"answer",metadata:{attemptId:"attempt"}},
        response:{content:"answer",reasoningContent:"accepted",usage:{}},
        providerConfig:{...config,provider:"custom_openai"},model:{...model,provider:"custom_openai"}
      });
    }
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith("rv:attempt","session","accepted");
  } finally {clearDisplayThinking();await connectThinkingHistory();}
});
