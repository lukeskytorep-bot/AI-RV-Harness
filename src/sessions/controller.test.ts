import { workflowTestRepository } from "../testing/workflowRepository";
import { describe, expect, it } from "vitest";
import type { ProviderConfig, ProviderModel } from "../providers/types";
import { ProviderCallError } from "../providers/providerError";
import { getFullRcp } from "../resources/protocolRegistry";
import type { AppRepository } from "../storage/repository";
import { detectRepetitiveOutput, runAutomaticRcpSession, type SessionProgress } from "./controller";
import { RCP_CONTROLLER_PROMPT_VERSION, rcpPhasePrompt } from "./controllerPrompts";
import type { SessionSnapshot } from "./types";
import type { SessionStreamPreview } from "./streamingPreview";
import { composeResearchContext } from "../research/contextComposition";

const config: ProviderConfig = {
  id: "provider_1",
  provider: "openrouter",
  label: "Test",
  credentialId: "credential_1",
  enabled: true,
  createdAt: "2026-08-08T00:00:00.000Z",
  updatedAt: "2026-08-08T00:00:00.000Z",
};

const model: ProviderModel = {
  providerConfigId: config.id,
  provider: "openrouter",
  modelId: "test/model",
  displayName: "Test model",
  route: "openrouter:test/model",
  recommended: false,
  rawMetadata: {},
  refreshedAt: "2026-08-08T00:00:00.000Z",
  pricing: {},
  capabilities: {
    inputModalities: ["text"],
    outputModalities: ["text"],
    supportsVision: false,
    supportsStreaming: true,
    reasoning: { supported: true, efforts: ["low", "high"], confidence: "provider_metadata" },
    temperature: { supported: true, min: 0, max: 2, confidence: "provider_metadata" },
    supportedParameters: ["reasoning_effort", "temperature", "max_tokens"],
    maxOutputTokens: 65536, contextTokens: 131072,
    source: "provider",
    capturedAt: "2026-08-08T00:00:00.000Z",
  },
};

function fakeRepository(log: string[], snapshots: SessionSnapshot[] = []) {
  return workflowTestRepository({
    listSessionEvents: async () => [],
    createRvSession: async () => { log.push("create"); return {} as never; },
    updateRvSessionState: async (_id: string, state: string) => { log.push(`state:${state}`); },
    appendSessionEvent: async (_id: string, event: { eventType: string }) => { log.push(`event:${event.eventType}`); },
    updatePreRevealTranscript: async (_id: string, transcript: string) => { log.push(`save:${(transcript.match(/## Phase/g) ?? []).length}`); },
    saveSessionSnapshot: async (_id: string, snapshot: SessionSnapshot) => { snapshots.push(snapshot); log.push("snapshot"); },
    sealPreReveal: async () => { log.push("sealed"); },
    acceptReveal: async () => undefined,
    createMonitorRun: async () => "monitor_1",
    appendMonitorIntervention: async () => undefined,
    recordTargetUsage: async () => { log.push("target-used"); },
  } as unknown as Pick<AppRepository, "listSessionEvents" | "createRvSession" | "updateRvSessionState" | "appendSessionEvent" | "updatePreRevealTranscript" | "saveSessionSnapshot" | "sealPreReveal" | "acceptReveal" | "createMonitorRun" | "appendMonitorIntervention" | "recordTargetUsage">);
}

