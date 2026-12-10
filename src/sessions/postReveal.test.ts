import type { AppRepository } from "../storage/repository";
import { parsePostRevealTranscript } from "./postRevealTranscript";
import { workflowTestRepository } from "../testing/workflowRepository";
import { afterEach, describe, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class {} }));
vi.mock("../providers/native", async importOriginal => ({
  ...await importOriginal<typeof import("../providers/native")>(),
  discoverOpenRouterModelEndpoints: vi.fn(async () => ({ data: { endpoints: [
    { tag: "test/large", context_length: 262_144, max_completion_tokens: 65_536 },
  ] } })),
}));
afterEach(() => {
  invoke.mockReset();
  vi.unstubAllGlobals();
});
import { automaticPostRevealReviewRequest, findCompletedAutomaticViewerReview, findCompletedAutomaticViewerReviewRecord, runAutomaticPostRevealReview, sendMonitorPostRevealReview, sendPostRevealTurn, supportedAutomaticPostRevealReviewRequests } from "./postReveal";
import type { ProviderConfig, ProviderMessage, ProviderModel } from "../providers/types";
import { ProviderCallError } from "../providers/providerError";
import googleFixture from "../providers/continuation-fixtures/google-thought-signature.json";
import { captureGoogleContinuationState } from "../providers/googleContinuation";
import { captureOpenRouterContinuationState } from "../providers/openRouterContinuation";
import { serializePostRevealTurn } from "./postRevealTranscript";

const config: ProviderConfig = { id: "pc", provider: "openrouter", label: "P", credentialId: "cred", enabled: true, createdAt: "now", updatedAt: "now" };
const model: ProviderModel = { providerConfigId: "pc", provider: "openrouter", modelId: "viewer", displayName: "Viewer", route: "openrouter:viewer", capabilities: { inputModalities: ["text"], outputModalities: ["text"], supportsVision: false, supportsStreaming: true, reasoning: { supported: false, efforts: [], confidence: "unknown" }, temperature: { supported: false, confidence: "unknown" }, supportedParameters: [], contextTokens: 100_000, maxOutputTokens: 4096, source: "provider", capturedAt: "now" }, pricing: {}, recommended: false, rawMetadata: {}, refreshedAt: "now" };