describe("automatic RCP controller", () => {
  it("passes Custom manual temperature to automatic RV transport when capability metadata is absent", async () => {
    const customConfig: ProviderConfig = { ...config, provider: "custom_openai", baseUrl: "https://example.test/v1" };
    const customModel: ProviderModel = { ...model, provider: "custom_openai", route: "custom_openai:test/model", capabilities: { ...model.capabilities, temperature: { supported: false, confidence: "unknown" } } };
    let captured: number | undefined;
    await runAutomaticRcpSession({ repository: fakeRepository([]), workspaceId: "w", profileId: "p", providerConfig: customConfig, model: customModel, protocol: getFullRcp("en"), sessionLanguage: "en", requestedSettings: { customTemperatureMode: "manual", temperature: 0.7, maxOutputTokens: 16384 }, chat: async ({ settings }) => { captured = settings.effective.temperature; return { content: "Distinct blind evidence for this phase.", usage: {} }; } });
    expect(captured).toBe(0.7);
  });

  it("issues exactly one provider call for Phase 2 and stores its accepted answer once", async () => {
    const log: string[] = [];
    let calls = 0;
    const result = await runAutomaticRcpSession({
      repository: fakeRepository(log),
      workspaceId: "w",
      profileId: "p",
      providerConfig: config,
      model,
      protocol: getFullRcp("en"),
      sessionLanguage: "en",
      requestedSettings: { maxOutputTokens: 16384 },
      chat: async () => {
        calls += 1;
        return { content: calls === 2 ? "PHASE2_UNIQUE_ANSWER" : `unique phase ${calls} answer`, finishReason: "stop", usage: {} };
      },
    });

    expect(calls).toBe(6);
    expect((result.transcript.match(/PHASE2_UNIQUE_ANSWER/g) ?? []).length).toBe(1);
    expect(log.filter((entry) => entry === "event:VIEWER_RESPONSE")).toHaveLength(6);
  });

  it("keeps the exact Viewer invocation visible through event and transcript persistence", async () => {
    const repo = fakeRepository([]);
    let releaseEvent!: () => void, releaseTranscript!: () => void, eventStarted!: () => void, transcriptStarted!: () => void;
    const eventGate = new Promise<void>(resolve => { releaseEvent = resolve; });
    const transcriptGate = new Promise<void>(resolve => { releaseTranscript = resolve; });
    const eventPending = new Promise<void>(resolve => { eventStarted = resolve; });
    const transcriptPending = new Promise<void>(resolve => { transcriptStarted = resolve; });
    const originalAppend = repo.appendSessionEvent.bind(repo), originalUpdate = repo.updatePreRevealTranscript.bind(repo);
    let acceptedMetadata: Record<string, unknown> | undefined;
    repo.appendSessionEvent = async (id, event) => {
      if (event.eventType === "VIEWER_RESPONSE" && event.metadata?.phase === 1) {
        acceptedMetadata = event.metadata;
        eventStarted(); await eventGate;
      }
      await originalAppend(id, event);
    };
    repo.updatePreRevealTranscript = async (id, transcript) => {
      if (!transcript.includes("## Phase 2")) { transcriptStarted(); await transcriptGate; }
      await originalUpdate(id, transcript);
    };
    const trace: Array<{ kind: "preview"; value: SessionStreamPreview | null } | { kind: "progress"; value: SessionProgress }> = [];
    let calls = 0;
    const run = runAutomaticRcpSession({ repository: repo, workspaceId: "w", profileId: "p", providerConfig: config, model, protocol: getFullRcp("en"), sessionLanguage: "en", requestedSettings: { maxOutputTokens: 16384 }, maxRetries: 0,
      onStreamPreview: value => trace.push({ kind: "preview", value }), onProgress: value => trace.push({ kind: "progress", value }),
      chat: async ({ onStreamEvent }) => {
        const content = `Unique live reply ${++calls}.`;
        onStreamEvent?.({ event: "started", data: {} });
        onStreamEvent?.({ event: "contentDelta", data: { content } });
        return { content, finishReason: "stop", usage: {} };
      },
    });
    const premature = run.then(() => { throw new Error("Run finished before the gated save"); });
    const lastPreview = () => trace.filter(item => item.kind === "preview").at(-1)?.value as SessionStreamPreview | null | undefined;
    try {
      await Promise.race([eventPending, premature]);
      const pending = lastPreview()!;
      expect(pending.content).toBe("Unique live reply 1.");
      expect(pending.publicationRequired).toBe(true);
      expect(pending.logicalStepId).toBe(acceptedMetadata?.stepId);
      expect(pending.attemptId).toBe(acceptedMetadata?.attemptId);
      expect(pending.invocationId).toBe(acceptedMetadata?.streamInvocationId);
      expect(trace.some(item => item.kind === "progress" && item.value.transcript.includes(pending.content))).toBe(false);
      releaseEvent(); await Promise.race([transcriptPending, premature]);
      expect(lastPreview()).toBe(pending);
      expect(trace.some(item => item.kind === "progress" && item.value.transcript.includes(pending.content))).toBe(false);
      releaseTranscript();
      expect((await run).state).toBe("AwaitingReveal");
      const shown = trace.findIndex(item => item.kind === "preview" && item.value?.invocationId === pending.invocationId);
      const published = trace.findIndex(item => item.kind === "progress" && item.value.publishedStreamInvocationId === pending.invocationId);
      const cleared = trace.findIndex((item, index) => index > shown && item.kind === "preview" && item.value === null);
      expect(shown).toBeGreaterThanOrEqual(0);
      expect(published).toBeGreaterThan(shown);
      expect(cleared).toBeGreaterThan(published);
      expect(calls).toBe(6);
    } finally { releaseEvent(); releaseTranscript(); await run.catch(() => undefined); }
  });

  it("persists each completed phase before issuing the next provider call", async () => {
    const log: string[] = [];
    const snapshots: SessionSnapshot[] = [];
    let calls = 0;
    const result = await runAutomaticRcpSession({
      repository: fakeRepository(log, snapshots),
      workspaceId: "workspace_1",
      profileId: "profile_1",
      providerConfig: config,
      model,
      protocol: getFullRcp("en"),
      sessionLanguage: "en",
      requestedSettings: { reasoningEffort: "high", temperature: 1.1, maxOutputTokens: 4096 },
      rvSystemPrompt: { id: "profile_prompt", version: "1", content: "FIXED PROFILE VIEWER PROMPT", contentSha256: "c".repeat(64) },
      researchConditionInstruction: { id: "condition_a", version: "1", content: "CUSTOM VARIABLE A", contentSha256: "d".repeat(64) },
      chat: async ({ messages }) => {
        calls += 1;
        if (calls === 1) expect(messages.at(-1)?.content).toContain("Hello, AI IS-BE.");
        if (calls > 1) expect(log).toContain(`save:${calls - 1}`);
        expect(messages.some((message) => message.role === "system" && message.content === "FIXED PROFILE VIEWER PROMPT")).toBe(true);
        expect(messages.some((message) => message.role === "system" && message.content.includes("CUSTOM VARIABLE A"))).toBe(true);
        return { content: `Distinct phase ${calls} response with useful target descriptors.`, usage: {} };
      },
    });
    expect(calls).toBe(6);
    expect(result.state).toBe("AwaitingReveal");
    expect(log.at(-1)).toBe("event:PRE_REVEAL_SEALED");
    expect(log).toContain("sealed");
    expect(snapshots[0].rvSystemPrompt).toEqual(expect.objectContaining({ contentSha256: "c".repeat(64), fullContent: "FIXED PROFILE VIEWER PROMPT" }));
    expect(snapshots[0].rvSystemPrompt?.lockedBlocks?.map((block) => block.id)).toEqual(["locked-viewer-identity", "locked-viewer-base-vocabulary"]);
    expect(snapshots[0].researchConditionInstruction).toEqual(expect.objectContaining({ contentSha256: "d".repeat(64), fullContent: "CUSTOM VARIABLE A" }));
  });

  it.each([false, true])("sends and records only frozen RCP Research context (selected only: %s)", async (selected) => {
    const snapshots: SessionSnapshot[] = [];
    const events: Array<{ eventType: string; content?: string; metadata?: Record<string, unknown> }> = [];
    const repo = fakeRepository([], snapshots);
    repo.appendSessionEvent = async (_id: string, event: { eventType: string; content?: string; metadata?: Record<string, unknown> }) => { events.push(structuredClone(event)); return undefined as never; };
    const content = "  REPLACE ALL\nexact whitespace  ";
    const expectedContext = selected ? ["NOTES", "IDENTITY"] : [content];
    const researchContext = await composeResearchContext(selected
      ? { version: 1, mode: "selected_only", blocks: ["viewer_notes", "viewer_identity"] }
      : { version: 1, mode: "replace_all", content }, {
      system_prompt: { content: "FIELD", source: "field", availability: "available" },
      viewer_notes: { content: "NOTES", source: "notes", availability: "available" },
      viewer_identity: { content: "IDENTITY", source: "identity", availability: "available" },
      base_vocabulary: { content: "VOCAB", source: "vocab", availability: "available" },
    });
    let calls = 0;
    await runAutomaticRcpSession({
      repository: repo, workspaceId: "w", profileId: "p", providerConfig: config, model,
      protocol: getFullRcp("en"), sessionLanguage: "en", requestedSettings: { maxOutputTokens: 16384 }, researchContext,
      researchProjectId: "research", operationKind: "research_viewer",
      rvSystemPrompt: { id: "legacy", version: "1", content: "SHOULD NOT LEAK", contentSha256: "f".repeat(64) },
      chat: async ({ messages }) => {
        calls += 1;
        if (calls === 1) {
          const evidenceEvent = events.find((event) => event.eventType === "RESEARCH_CONTEXT_REQUEST_EVIDENCE_V1");
          expect(evidenceEvent).toBeDefined();
          const evidence = JSON.parse(evidenceEvent!.content ?? "{}") as { messages: Array<{ role: string; content: string }>; messagesSha256: string };
          expect(evidence.messages.map((message) => [message.role, message.content])).toEqual(messages.map((message) => [message.role, message.content]));
          expect(evidence.messagesSha256).toMatch(/^[a-f0-9]{64}$/);
          expect(evidenceEvent?.metadata?.compositionSha256).toBe(researchContext.compositionSha256);
          const system = messages.filter((message) => message.role === "system").map((message) => message.content);
          expect(system).toEqual([getFullRcp("en").content, ...expectedContext]);
          expect(JSON.stringify(messages)).not.toContain("SHOULD NOT LEAK");
          expect(snapshots[0].researchContext?.applicationMessages.map((message) => message.content)).toEqual(expectedContext);
          expect(snapshots[0].rvSystemPrompt).toBeUndefined();
        }
        return { content: `context phase ${calls}`, finishReason: "stop", usage: {} };
      },
    });
    expect(calls).toBe(6);
  });


  it("records request evidence for every physical RCP transport retry", async () => {
    const events: Array<{ eventType: string; content?: string; metadata?: Record<string, unknown> }> = [];
    const repo = fakeRepository([]);
    repo.appendSessionEvent = async (_id: string, event: { eventType: string; content?: string; metadata?: Record<string, unknown> }) => { events.push(structuredClone(event)); return undefined as never; };
    const researchContext = await composeResearchContext({ version: 1, mode: "replace_all", content: "RCP CONTEXT" }, {
      system_prompt: { content: "FIELD", source: "field", availability: "available" },
      viewer_notes: { content: "NOTES", source: "notes", availability: "available" },
      viewer_identity: { content: "IDENTITY", source: "identity", availability: "available" },
      base_vocabulary: { content: "VOCAB", source: "vocab", availability: "available" },
    });
    let transportCalls = 0;
    await runAutomaticRcpSession({
      repository: repo, workspaceId: "w", profileId: "p", providerConfig: config, model,
      protocol: getFullRcp("en"), sessionLanguage: "en", requestedSettings: { maxOutputTokens: 16384 },
      researchProjectId: "research", operationKind: "research_viewer", researchContext,
      chat: async () => {
        transportCalls += 1;
        if (transportCalls === 1) throw new ProviderCallError({ code: "connect", message: "retry me", phase: "awaiting_headers" });
        return { content: `physical ${transportCalls}`, finishReason: "stop", usage: {} };
      },
    });
    expect(transportCalls).toBe(7);
    const evidence = events.filter((event) => event.eventType === "RESEARCH_CONTEXT_REQUEST_EVIDENCE_V1");
    expect(evidence).toHaveLength(7);
    expect(evidence[0].metadata?.logicalRequestId).toBe(evidence[1].metadata?.logicalRequestId);
    expect(evidence.slice(0, 2).map((event) => event.metadata?.physicalAttempt)).toEqual([1, 2]);
    expect(evidence[0].metadata?.physicalAttemptId).not.toBe(evidence[1].metadata?.physicalAttemptId);
    expect(evidence[0].metadata?.attemptId).toBe(evidence[1].metadata?.attemptId);
  });

  it("persists the Session Snapshot before publishing Research session linkage", async () => {
    const log: string[] = [];
    let calls = 0;
    await runAutomaticRcpSession({
      repository: fakeRepository(log), workspaceId: "w", profileId: "p", providerConfig: config, model,
      protocol: getFullRcp("en"), sessionLanguage: "en", requestedSettings: { maxOutputTokens: 16384 },
      sessionIdentity: { id: "session_reserved", sessionCode: "RES-TEST" },
      onSessionCreated: async () => { log.push("linked"); },
      chat: async () => ({ content: `response ${++calls}`, finishReason: "stop", usage: {} }),
    });
    expect(log.indexOf("snapshot")).toBeGreaterThanOrEqual(0);
    expect(log.indexOf("linked")).toBeGreaterThan(log.indexOf("snapshot"));
  });

  it("retries the same RCP phase at 16K -> 32K after length and accepts only recovery", async () => {
    const log: string[] = [];
    const budgets: number[] = [];
    let calls = 0;
    const result = await runAutomaticRcpSession({
      repository: fakeRepository(log), workspaceId: "w", profileId: "p", providerConfig: config, model,
      protocol: getFullRcp("en"), sessionLanguage: "en", requestedSettings: { maxOutputTokens: 8192 },
      chat: async ({ settings, messages }) => {
        budgets.push(settings.effective.maxOutputTokens ?? 0);
        calls += 1;
        if (calls === 1) return { content: "partial phase one", finishReason: "length", usage: {} };
        if (calls === 2) { expect(messages.at(-1)?.content).toContain("Phase 1"); return { content: "complete phase one", finishReason: "stop", usage: {} }; }
        return { content: `complete phase ${calls - 1}`, finishReason: "stop", usage: {} };
      },
    });
    expect(result.state).toBe("AwaitingReveal");
    expect(budgets.slice(0, 2)).toEqual([16384, 32768]);
    expect(calls).toBe(7);
    expect(result.transcript).not.toContain("partial phase one");
    expect(result.transcript).toContain("complete phase one");
    expect(log.filter((item) => item === "event:VIEWER_OUTPUT_INCOMPLETE")).toHaveLength(1);
  });

  it("publishes only the accepted retry invocation, never the incomplete generation", async () => {
    const repo = fakeRepository([]), previews: SessionStreamPreview[] = [], published: SessionProgress[] = [];
    const incomplete: Record<string, unknown>[] = [];
    const append = repo.appendSessionEvent.bind(repo);
    repo.appendSessionEvent = async (id, event) => {
      if (event.eventType === "VIEWER_OUTPUT_INCOMPLETE") incomplete.push(event.metadata ?? {});
      await append(id, event);
    };
    let calls = 0;
    const result = await runAutomaticRcpSession({ repository: repo, workspaceId: "w", profileId: "p", providerConfig: config, model, protocol: getFullRcp("en"), sessionLanguage: "en", requestedSettings: { maxOutputTokens: 8192 }, maxRetries: 0,
      onStreamPreview: preview => { if (preview) previews.push(preview); }, onProgress: p => { if (p.publishedStreamInvocationId) published.push(p); },
      chat: async ({ onStreamEvent }) => {
        calls++;
        const content = calls <= 2 ? "Repeated beginning" : `Distinct response ${calls}`;
        onStreamEvent?.({ event: "started", data: {} });
        onStreamEvent?.({ event: "contentDelta", data: { content } });
        return { content, finishReason: calls === 1 ? "length" : "stop", usage: {} };
      },
    });
    expect(result.state).toBe("AwaitingReveal");
    expect(calls).toBe(7);
    expect(previews[0].logicalStepId).toBe(previews[1].logicalStepId);
    expect(previews[0].attemptId).not.toBe(previews[1].attemptId);
    expect(previews[0].invocationId).not.toBe(previews[1].invocationId);
    expect(incomplete[0].streamInvocationId).toBe(previews[0].invocationId);
    expect(published.some(p => p.publishedStreamInvocationId === previews[0].invocationId)).toBe(false);
    expect(published[0].publishedStreamInvocationId).toBe(previews[1].invocationId);
    expect((result.transcript.match(/Repeated beginning/g) ?? [])).toHaveLength(1);
  });

  it("keeps a published Monitor instruction visible until its deepening is published", async () => {
    const repo = fakeRepository([]), previews: SessionStreamPreview[] = [], updates: SessionProgress[] = [];
    const command = "Describe additional spatial relationships only.";
    let monitorCalls = 0, viewerCalls = 0;
    const result = await runAutomaticRcpSession({ repository: repo, workspaceId: "w", profileId: "p", providerConfig: config, model, protocol: getFullRcp("en"), sessionLanguage: "en", requestedSettings: { maxOutputTokens: 8192 }, maxRetries: 0, monitor: { providerConfig: config, model },
      specialTask: { selectedOptions: [], customText: "Describe Subject A." },
      onStreamPreview: preview => { if (preview) previews.push(preview); }, onProgress: p => { updates.push(p); },
      chat: async ({ messages, onStreamEvent }) => {
        const isMonitor = messages.some(m => m.role === "system" && m.content.includes("AI Monitor conducting a blind"));
        const content = isMonitor ? (++monitorCalls === 1 ? command : "CONTINUE_PROTOCOL") : `Unique Viewer response ${++viewerCalls}.`;
        onStreamEvent?.({ event: "started", data: {} });
        onStreamEvent?.({ event: "contentDelta", data: { content } });
        return { content, finishReason: "stop", usage: {} };
      },
    });
    expect(result.state).toBe("AwaitingReveal");
    expect(monitorCalls).toBe(5);
    expect(viewerCalls).toBe(7);
    const monitorPreview = previews.find(p => p.role === "monitor" && p.content === command)!;
    const commandUpdateIndex = updates.findIndex(p => p.pendingMonitorInstruction?.invocationId === monitorPreview.invocationId);
    expect(commandUpdateIndex).toBeGreaterThanOrEqual(0);
    const commandUpdate = updates[commandUpdateIndex];
    expect(commandUpdate.pendingMonitorInstruction?.content).toBe(command);
    expect(commandUpdate.publishedStreamInvocationId).toBe(monitorPreview.invocationId);
    expect(commandUpdate.transcript).not.toContain(command);
    const deepening = previews.find(p => p.role === "viewer" && p.source === "monitor_intervention")!;
    expect(deepening.exchangeNumber).toBe(1);
    const deepeningUpdateIndex = updates.findIndex(p => p.publishedStreamInvocationId === deepening.invocationId);
    expect(deepeningUpdateIndex).toBeGreaterThan(commandUpdateIndex);
    const deepeningUpdate = updates[deepeningUpdateIndex];
    expect(deepeningUpdate.pendingMonitorInstruction).toBeUndefined();
    expect(deepeningUpdate.transcript).toContain(command);
    expect(deepeningUpdate.transcript).toContain(deepening.content);
  });

  it("publishes the special task invocation in an unmonitored session", async () => {
    const previews: SessionStreamPreview[] = [], updates: SessionProgress[] = [];
    let viewerCalls = 0;
    const result = await runAutomaticRcpSession({ repository: fakeRepository([]), workspaceId: "w", profileId: "p", providerConfig: config, model, protocol: getFullRcp("en"), sessionLanguage: "en", requestedSettings: { maxOutputTokens: 8192 }, maxRetries: 0,
      specialTask: { selectedOptions: [], customText: "Describe Subject A." },
      onStreamPreview: preview => { if (preview) previews.push(preview); }, onProgress: p => { updates.push(p); },
      chat: async ({ onStreamEvent }) => {
        const content = `Unique Viewer response ${++viewerCalls}.`;
        onStreamEvent?.({ event: "started", data: {} });
        onStreamEvent?.({ event: "contentDelta", data: { content } });
        return { content, finishReason: "stop", usage: {} };
      },
    });
    expect(result.state).toBe("AwaitingReveal");
    expect(viewerCalls).toBe(7);
    const specialTask = previews.find(p => p.role === "viewer" && p.source === "special_task")!;
    expect(updates.some(p => p.publishedStreamInvocationId === specialTask.invocationId && p.transcript.includes(specialTask.content))).toBe(true);
  });

  it("stops RCP after a second length result without starting the next phase", async () => {
    const log: string[] = [];
    const prompts: string[] = [];
    const result = await runAutomaticRcpSession({
      repository: fakeRepository(log), workspaceId: "w", profileId: "p", providerConfig: config, model,
      protocol: getFullRcp("en"), sessionLanguage: "en", requestedSettings: { maxOutputTokens: 8192 },
      chat: async ({ messages }) => { prompts.push(messages.at(-1)?.content ?? ""); return { content: `partial ${prompts.length}`, finishReason: "length", usage: {} }; },
    });
    expect(result.state).toBe("Interrupted");
    expect(prompts).toHaveLength(2);
    expect(prompts.every((prompt) => prompt.includes("Phase 1"))).toBe(true);
    expect(log.filter((item) => item === "event:VIEWER_OUTPUT_INCOMPLETE")).toHaveLength(2);
    expect(log).not.toContain("sealed");
  });

  it("never sends reveal data during blind execution", async () => {
    const log: string[] = [];
    await runAutomaticRcpSession({
      repository: fakeRepository(log), workspaceId: "w", profileId: "p", providerConfig: config, model,
      protocol: getFullRcp("en"), sessionLanguage: "en", requestedSettings: { maxOutputTokens: 1024 },
      chat: async (request) => {
        const packet = JSON.stringify(request.messages).toLowerCase();
        expect(packet).not.toContain("true target");
        expect(packet).not.toContain("reveal image");
        return { content: "Unique blind observation data that does not repeat in a loop.", usage: {} };
      },
    });
  });

  it("executes a Special Viewer Task as a separate post-Phase-4 call and saves its answer in the transcript", async () => {
    const log: string[] = [];
    const requests: string[] = [];
    let savedTranscript = "";
    const repository = fakeRepository(log);
    repository.updatePreRevealTranscript = async (_id: string, transcript: string) => { savedTranscript = transcript; log.push("saved"); };
    const result = await runAutomaticRcpSession({
      repository,
      workspaceId: "w",
      profileId: "p",
      providerConfig: config,
      model,
      protocol: getFullRcp("en"),
      sessionLanguage: "en",
      requestedSettings: { maxOutputTokens: 1024 },
      specialTask: { selectedOptions: ["subject_a", "subject_b"] },
      chat: async ({ messages }) => {
        requests.push(messages.at(-1)?.content ?? "");
        return { content: `Separate blind response ${requests.length} with new details.`, usage: {} };
      },
    });
    expect(result.state).toBe("AwaitingReveal");
    expect(requests).toHaveLength(7);
    expect(requests[3]).toContain("Phase 4");
    expect(requests[4]).toContain("SPECIAL VIEWER TASK");
    expect(requests[5]).toContain("Phase 5");
    expect(savedTranscript).toContain("## Special Task — after Phase 4");
    expect(savedTranscript).toContain("Separate blind response 5");
    expect(log).toContain("event:VIEWER_SPECIAL_TASK_RESPONSE");
  });

  it("keeps an automatic target out of every blind provider request, then reveals after sealing", async () => {
    const log: string[] = [];
    const target = {
      id: "target_secret", collection: "user" as const, title: "Secret tower", revealText: "TRUE TARGET: steel tower",
      tags: [], sourceMetadata: {}, createdAt: "now", updatedAt: "now",
    };
    const result = await runAutomaticRcpSession({
      repository: fakeRepository(log), workspaceId: "w", profileId: "p", providerConfig: config, model,
      protocol: getFullRcp("en"), sessionLanguage: "en", requestedSettings: { maxOutputTokens: 1024 }, automaticTarget: target,
      chat: async (request) => {
        expect(JSON.stringify(request.messages)).not.toContain("TRUE TARGET: steel tower");
        return { content: "Independent blind evidence for this protocol phase.", usage: {} };
      },
    });
    expect(result.state).toBe("Revealed");
    expect(log.indexOf("sealed")).toBeLessThan(log.indexOf("target-used"));
  });

  it("accepts natural-language Monitor instructions and stops the phase cycle on CONTINUE_PROTOCOL", async () => {
    const log: string[] = [];
    const snapshots: SessionSnapshot[] = [];
    let viewerCalls = 0;
    let monitorCalls = 0;
    const result = await runAutomaticRcpSession({
      repository: fakeRepository(log, snapshots),
      workspaceId: "w",
      profileId: "p",
      providerConfig: config,
      model,
      protocol: getFullRcp("en"),
      sessionLanguage: "en",
      requestedSettings: { maxOutputTokens: 1024 },
      maxRetries: 2,
      monitor: { providerConfig: config, model },
      chat: async ({ messages }) => {
        const monitorRequest = messages.some((message) => message.role === "system" && message.content.includes("AI Monitor conducting a blind"));
        if (monitorRequest) {
          monitorCalls += 1;
          return { content: monitorCalls <= 2 ? "Move 100 meters above the reported area and describe only new spatial data." : "CONTINUE_PROTOCOL", usage: {} };
        }
        viewerCalls += 1;
        return { content: `Distinct Viewer material for phase ${viewerCalls}, containing new sensory and spatial evidence.`, usage: {} };
      },
    });
    expect(result.state).toBe("AwaitingReveal");
    expect(viewerCalls).toBe(8);
    expect(monitorCalls).toBe(6);
    expect(log).toContain("event:MONITOR_INTERVENTION");
    expect(log).not.toContain("event:MONITOR_ATTEMPT_REJECTED");
    expect(log).toContain("sealed");
    expect(snapshots[0].monitor?.lockedBlocks?.map((block) => block.id)).toEqual(["locked-monitor-execution"]);
  });

  it("retries a transient empty Monitor response once without repeating Viewer work", async () => {
    const log: string[] = [];
    let viewerCalls = 0;
    let monitorCalls = 0;
    const result = await runAutomaticRcpSession({
      repository: fakeRepository(log), workspaceId: "w", profileId: "p", providerConfig: config, model,
      protocol: getFullRcp("en"), sessionLanguage: "en", requestedSettings: { maxOutputTokens: 1024 }, maxRetries: 5,
      monitor: { providerConfig: config, model },
      chat: async ({ messages }) => {
        const monitorRequest = messages.some((message) => message.role === "system" && message.content.includes("AI Monitor conducting a blind"));
        if (monitorRequest) {
          monitorCalls += 1;
          if (monitorCalls === 1) throw new Error("provider returned an empty assistant response");
          return { content: "CONTINUE_PROTOCOL", usage: {} };
        }
        viewerCalls += 1;
        return { content: `Distinct Viewer response ${viewerCalls}.`, usage: {} };
      },
    });
    expect(result.state).toBe("AwaitingReveal");
    expect(viewerCalls).toBe(6);
    expect(monitorCalls).toBe(5);
    expect(log.filter((entry) => entry === "event:MONITOR_PROVIDER_ERROR")).toHaveLength(1);
  });

  it("retries a truncated Monitor completion with a larger budget without repeating Viewer work", async () => {
    const log: string[] = [];
    let viewerCalls = 0;
    let monitorCalls = 0;
    const monitorBudgets: number[] = [];
    const result = await runAutomaticRcpSession({
      repository: fakeRepository(log), workspaceId: "w", profileId: "p", providerConfig: config, model,
      protocol: getFullRcp("en"), sessionLanguage: "en", requestedSettings: { maxOutputTokens: 1024 }, maxRetries: 5,
      monitor: { providerConfig: config, model },
      chat: async ({ messages, settings }) => {
        const monitorRequest = messages.some((message) => message.role === "system" && message.content.includes("AI Monitor conducting a blind"));
        if (monitorRequest) {
          monitorCalls += 1;
          monitorBudgets.push(settings.effective.maxOutputTokens ?? 0);
          if (monitorCalls === 1) return { content: "Partial reasoning-era output", finishReason: "length", usage: {} };
          return { content: "CONTINUE_PROTOCOL", usage: {} };
        }
        viewerCalls += 1;
        return { content: `Distinct Viewer response ${viewerCalls}.`, usage: {} };
      },
    });
    expect(result.state).toBe("AwaitingReveal");
    expect(viewerCalls).toBe(6);
    expect(monitorCalls).toBe(5);
    expect(monitorBudgets.slice(0, 2)).toEqual([16384, 32768]);
    expect(log.filter((entry) => entry === "event:MONITOR_PROVIDER_ERROR")).toHaveLength(1);
  });

  it("withholds a Special Task from AI Monitor before Phase 4 and includes it from Phase 4 onward", async () => {
    const monitorPackets: string[] = [];
    await runAutomaticRcpSession({
      repository: fakeRepository([]), workspaceId: "w", profileId: "p", providerConfig: config, model,
      protocol: getFullRcp("en"), sessionLanguage: "en", requestedSettings: { maxOutputTokens: 1024 },
      specialTask: { selectedOptions: ["subject_a", "subject_b"] }, monitor: { providerConfig: config, model },
      chat: async ({ messages }) => {
        const monitorRequest = messages.some((message) => message.role === "system" && message.content.includes("AI Monitor conducting a blind"));
        if (monitorRequest) {
          monitorPackets.push(messages.at(-1)?.content ?? "");
          return { content: "CONTINUE_PROTOCOL", usage: {} };
        }
        return { content: "Distinct Viewer evidence for the current phase.", usage: {} };
      },
    });
    expect(monitorPackets).toHaveLength(4);
    expect(monitorPackets[0]).toContain("CURRENT PHASE: 2");
    expect(monitorPackets[0]).not.toContain("SPECIAL MONITOR TASK");
    expect(monitorPackets[1]).toContain("CURRENT PHASE: 3");
    expect(monitorPackets[1]).not.toContain("SPECIAL MONITOR TASK");
    expect(monitorPackets[2]).toContain("CURRENT PHASE: 4");
    expect(monitorPackets[2]).toContain("SPECIAL MONITOR TASK");
    expect(monitorPackets[2]).toContain("Subject A");
    expect(monitorPackets[2]).toContain("Subject B");
    expect(monitorPackets[3]).toContain("SPECIAL MONITOR TASK");
    expect(monitorPackets.some(packet => packet.includes("CURRENT PHASE: 6"))).toBe(false);
  });

  it("honors STOP after sealing and never auto-reveals the target", async () => {
    const log: string[] = [];
    const abort = new AbortController();
    const repository = fakeRepository(log);
    repository.sealPreReveal = async () => { log.push("sealed"); abort.abort(); };
    repository.acceptReveal = async () => { log.push("REVEAL-MUST-NOT-HAPPEN"); };
    const target = { id: "secret", collection: "user" as const, title: "Secret", revealText: "TRUE TARGET", tags: [], sourceMetadata: {}, createdAt: "now", updatedAt: "now" };
    const result = await runAutomaticRcpSession({ repository, workspaceId: "w", profileId: "p", providerConfig: config, model, protocol: getFullRcp("en"), sessionLanguage: "en", requestedSettings: { maxOutputTokens: 1024 }, automaticTarget: target, signal: abort.signal, chat: async () => ({ content: "Distinct blind evidence for the current protocol phase.", usage: {} }) });
    expect(result.state).toBe("Interrupted");
    expect(result.stopReason).toBe("USER STOP");
    expect(log).not.toContain("REVEAL-MUST-NOT-HAPPEN");
    expect(log).not.toContain("target-used");
  });

  it("passes STOP into an in-flight provider request instead of waiting for its timeout", async () => {
    const log: string[] = [];
    const abort = new AbortController();
    let requestStarted!: () => void;
    const started = new Promise<void>((resolve) => { requestStarted = resolve; });
    const run = runAutomaticRcpSession({
      repository: fakeRepository(log), workspaceId: "w", profileId: "p", providerConfig: config, model,
      protocol: getFullRcp("en"), sessionLanguage: "en", requestedSettings: { maxOutputTokens: 1024 }, signal: abort.signal,
      chat: async (request) => new Promise((_, reject) => {
        requestStarted();
        request.signal?.addEventListener("abort", () => reject(new DOMException("cancelled", "AbortError")), { once: true });
      }),
    });
    await started;
    abort.abort();
    const result = await run;
    expect(result.state).toBe("Interrupted");
    expect(result.stopReason).toBe("USER STOP");
  });

  it("accepts an image-only automatic target after the blind transcript is sealed", async () => {
    const log: string[] = [];
    const target = {
      id: "image_target", collection: "user" as const, title: "Image target",
      revealArtifacts: [{ artifactId: "a", path: "/managed/a.png", originalFileName: "a.png", mimeType: "image/png", size: 10, sha256: "a".repeat(64) }],
      tags: [], sourceMetadata: {}, createdAt: "now", updatedAt: "now",
    };
    const result = await runAutomaticRcpSession({
      repository: fakeRepository(log), workspaceId: "w", profileId: "p", providerConfig: config, model,
      protocol: getFullRcp("en"), sessionLanguage: "en", requestedSettings: { maxOutputTokens: 1024 }, automaticTarget: target,
      chat: async () => ({ content: "Independent blind evidence for the current protocol phase.", usage: {} }),
    });
    expect(result.state).toBe("Revealed");
    expect(log.indexOf("sealed")).toBeLessThan(log.indexOf("target-used"));
  });

  it("detects obvious repetitive generation loops", () => {
    expect(detectRepetitiveOutput(Array(60).fill("same repeated perceptual fragment over and over").join("\n"))).toBe(true);
    expect(detectRepetitiveOutput(Array(12).fill("Deskryptor zaawansowany: sztuczne - wykonane przez człowieka").join("\n"))).toBe(false);
    expect(detectRepetitiveOutput("A concise, varied response.")).toBe(false);
  });

  it("omits only the opening sketch sentence in the new RCP revision", () => {
    expect(RCP_CONTROLLER_PROMPT_VERSION).toBe("1.3.0");
    for (const language of ["en", "pl"] as const) for (const mode of ["with_code", "without_code"] as const) {
      for (let phase = 1; phase <= 6; phase++) {
        const previous = rcpPhasePrompt(language, phase, "1234 5678", mode, "1.2.0");
        const current = rcpPhasePrompt(language, phase, "1234 5678", mode);
        expect(current).toBe(phase === 1 ? previous.slice(0, previous.lastIndexOf("\n")) : previous);
      }
    }
    expect(rcpPhasePrompt("en", 1, "1234 5678")).not.toMatch(/ASCII sketch[\s\S]*fenced code block/i);
    expect(rcpPhasePrompt("pl", 1, "1234 5678")).not.toMatch(/szkic ASCII[\s\S]*bloku kodu/i);
    expect(rcpPhasePrompt("en", 2, "1234 5678")).not.toMatch(/ASCII sketch/i);
    expect(rcpPhasePrompt("pl", 2, "1234 5678")).not.toMatch(/szkic ASCII/i);
  });
});

it("B2 RCP freezes the analytical policy independently of actual blind requests",async()=>{
 const snapshots:SessionSnapshot[]=[],budgets:number[]=[];
 const policy={version:2 as const,initialTokens:32768 as const,recoveryTokens:49152 as const};
 let calls=0;
 await runAutomaticRcpSession({repository:fakeRepository([],snapshots),workspaceId:"w",profileId:"p",providerConfig:config,model,protocol:getFullRcp("en"),sessionLanguage:"en",requestedSettings:{maxOutputTokens:8192},operationKind:"research_viewer",viewerOutputPolicy:{version:1,initialTokens:16384,recoveryTokens:32768,preserveConfiguredBudget:false},postRevealOutputPolicy:policy,chat:async request=>{
  budgets.push(request.settings.effective.maxOutputTokens!);return {content:`Blind sensory evidence ${++calls}`,finishReason:"stop",usage:{}};
 }});
 expect(snapshots[0].postRevealOutputPolicy).toEqual(policy);
 expect(snapshots[0].postRevealOutputPolicy).not.toBe(policy);
 expect(budgets.length).toBeGreaterThan(0);expect(new Set(budgets)).toEqual(new Set([16384]));
 expect(JSON.parse(JSON.stringify(snapshots[0])).postRevealOutputPolicy).toEqual(policy);
});