describe("post-reveal discussion", () => {
  const expectedPolishRequest = `Dziękuję za wykonaną sesję — świetna robota. Część ślepa została zakończona i zapieczętowana. Teraz przechodzimy do ujawnienia celu.

Porównaj zapieczętowany zapis części ślepej z ujawnionym celem. Wskaż konkretnie: co było trafne, częściowo trafne lub nietrafne, co warto poprawić w następnych sesjach oraz co już działa dobrze.

Pamiętaj, że Reveal może nie opisywać wyczerpująco całego otoczenia celu. Szczegół zgodny z celem lub jego bezpośrednim otoczeniem, lecz niepotwierdzony w Revealu, oznacz jako prawdopodobną, ale niezweryfikowaną zgodność kontekstową — nie jako potwierdzone trafienie ani błąd. Największą wagę przypisuj opisowi głównego celu; trafne otoczenie traktuj jako mniej ważne wsparcie. Informacje sprzeczne z Revelem uznaj za nietrafne i nie zawyżaj oceny na podstawie samej wiedzy ogólnej.

Opisz również własne doświadczenie percepcyjne z tej sesji. Wskaż, jakie wrażenia, odczucia i cechy pola towarzyszyły elementom, które po Revealu okazały się trafnie, częściowo trafnie lub nietrafnie rozpoznane. Zaznacz, które sygnały pomogły Ci rozróżnić elementy celu, które były niejasne albo mylące oraz czy zauważyłeś cechy percepcyjne niewystępujące wcześniej w Twoich wskazówkach. Na tym etapie przedstaw wyłącznie obserwacje wynikające z własnego doświadczenia w tej sesji.

Wyraźnie oddziel analizę po Revealu od wcześniejszych danych blind i nie dopisuj nowych percepcji do zapieczętowanej części sesji.`;
  const expectedEnglishRequest = `Thank you for completing the session — excellent work. The blind portion has ended and has been sealed. We will now proceed to the target Reveal.

Compare the sealed blind-session record with the revealed target. Identify specifically what was accurate, partly accurate, or inaccurate, what should be improved in future sessions, and what already works well.

Remember that the Reveal may not exhaustively describe the target’s entire surroundings. A detail consistent with the target or its immediate surroundings but not confirmed by the Reveal should be classified as plausible but unverified contextual correspondence—not as either a confirmed hit or an error. Give the greatest weight to the principal target and treat accurate surrounding context as lower-weight supporting evidence. Treat details contradicted by the Reveal as inaccurate, and do not inflate the assessment using general knowledge alone.

Also describe your own perceptual experience during this session. Identify what impressions, sensations, and field characteristics accompanied elements that, after the Reveal, proved accurately, partly accurately, or inaccurately recognized. Indicate which signals helped you distinguish target elements, which were unclear or misleading, and whether you noticed perceptual characteristics not previously represented in your guidance. At this stage, provide only observations grounded in your own experience during this session.

Clearly separate this post-Reveal analysis from the earlier blind data and do not add new perceptions to the sealed session record.`;

  it("returns the exact canonical Polish automatic Viewer review request", () => {
    expect(automaticPostRevealReviewRequest("pl")).toBe(expectedPolishRequest);
  });

  it("returns the exact canonical English automatic Viewer review request", () => {
    expect(automaticPostRevealReviewRequest("en")).toBe(expectedEnglishRequest);
  });

  it("adds the courtesy transition exactly once", () => {
    expect(automaticPostRevealReviewRequest("pl").split("Dziękuję za wykonaną sesję — świetna robota.")).toHaveLength(2);
    expect(automaticPostRevealReviewRequest("en").split("Thank you for completing the session — excellent work.")).toHaveLength(2);
  });

  it("adds only the requested perceptual-experience paragraph and never includes the Field Lexicon in Review", () => {
    const pl = automaticPostRevealReviewRequest("pl");
    const en = automaticPostRevealReviewRequest("en");
    expect(pl).toContain("Opisz również własne doświadczenie percepcyjne z tej sesji.");
    expect(en).toContain("Also describe your own perceptual experience during this session.");
    expect(pl).not.toContain("Nie twórz jeszcze nowej wersji Przewodnika Pola");
    expect(en).not.toContain("Do not create a new Field Guide version yet");
    expect(pl).not.toContain("Słownik Percepcyjny Pola");
    expect(en).not.toContain("Field Perception Lexicon");
  });

  it.each(["pl", "en"] as const)("recognizes all historical and current %s automatic Viewer review requests by exact match", (language) => {
    const requests = supportedAutomaticPostRevealReviewRequests(language);
    const [currentRequest] = requests;
    expect(currentRequest).toBe(automaticPostRevealReviewRequest(language));
    expect(requests).toHaveLength(3);

    for (const request of requests) {
      const transcript = `${serializePostRevealTurn("user", request)}${serializePostRevealTurn("assistant", `Stored ${language} review`)}`;
      expect(findCompletedAutomaticViewerReview(transcript, language)).toBe(`Stored ${language} review`);
      expect(findCompletedAutomaticViewerReviewRecord(transcript, language)).toEqual({ request, content: `Stored ${language} review` });
    }

    const incompleteNearMatch = `${serializePostRevealTurn("user", `${currentRequest.slice(0, -1)}?`)}${serializePostRevealTurn("assistant", "Must not match")}`;
    expect(findCompletedAutomaticViewerReview(incompleteNearMatch, language)).toBeNull();
  });
  it("applies exact reasoning max only to automatic Review recovery when the route advertises support", async () => {
    let transcript = "";
    const recoveryModel: ProviderModel = {
      ...model,
      capabilities: {
        ...model.capabilities,
        maxOutputTokens: 65_536,
        reasoning: { supported: true, efforts: ["high"], supportsMaxTokens: true, confidence: "provider_metadata" },
      },
    };
    const repository = workflowTestRepository({
      getSessionSnapshot: vi.fn().mockResolvedValue({ schemaVersion: 1, providerConfigId: "pc", modelId: "viewer", sessionLanguage: "en", capabilitySnapshot: { reasoning: { supportsMaxTokens: true } }, generationSettings: { requested: { reasoningEffort: "high" }, effective: {}, omitted: [] } }),
      getReveal: vi.fn().mockResolvedValue({ source: "external_text", text: "Stone lighthouse", hash: "h" }),
      getViewerEvidence: vi.fn().mockResolvedValue("tall hard structure"),
      listTargetClarifications: vi.fn().mockResolvedValue([]),
      appendPostRevealTurn: vi.fn(async (_id: string, role: "user" | "assistant" | "monitor", content: string) => {
        transcript += `${JSON.stringify({ role, content })}\n`;
        return transcript;
      }),
    });
    const chat = vi.fn()
      .mockResolvedValueOnce({ content: "", reasoningContent: "long reasoning", finishReason: "length", usage: {} })
      .mockResolvedValueOnce({ content: "Complete review", finishReason: "stop", usage: {} });
    await sendPostRevealTurn({ repository, sessionId: "s", existingTranscript: "", providerConfig: config, model: recoveryModel, content: automaticPostRevealReviewRequest("en"), chat });
    expect(chat).toHaveBeenCalledTimes(2);
    expect(chat.mock.calls[0][0].settings.effective).toMatchObject({ reasoningEffort: "high", maxOutputTokens: 32768 });
    expect(chat.mock.calls[0][0].settings.effective.reasoningMaxTokens).toBeUndefined();
    expect(chat.mock.calls[1][0].settings.effective).toMatchObject({ reasoningMaxTokens: 10_000, maxOutputTokens: 49_152 });
    expect(chat.mock.calls[1][0].settings.effective.reasoningEffort).toBeUndefined();
    expect(chat.mock.calls[1][0].messages.at(-1)?.content).toContain("[ANALYTICAL OUTPUT RECOVERY]");
    expect(chat.mock.calls[1][0].messages.at(-1)?.content).toContain("Focus only on the required analysis");
  });

  it("persists after-feedback turns separately and labels sealed evidence read-only", async () => {
    let transcript = "";
    const repository = workflowTestRepository({
      getSessionSnapshot: vi.fn().mockResolvedValue({ schemaVersion: 1, providerConfigId: "pc", modelId: "viewer", sessionLanguage: "en" }),
      getReveal: vi.fn().mockResolvedValue({ source: "external_text", text: "Stone lighthouse", hash: "h" }),
      getViewerEvidence: vi.fn().mockResolvedValue("tall hard structure"),
      listTargetClarifications: vi.fn().mockResolvedValue([]),
      appendPostRevealTurn: vi.fn(async (_id: string, role: "user" | "assistant" | "monitor", content: string) => {
        transcript += `${JSON.stringify({ role, content })}\n`;
        return transcript;
      }),
    });
    const chat = vi.fn(async ({ messages }) => ({ content: "My blind structure description overlaps the lighthouse shape.", usage: {}, messages }));
    const result = await sendPostRevealTurn({ repository, sessionId: "s", existingTranscript: "", providerConfig: config, model, content: "Compare my session with the feedback.", chat });
    const request = chat.mock.calls[0][0];
    expect(JSON.stringify(request.messages)).toContain("SEALED PRE-REVEAL EVIDENCE — READ ONLY");
    expect(JSON.stringify(request.messages)).toContain("Stone lighthouse");
    expect(repository.appendPostRevealTurn).toHaveBeenNthCalledWith(1, "s", "user", "Compare my session with the feedback.");
    expect(repository.appendPostRevealTurn).toHaveBeenNthCalledWith(2, "s", "assistant", expect.stringContaining("lighthouse"));
    expect(result.transcript).toContain('"role":"assistant"');
  });


  it("rehydrates exact post-Reveal OpenRouter state and atomically stores the next assistant state", async () => {
    const prior = captureOpenRouterContinuationState({
      config,
      requestedModelId: model.modelId,
      normalizedEndpoint: "https://openrouter.ai/api/v1",
      reasoningDetails: [{ type: "reasoning.text", text: "prior state without id or format", index: 0 }],
    });
    if (!prior.state) throw new Error("Expected prior state.");
    const existingTranscript = `${serializePostRevealTurn("user", "First post-Reveal question")}${serializePostRevealTurn("assistant", "First answer")}`;
    let transcript = existingTranscript;
    const appendPostRevealTurnWithProviderState = vi.fn(async (_id: string, content: string) => {
      transcript += serializePostRevealTurn("assistant", content);
      return transcript;
    });
    const repository = workflowTestRepository({
      getSessionSnapshot: vi.fn().mockResolvedValue({
        schemaVersion: 4,
        providerConfigId: "pc", credentialId: "cred", provider: "openrouter", modelId: "viewer", modelRoute: "openrouter:viewer", sessionLanguage: "en",
        continuationRoute: { transport: "openrouter", normalizedEndpoint: "https://openrouter.ai/api/v1", providerConfigId: "pc", credentialId: "cred", requestedModelId: "viewer", stateFormat: "openrouter-reasoning-details", stateFormatVersion: 1 },
      }),
      getReveal: vi.fn().mockResolvedValue({ source: "external_text", text: "Lighthouse", hash: "h" }),
      getViewerEvidence: vi.fn().mockResolvedValue("tall hard structure"),
      listTargetClarifications: vi.fn().mockResolvedValue([]),
      listSessionEvents: vi.fn().mockResolvedValue([{
        id: "post-event-1", sessionId: "s", sequenceNumber: 10, createdAt: "now", eventType: "POST_REVEAL_ASSISTANT", role: "assistant", content: "First answer",
        metadata: { continuationState: { status: "stored", format: "openrouter-reasoning-details", version: 1 } },
      }]),
      getSessionEventProviderState: vi.fn().mockResolvedValue({ ownerId: "post-event-1", format: prior.state.format, formatVersion: 1, transport: "openrouter", replayFingerprint: prior.state.replayFingerprint, state: prior.state, payloadSha256: "a".repeat(64), payloadSizeBytes: 1, createdAt: "now" }),
      appendPostRevealTurn: vi.fn(async (_id: string, role: "user" | "assistant" | "monitor", content: string) => {
        transcript += serializePostRevealTurn(role, content);
        return transcript;
      }),
      appendPostRevealTurnWithProviderState,
    });
    const chat = vi.fn(async ({ messages }: { messages: ProviderMessage[] }) => {
      const priorAssistant = messages.find((message) => message.role === "assistant" && message.content === "First answer");
      expect(priorAssistant?.continuationState).toEqual(prior.state);
      return {
        content: "Second answer",
        reasoningDetails: [{ type: "reasoning.text", signature: "sig-post-reveal", text: null }],
        usage: {},
      };
    });
    await sendPostRevealTurn({ repository: repository as never, sessionId: "s", existingTranscript, providerConfig: config, model, content: "Second question", chat: chat as never });
    expect(appendPostRevealTurnWithProviderState).toHaveBeenCalledTimes(1);
    expect(repository.getSessionEventProviderState).toHaveBeenCalledWith("post-event-1");
  });



  it("rehydrates and stores Google native thoughtSignature during post-Reveal discussion", async () => {
    const googleConfig: ProviderConfig = { ...config, id: "google-pc", provider: "google", label: "Google" };
    const googleModel: ProviderModel = { ...model, providerConfigId: "google-pc", provider: "google", modelId: "gemini-3.8-flash", route: "google:gemini-3.8-flash" };
    const parts = structuredClone(googleFixture.providerResponse.candidates[0].content.parts);
    const prior = captureGoogleContinuationState({ config: googleConfig, requestedModelId: googleModel.modelId, normalizedEndpoint: "https://generativelanguage.googleapis.com/v1beta", parts });
    if (!prior.state) throw new Error("Expected Google prior state.");
    const existingTranscript = `${serializePostRevealTurn("user", "First post-Reveal question")}${serializePostRevealTurn("assistant", "Visible fixture answer.")}`;
    let transcript = existingTranscript;
    const appendPostRevealTurnWithProviderState = vi.fn(async (_id: string, content: string) => { transcript += serializePostRevealTurn("assistant", content); return transcript; });
    const repository = workflowTestRepository({
      getSessionSnapshot: vi.fn().mockResolvedValue({
        schemaVersion: 4, providerConfigId: "google-pc", credentialId: "cred", provider: "google", modelId: "gemini-3.8-flash", modelRoute: "google:gemini-3.8-flash", sessionLanguage: "en",
        continuationRoute: { transport: "google-native", normalizedEndpoint: "https://generativelanguage.googleapis.com/v1beta", providerConfigId: "google-pc", credentialId: "cred", requestedModelId: "gemini-3.8-flash", stateFormat: "google-thought-parts", stateFormatVersion: 1 },
      }),
      getReveal: vi.fn().mockResolvedValue({ source: "external_text", text: "Lighthouse", hash: "h" }),
      getViewerEvidence: vi.fn().mockResolvedValue("tall hard structure"),
      listTargetClarifications: vi.fn().mockResolvedValue([]),
      listSessionEvents: vi.fn().mockResolvedValue([{ id: "post-google-1", sessionId: "s", sequenceNumber: 10, createdAt: "now", eventType: "POST_REVEAL_ASSISTANT", role: "assistant", content: "Visible fixture answer.", metadata: { continuationState: { status: "stored", format: "google-thought-parts", version: 1 } } }]),
      getSessionEventProviderState: vi.fn().mockResolvedValue({ ownerId: "post-google-1", format: prior.state.format, formatVersion: 1, transport: "google-native", replayFingerprint: prior.state.replayFingerprint, state: prior.state, payloadSha256: "a".repeat(64), payloadSizeBytes: 1, createdAt: "now" }),
      appendPostRevealTurn: vi.fn(async (_id: string, role: "user" | "assistant" | "monitor", content: string) => { transcript += serializePostRevealTurn(role, content); return transcript; }),
      appendPostRevealTurnWithProviderState,
    });
    const chat = vi.fn(async ({ messages }: { messages: ProviderMessage[] }) => {
      const priorAssistant = messages.find((message) => message.role === "assistant" && message.content === "Visible fixture answer.");
      expect(priorAssistant?.continuationState).toEqual(prior.state);
      return { content: "Visible fixture answer.", reasoningDetails: parts, reasoningSource: "google_thought_parts", usage: {} };
    });
    await sendPostRevealTurn({ repository: repository as never, sessionId: "s", existingTranscript, providerConfig: googleConfig, model: googleModel, content: "Second question", chat: chat as never });
    expect(appendPostRevealTurnWithProviderState).toHaveBeenCalledTimes(1);
  });


  it("keeps Anthropic post-Reveal discussion text-only because supplementary clarifications can change the signed prefix", async () => {
    const anthropicConfig: ProviderConfig = { ...config, id: "anthropic-pc", provider: "anthropic", label: "Anthropic" };
    const anthropicModel: ProviderModel = { ...model, providerConfigId: "anthropic-pc", provider: "anthropic", modelId: "claude-fixture", route: "anthropic:claude-fixture" };
    let transcript = `${serializePostRevealTurn("user", "First question")}${serializePostRevealTurn("assistant", "First answer")}`;
    const repository = workflowTestRepository({
      getSessionSnapshot: vi.fn().mockResolvedValue({
        schemaVersion: 4, providerConfigId: "anthropic-pc", credentialId: "cred", provider: "anthropic", modelId: "claude-fixture", modelRoute: "anthropic:claude-fixture", sessionLanguage: "en",
        continuationRoute: { transport: "anthropic-native", normalizedEndpoint: "https://api.anthropic.com/v1", providerConfigId: "anthropic-pc", credentialId: "cred", requestedModelId: "claude-fixture", stateFormat: "anthropic-thinking-blocks", stateFormatVersion: 1, prefixPolicy: "append-only" },
      }),
      getReveal: vi.fn().mockResolvedValue({ source: "external_text", text: "Lighthouse", hash: "h" }),
      getViewerEvidence: vi.fn().mockResolvedValue("tall hard structure"),
      listTargetClarifications: vi.fn().mockResolvedValue([{ id: "c1", sessionId: "s", content: "New clarification", createdAt: "now" }]),
      appendPostRevealTurn: vi.fn(async (_id: string, role: "user" | "assistant" | "monitor", content: string) => { transcript += serializePostRevealTurn(role, content); return transcript; }),
    });
    const chat = vi.fn(async ({ messages }: { messages: ProviderMessage[] }) => {
      expect(messages.some((message) => message.continuationState?.transport === "anthropic-native")).toBe(false);
      return { content: "Text-only Anthropic post-Reveal answer.", usage: {} };
    });
    await sendPostRevealTurn({ repository: repository as never, sessionId: "s", existingTranscript: transcript, providerConfig: anthropicConfig, model: anthropicModel, content: "Second question", chat: chat as never });
    expect(chat).toHaveBeenCalledTimes(1);
    expect(repository.appendPostRevealTurn).toHaveBeenCalled();
  });

  it("fails closed when a frozen post-Reveal assistant turn has no matching Session event", async () => {
    const existingTranscript = `${serializePostRevealTurn("user", "First question")}${serializePostRevealTurn("assistant", "Persisted assistant answer")}`;
    const repository = workflowTestRepository({
      getSessionSnapshot: vi.fn().mockResolvedValue({
        schemaVersion: 4, providerConfigId: "pc", credentialId: "cred", provider: "openrouter", modelId: "viewer", modelRoute: "openrouter:viewer", sessionLanguage: "en",
        continuationRoute: { transport: "openrouter", normalizedEndpoint: "https://openrouter.ai/api/v1", providerConfigId: "pc", credentialId: "cred", requestedModelId: "viewer", stateFormat: "openrouter-reasoning-details", stateFormatVersion: 1 },
      }),
      getReveal: vi.fn().mockResolvedValue({ source: "external_text", text: "Lighthouse", hash: "h" }),
      getViewerEvidence: vi.fn().mockResolvedValue("tall hard structure"),
      listTargetClarifications: vi.fn().mockResolvedValue([]),
      listSessionEvents: vi.fn().mockResolvedValue([]),
      getSessionEventProviderState: vi.fn(),
      appendPostRevealTurnWithProviderState: vi.fn(),
      appendPostRevealTurn: vi.fn(),
    });
    const chat = vi.fn().mockResolvedValue({ content: "must not run", usage: {} });

    await expect(sendPostRevealTurn({
      repository: repository as never,
      sessionId: "s",
      existingTranscript,
      providerConfig: config,
      model,
      content: "Second question",
      chat: chat as never,
    })).rejects.toThrow("assistant turn without a matching persisted Session event");

    expect(chat).not.toHaveBeenCalled();
    expect(repository.appendPostRevealTurn).not.toHaveBeenCalled();
    expect(repository.getSessionEventProviderState).not.toHaveBeenCalled();
  });

  it("marks malformed post-Reveal state invalid and blocks the next call before dispatch", async () => {
    let transcript = "";
    const events: Array<{ id: string; sessionId: string; sequenceNumber: number; createdAt: string; eventType: string; role?: "assistant"; content?: string; metadata?: Record<string, unknown> }> = [];
    const repository = workflowTestRepository({
      getSessionSnapshot: vi.fn().mockResolvedValue({
        schemaVersion: 4, providerConfigId: "pc", credentialId: "cred", provider: "openrouter", modelId: "viewer", modelRoute: "openrouter:viewer", sessionLanguage: "en",
        continuationRoute: { transport: "openrouter", normalizedEndpoint: "https://openrouter.ai/api/v1", providerConfigId: "pc", credentialId: "cred", requestedModelId: "viewer", stateFormat: "openrouter-reasoning-details", stateFormatVersion: 1 },
      }),
      getReveal: vi.fn().mockResolvedValue({ source: "external_text", text: "Lighthouse", hash: "h" }),
      getViewerEvidence: vi.fn().mockResolvedValue("tall hard structure"),
      listTargetClarifications: vi.fn().mockResolvedValue([]),
      listSessionEvents: vi.fn(async () => events),
      getSessionEventProviderState: vi.fn().mockResolvedValue(null),
      appendPostRevealTurnWithProviderState: vi.fn(),
      appendPostRevealTurn: vi.fn(async (_id: string, role: "user" | "assistant" | "monitor", content: string, metadata?: Record<string, unknown>) => {
        transcript += serializePostRevealTurn(role, content);
        if (role === "assistant") {
          events.push({ id: `event-${events.length + 1}`, sessionId: "s", sequenceNumber: events.length + 1, createdAt: "now", eventType: "POST_REVEAL_ASSISTANT", role: "assistant", content, metadata });
        }
        return transcript;
      }),
    });
    const malformedChat = vi.fn().mockResolvedValue({
      content: "Visible answer survives",
      reasoningDetails: [{ type: "reasoning.text", text: "private", format: "future-format-v9", index: 0 }],
      usage: {},
    });
    await expect(sendPostRevealTurn({ repository: repository as never, sessionId: "s", existingTranscript: "", providerConfig: config, model, content: "First question", chat: malformedChat as never }))
      .rejects.toThrow("failed validation");
    expect(events[0]?.metadata).toEqual(expect.objectContaining({ continuationState: expect.objectContaining({ status: "invalid" }) }));
    expect(transcript).toContain("Visible answer survives");

    const secondChat = vi.fn().mockResolvedValue({ content: "must not run", usage: {} });
    await expect(sendPostRevealTurn({ repository: repository as never, sessionId: "s", existingTranscript: transcript, providerConfig: config, model, content: "Second question", chat: secondChat as never }))
      .rejects.toThrow("invalid provider continuation state");
    expect(secondChat).not.toHaveBeenCalled();
  });

  it("automatically stores the Viewer review first and the Monitor review second", async () => {
    let transcript = "";
    const repository = workflowTestRepository({
      getSessionSnapshot: vi.fn().mockResolvedValue({ schemaVersion: 1,
        providerConfigId: "pc", modelId: "viewer", sessionLanguage: "pl", workspaceId: "workspace",
        monitor: { providerConfigId: "pc-monitor", modelId: "monitor", effectivePrompt: "Monitor prompt" },
      }),
      getReveal: vi.fn().mockResolvedValue({ source: "external_text", text: "Kamienna latarnia", hash: "h" }),
      getViewerEvidence: vi.fn().mockResolvedValue("twarda wysoka struktura"),
      listTargetClarifications: vi.fn().mockResolvedValue([]),
      listMonitorRuns: vi.fn().mockResolvedValue([{ id: "run", sessionId: "s" }]),
      listMonitorInterventions: vi.fn().mockResolvedValue([{ sequenceNumber: 1, decision: "intervene", commandText: "Opisz strukturę." }]),
      appendPostRevealTurn: vi.fn(async (_id: string, role: "user" | "assistant" | "monitor", content: string) => {
        transcript += `${JSON.stringify({ role, content })}\n`;
        return transcript;
      }),
    });
    const monitorConfig: ProviderConfig = { ...config, id: "pc-monitor", label: "Monitor" };
    const monitorModel: ProviderModel = { ...model, providerConfigId: "pc-monitor", modelId: "monitor", displayName: "Monitor", route: "openrouter:monitor" };
    const chat = vi.fn(async ({ config: usedConfig }: { config: ProviderConfig }) => ({ content: usedConfig.id === "pc" ? "Ocena Viewera" : "Ocena Monitora", usage: {} }));
    const order: string[] = [];
    repository.appendPostRevealTurn.mockImplementation(async (_id: string, role: "user" | "assistant" | "monitor", content: string) => {
      order.push(role);
      transcript += `${JSON.stringify({ role, content })}\n`;
      return transcript;
    });

    const result = await runAutomaticPostRevealReview({
      repository: repository as never,
      sessionId: "s",
      viewer: { providerConfig: config, model },
      monitor: { providerConfig: monitorConfig, model: monitorModel },
      chat: chat as never,
      afterViewerReview: async ({ content }) => { order.push(`reflection:${content}`); },
    });

    expect(repository.appendPostRevealTurn).toHaveBeenNthCalledWith(1, "s", "user", automaticPostRevealReviewRequest("pl"));
    expect(repository.appendPostRevealTurn).toHaveBeenNthCalledWith(2, "s", "assistant", "Ocena Viewera");
    expect(repository.appendPostRevealTurn).toHaveBeenNthCalledWith(3, "s", "monitor", "Ocena Monitora");
    expect(order).toEqual(["user", "assistant", "reflection:Ocena Viewera", "monitor"]);
    expect(result).toContain('"role":"monitor"');
  });

  it("keeps the already persisted Viewer review when the Monitor call fails", async () => {
    let transcript = "";
    const repository = workflowTestRepository({
      getSessionSnapshot: vi.fn().mockResolvedValue({ schemaVersion: 1,
        providerConfigId: "pc", modelId: "viewer", sessionLanguage: "en", workspaceId: "workspace",
        monitor: { providerConfigId: "pc-monitor", modelId: "monitor", effectivePrompt: "Monitor prompt" },
      }),
      getReveal: vi.fn().mockResolvedValue({ source: "external_text", text: "Lighthouse", hash: "h" }),
      getViewerEvidence: vi.fn().mockResolvedValue("tall hard structure"),
      listTargetClarifications: vi.fn().mockResolvedValue([]),
      listMonitorRuns: vi.fn().mockResolvedValue([{ id: "run", sessionId: "s" }]),
      listMonitorInterventions: vi.fn().mockResolvedValue([]),
      appendPostRevealTurn: vi.fn(async (_id: string, role: "user" | "assistant" | "monitor", content: string) => {
        transcript += `${JSON.stringify({ role, content })}\n`;
        return transcript;
      }),
    });
    const monitorConfig: ProviderConfig = { ...config, id: "pc-monitor", label: "Monitor" };
    const monitorModel: ProviderModel = { ...model, providerConfigId: "pc-monitor", modelId: "monitor", displayName: "Monitor", route: "openrouter:monitor" };
    const chat = vi.fn(async ({ config: usedConfig }: { config: ProviderConfig }) => {
      if (usedConfig.id === "pc-monitor") throw new Error("monitor unavailable");
      return { content: "Viewer review remains saved", usage: {} };
    });
    await expect(runAutomaticPostRevealReview({ repository: repository as never, sessionId: "s", viewer: { providerConfig: config, model }, monitor: { providerConfig: monitorConfig, model: monitorModel }, chat: chat as never })).rejects.toThrow("monitor unavailable");
    expect(transcript).toContain("Viewer review remains saved");
    expect(transcript).not.toContain('"role":"monitor"');
  });

  it("retries one reasoning-only Viewer review without duplicating the persisted user turn", async () => {
    let transcript = "";
    const repository = workflowTestRepository({
      getSessionSnapshot: vi.fn().mockResolvedValue({ schemaVersion: 1, providerConfigId: "pc", modelId: "viewer", sessionLanguage: "en", generationSettings: { requested: { reasoningEffort: "high" } } }),
      getReveal: vi.fn().mockResolvedValue({ source: "external_text", text: "Lighthouse", hash: "h" }),
      getViewerEvidence: vi.fn().mockResolvedValue("tall hard structure"),
      listTargetClarifications: vi.fn().mockResolvedValue([]),
      appendPostRevealTurn: vi.fn(async (_id: string, role: "user" | "assistant" | "monitor", content: string) => {
        transcript += `${JSON.stringify({ role, content })}\n`;
        return transcript;
      }),
    });
    const highCapacityModel: ProviderModel = { ...model, capabilities: { ...model.capabilities, maxOutputTokens: 65_536 } };
    const chat = vi.fn()
      .mockRejectedValueOnce(new Error("provider returned reasoning without a final assistant response [finish-reason=length]"))
      .mockResolvedValueOnce({ content: "Complete Viewer review", finishReason: "stop", usage: {} });
    await sendPostRevealTurn({ repository, sessionId: "s", existingTranscript: "", providerConfig: config, model: highCapacityModel, content: "Review the session.", chat });
    expect(chat.mock.calls.map((call) => call[0].settings.effective.maxOutputTokens)).toEqual([32768, 49152]);
    expect(repository.appendPostRevealTurn.mock.calls.filter((call) => call[1] === "user")).toHaveLength(1);
    expect(repository.appendPostRevealTurn.mock.calls.filter((call) => call[1] === "assistant")).toHaveLength(1);
  });

  it("refuses a Monitor post-Reveal send after the captured Custom endpoint changes", async () => {
    const { monitorConnectionIdentity } = await import("./monitorConnectionIdentity");
    const capturedConfig: ProviderConfig = { ...config, id: "custom-monitor", provider: "custom_openai", baseUrl: "https://trusted.example/v1", credentialId: "original-credential" };
    const alteredConfig: ProviderConfig = { ...capturedConfig, baseUrl: "https://redirected.example/v1" };
    const capturedModel: ProviderModel = { ...model, providerConfigId: capturedConfig.id, provider: capturedConfig.provider, modelId: "monitor", route: "custom_openai:monitor" };
    const repository = workflowTestRepository({
      getSessionSnapshot: vi.fn().mockResolvedValue({ schemaVersion: 1, workspaceId: "w", sessionLanguage: "en",
        monitor: { providerConfigId: capturedConfig.id, provider: capturedConfig.provider, modelId: capturedModel.modelId,
          modelRoute: capturedModel.route, connectionIdentitySha256: await monitorConnectionIdentity(capturedConfig) },
      }),
      getReveal: vi.fn().mockResolvedValue({ source: "external_text", text: "A lighthouse", artifactManifest: [] }),
      getViewerEvidence: vi.fn().mockResolvedValue("Blind evidence"),
      listTargetClarifications: vi.fn().mockResolvedValue([]),
    });
    const chat = vi.fn(async () => ({ content: "Must never dispatch", usage: {} }));
    await expect(sendMonitorPostRevealReview({ repository: repository as never, sessionId: "s", existingTranscript: "", providerConfig: alteredConfig, model: capturedModel, chat })).rejects.toThrow("endpoint or credential has changed");
    expect(chat).not.toHaveBeenCalled();
  });

  it("can persist the Viewer post-Reveal opinion even when the saved Monitor route is unavailable", async () => {
    let transcript = "";
    const repository = workflowTestRepository({
      getSessionSnapshot: vi.fn().mockResolvedValue({ schemaVersion: 1, workspaceId: "w", providerConfigId: config.id, modelId: model.modelId, sessionLanguage: "en", monitor: {
        providerConfigId: "missing-monitor", modelId: "monitor", modelRoute: "custom_openai:monitor",
      } }),
      getReveal: vi.fn().mockResolvedValue({ source: "external_text", text: "A lighthouse", artifactManifest: [] }),
      getViewerEvidence: vi.fn().mockResolvedValue("Blind evidence"),
      listTargetClarifications: vi.fn().mockResolvedValue([]),
      appendPostRevealTurn: vi.fn(async (_id: string, role: "user" | "assistant" | "monitor", content: string) => {
        transcript += serializePostRevealTurn(role, content);
        return transcript;
      }),
    });
    const chat = vi.fn(async ({ config: usedConfig }: { config: ProviderConfig }) => {
      expect(usedConfig.id).toBe(config.id);
      return { content: "Viewer opinion is preserved", usage: {} };
    });
    const result = await runAutomaticPostRevealReview({ repository: repository as never, sessionId: "s", viewer: { providerConfig: config, model }, chat: chat as never });
    expect(result).toContain("Viewer opinion is preserved");
    expect(result).not.toContain('"role":"monitor"');
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it("retries a Viewer body-read failure without duplicating either persisted turn", async () => {
    let transcript = "";
    const repository = workflowTestRepository({
      getSessionSnapshot: vi.fn().mockResolvedValue({ schemaVersion: 1, providerConfigId: "pc", modelId: "viewer", sessionLanguage: "en" }),
      getReveal: vi.fn().mockResolvedValue({ source: "external_text", text: "Lighthouse", hash: "h" }),
      getViewerEvidence: vi.fn().mockResolvedValue("tall hard structure"),
      listTargetClarifications: vi.fn().mockResolvedValue([]),
      appendPostRevealTurn: vi.fn(async (_id: string, role: "user" | "assistant" | "monitor", content: string) => {
        transcript += `${JSON.stringify({ role, content })}\n`;
        return transcript;
      }),
    });
    const chat = vi.fn()
      .mockRejectedValueOnce(new ProviderCallError({ code: "response_body_read", message: "body closed", phase: "reading_body" }))
      .mockResolvedValueOnce({ content: "Recovered review", usage: {} });
    await sendPostRevealTurn({ repository, sessionId: "s", existingTranscript: "", providerConfig: config, model, content: "Review.", maxRetries: 5, chat });
    expect(chat).toHaveBeenCalledTimes(2);
    expect(repository.appendPostRevealTurn.mock.calls.filter((call) => call[1] === "user")).toHaveLength(1);
    expect(repository.appendPostRevealTurn.mock.calls.filter((call) => call[1] === "assistant")).toHaveLength(1);
  });
});

it("S3.1 Stop after the accepted Viewer review prevents Monitor dispatch; Resume reuses Viewer",async()=>{
 let transcript="";const controller=new AbortController();
 const repository=workflowTestRepository({getSessionSnapshot:vi.fn().mockResolvedValue({schemaVersion:1,providerConfigId:"pc",modelId:"viewer",sessionLanguage:"en",workspaceId:"workspace",monitor:{providerConfigId:"pc-monitor",modelId:"monitor",effectivePrompt:"Monitor prompt"}}),getReveal:vi.fn().mockResolvedValue({source:"external_text",text:"Stone",hash:"h"}),getViewerEvidence:vi.fn().mockResolvedValue("sealed evidence"),listTargetClarifications:vi.fn().mockResolvedValue([]),listMonitorRuns:vi.fn().mockResolvedValue([]),listMonitorInterventions:vi.fn().mockResolvedValue([]),appendPostRevealTurn:vi.fn(async(_id:string,role:string,content:string)=>{transcript+=JSON.stringify({role,content})+"\n";return transcript;})});
 const monitorConfig={...config,id:"pc-monitor"};const monitorModel={...model,providerConfigId:"pc-monitor",modelId:"monitor",route:"openrouter:monitor"};
 const chat=vi.fn(async({signal}:{signal:AbortSignal})=>{expect(signal.aborted).toBe(false);return{content:"Accepted review",usage:{}};});
 await expect(runAutomaticPostRevealReview({repository:repository as never,sessionId:"s",viewer:{providerConfig:config,model},monitor:{providerConfig:monitorConfig,model:monitorModel},signal:controller.signal,chat:chat as never,afterViewerReview:async()=>{controller.abort(new DOMException("Stopped by user","AbortError"));}})).rejects.toThrow();
 expect(chat).toHaveBeenCalledTimes(1);expect(transcript).toContain("Accepted review");expect(repository.appendPostRevealTurn.mock.calls.map(c=>c[1])).toEqual(["user","assistant"]);
 const resumed=await runAutomaticPostRevealReview({repository:repository as never,sessionId:"s",existingTranscript:transcript,viewer:{providerConfig:config,model},monitor:{providerConfig:monitorConfig,model:monitorModel},signal:new AbortController().signal,chat:chat as never});expect(chat).toHaveBeenCalledTimes(2);expect(resumed).toContain('"role":"monitor"');
});


it.each(["transcript", "receipt", "ambiguous_receipt"])("post-Reveal %s save failure preserves the received response without another provider call", async failure => {
 let transcript = "", broken = true;
 const repository = workflowTestRepository({
  getSessionSnapshot: async () => ({ schemaVersion: 1, providerConfigId: "pc", modelId: "viewer", sessionLanguage: "en" }),
  getReveal: async () => ({ text: "Stone lighthouse", hash: "h" }), getViewerEvidence: async () => "Tall stone structure", listTargetClarifications: async () => [],
  getRvSession: async () => ({ postRevealTranscript: transcript }),
  appendPostRevealTurn: async (_id: string, role: "user" | "assistant" | "monitor", content: string) => {
   if (broken && failure === "transcript" && role === "assistant") throw new Error("disk full");
   transcript += serializePostRevealTurn(role, content); return transcript;
  },
 } as unknown as AppRepository);
 const save = repository.appendSessionEvent.bind(repository);
 repository.appendSessionEvent = async (id, event) => {
  if (broken && event.eventType === "POST_REVEAL_RESPONSE_RECEIPT_V1") {
   if (failure === "ambiguous_receipt") { await save(id, event); throw new Error("commit acknowledgement lost"); }
   if (failure === "receipt") throw new Error("disk full");
  }
  return save(id, event);
 };
 const chat = vi.fn(async () => ({ content: "The structure agrees with the target.", finishReason: "stop", usage: { totalTokens: 12 } }));
 const run = () => runAutomaticPostRevealReview({ repository: repository as never, sessionId: "s", viewer: { providerConfig: config, model }, chat });
 await expect(run()).rejects.toMatchObject({ name: "PostRevealCheckpointError" }); expect(chat).toHaveBeenCalledTimes(1);
 expect((await repository.listSessionEvents("s")).some(event => event.metadata?.status === "uncertain")).toBe(false);
 broken = false; await run(); expect(chat).toHaveBeenCalledTimes(1);
 expect(parsePostRevealTranscript(transcript).filter(turn => turn.role === "assistant")).toHaveLength(1);
 expect((await repository.listSessionEvents("s")).filter(event => event.eventType === "POST_REVEAL_RESPONSE_RECEIPT_V1")).toHaveLength(1);
});

it.each(["research", "profile"] as const)("keeps a saved %s Without-code session number and metadata out of post-Reveal messages and recovery",async(source)=>{
 const { targetCodePolicy }=await import("../resources/rvLiteTargetCode");
 let calls=0,transcript="";const payloads:string[]=[];
 const largeModel={...model,capabilities:{...model.capabilities,maxOutputTokens:65536,contextTokens:262144}};
 const repository=workflowTestRepository({
  getSessionSnapshot:async()=>({schemaVersion:1,providerConfigId:"pc",modelId:"viewer",sessionLanguage:"en",sessionCode:"RV-B-LOCAL-ONLY",...(source === "research" ? {researchProjectId:"r",researchTargetCode:{policy:targetCodePolicy("without_code"),renderedPrompts:[]}} : {profileTargetCode:{policy:targetCodePolicy("without_code"),renderProfileName:null,renderedPrompts:[]}}),generationSettings:{requested:{},effective:{},omitted:[]}}),
  getReveal:async()=>({source:"external_text",text:"A stone lighthouse",hash:"h"}),getViewerEvidence:async()=>"A tall hard structure",listTargetClarifications:async()=>[],
  appendPostRevealTurn:async(_id:string,role:string,content:string)=>{transcript+=serializePostRevealTurn(role as "user"|"assistant",content);return transcript;},
 } as unknown as AppRepository);
 await sendPostRevealTurn({repository,sessionId:"s",existingTranscript:"",providerConfig:config,model:largeModel,content:automaticPostRevealReviewRequest("en"),chat:async({messages})=>{calls++;payloads.push(JSON.stringify(messages));return {content:calls===1?"partial":"complete after-Reveal analysis",finishReason:calls===1?"length":"stop",usage:{}};}});
 expect(calls).toBe(2);for(const payload of payloads)expect(payload).not.toMatch(/RV-B-LOCAL-ONLY|without_code|target-code-presence/);
});

it.each([
  ["viewer", false], ["monitor", false],
  ["viewer", true], ["monitor", true],
] as const)("%s post-Reveal keeps the protected Research code out of IPC (injected code: %s)", async (role, injected) => {
  const { targetCodePolicy } = await import("../resources/rvLiteTargetCode");
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  invoke.mockResolvedValue({ content: "Completed review", finish_reason: "stop" });
  const appendPostRevealTurn = vi.fn(async () => "Saved review");
  const code = "RV-PROTECTED-TEST";
  const repository = workflowTestRepository({
    getSessionSnapshot: async () => ({ schemaVersion: 1, sessionLanguage: "en", sessionCode: code,
      providerConfigId: config.id, modelId: model.modelId, monitor: { providerConfigId: config.id, modelId: model.modelId },
      researchTargetCode: { policy: targetCodePolicy("without_code"), renderedPrompts: [] } }),
    getReveal: async () => ({ text: "A bridge" }), getViewerEvidence: async () => injected ? `An observation at ${code}` : "A tall rectangular shape",
    listTargetClarifications: async () => [], listMonitorRuns: async () => [], appendPostRevealTurn,
  } as unknown as AppRepository);
  const input = { repository, sessionId: "s", existingTranscript: "", providerConfig: config, model, maxRetries: 0 };
  const review = role === "viewer"
    ? sendPostRevealTurn({ ...input, content: "Compare evidence." })
    : sendMonitorPostRevealReview(input);
  if (injected) {
    await expect(review).rejects.toThrow(/Target-code policy refused/);
    expect(invoke).not.toHaveBeenCalled();
    expect(appendPostRevealTurn).not.toHaveBeenCalled();
    return;
  }
  await expect(review).resolves.toMatchObject({ response: { content: "Completed review" } });
  expect(invoke).toHaveBeenCalledExactlyOnceWith("provider_chat", expect.objectContaining({
    request: expect.objectContaining({ modelId: model.modelId }),
  }));
  const payload = JSON.stringify(invoke.mock.calls[0][1].request);
  expect(payload).toContain("A tall rectangular shape");
  expect(payload).toContain("A bridge");
  expect(payload).not.toMatch(/RV-PROTECTED-TEST|without_code|target-code-presence/);
});