it.each([2, 3, 4, "Monitor command"])("keeps Full RCP incomplete when %s returns a sketch loop", async (stage) => {
  const log: string[] = [];
  const monitorCommand = "Move 100 meters above the reported area and sketch the spatial data.";
  let loopCalls = 0;
  const result = await runAutomaticRcpSession({
    repository: fakeRepository(log), workspaceId: "w", profileId: "p", providerConfig: config, model,
    protocol: getFullRcp("en"), sessionLanguage: "en", requestedSettings: { maxOutputTokens: 1024 },
    ...(stage === "Monitor command" ? { monitor: { providerConfig: config, model } } : {}),
    chat: async ({ messages }) => {
      if (messages.some(message => message.role === "system" && message.content.includes("AI Monitor conducting a blind"))) {
        return { content: monitorCommand, usage: {} };
      }
      const prompt = messages.at(-1)?.content ?? "";
      if (stage === "Monitor command" ? prompt.includes(monitorCommand) : prompt.includes(`Now execute Phase ${stage} only`)) {
        loopCalls += 1;
        return { content: "Incomplete observations\n" + "-".repeat(12_000), finishReason: "length", usage: {} };
      }
      return { content: "Distinct complete observations.", usage: {} };
    },
  });
  expect(loopCalls).toBe(2);
  expect(result.state).toBe("Interrupted");
  expect(log.filter(item => item === "event:VIEWER_OUTPUT_INCOMPLETE")).toHaveLength(2);
  expect(log).not.toContain("sealed");
  expect(log).not.toContain("reveal");
});

it.each([true,false])("isolates RCP sketches, repairs and failure (success=%s)",async success=>{
  let phase=0, drawings=0;
  const log:string[]=[];
  const snapshots:SessionSnapshot[]=[];
  const seen:string[]=[];
  const result=await runAutomaticRcpSession({
    repository:fakeRepository(log,snapshots),workspaceId:"w",profileId:"p",providerConfig:config,model,
    protocol:getFullRcp("en"),sessionLanguage:"en",requestedSettings:{maxOutputTokens:16384},svgSketches:true,
    chat:async({messages})=>{
      const text=JSON.stringify(messages);
      if(text.includes("Sketch only spatial")){
        drawings++;
        seen.push(phase+" "+text);
        return {content:success && drawings%2===0?'<svg><circle cx="7" cy="8" r="5"/></svg>':'<svg><circle cx="7" bogus="abc">',usage:{}};
      }
      seen.push("RV "+text);
      return {content:"phase "+(++phase)+" unique response",usage:{}};
    }
  });
  expect(phase).toBe(6);
  expect(drawings).toBe(success?6:9);
  expect(snapshots[0].svgSketches).toBe(true);
  expect(log.filter(l=>l==="event:RCP_SVG")).toHaveLength(3);
  expect(seen.filter(x=>x.startsWith("RV")).join("")).not.toMatch(/<svg|bogus|Sketch only spatial/);
  expect(result.transcript).not.toContain("<svg");
  for(const p of [2,3,4]){
    const attempts=seen.filter(x=>x.startsWith(String(p)));
    expect(attempts).toHaveLength(success?2:3);
    for(const text of attempts.slice(1)){
      expect(text).toContain("Missing cy");
      expect(text).toContain("Missing r");
      expect(text).toContain("Unsupported bogus");
      expect(text).toContain("/></svg>");
    }
  }
});
