// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareFieldGuideForSession } from "../aiCenter/fieldGuide";
import { prepareViewerNotesForSession } from "../aiCenter/viewerNotes";
import type { AiIdentity, ViewerNoteBundle } from "../aiCenter/types";
import type { FieldGuideBundle } from "../aiCenter/fieldGuideTypes";
import { sha256Text } from "../application/sha256";
import { normalizeModelDiscovery } from "../providers/capabilities";
import { estimateProviderInputTokens } from "../providers/inputTokenEstimate";
import { discoverOpenRouterModelEndpoints, providerChatAttempt } from "../providers/native";
import type { ProviderChatAttempt } from "../providers/requestExecutor";
import type { ProviderConfig } from "../providers/types";
import { serializePostRevealTurn } from "../sessions/postRevealTranscript";
import type { RvSession, SessionEventRecord, SessionSnapshot } from "../sessions/types";
import type { AppRepository } from "../storage/repository";
import { BrowserRepository } from "../storage/browserRepository";
import { captureCurrentResearchFieldGuide, researchPromptFromFieldGuide } from "../research/fieldGuidePolicy";
import type { Profile } from "../types";
import { prepareDreaming, startPreparedDreaming } from "./prepare";
import { executeDreamingReview } from "./reviewExecution";
import { executeDreamingMemory } from "./memoryExecution";
import { dreamingExport } from "../exports/dreaming";


vi.mock("../providers/native", async importOriginal => ({
  ...await importOriginal<typeof import("../providers/native")>(),
  discoverOpenRouterModelEndpoints: vi.fn(),
  providerChatAttempt: vi.fn(),
}));

const profile = { id: "p", cleanStart: true } as Profile;

function fixtures(provider: ProviderConfig["provider"] = "openai") {
  const config = {
    id: "config", provider, label: "Provider", credentialId: "credential",
    credentialFingerprint: "fingerprint", enabled: true, createdAt: "t", updatedAt: "t",
  } satisfies ProviderConfig;
  const [model] = normalizeModelDiscovery(config, provider === "google" ? { models: [{ name: "models/m" }] } : { data: [{ id: "m", context_length: 256_000 }] });
  model.capabilities = { ...model.capabilities, source: "provider", contextTokens: 256_000, maxOutputTokens: 65_536 };
  const identity = {
    id: "viewer", role: "viewer", profileId: profile.id, providerConfigId: config.id,
    credentialFingerprint: config.credentialFingerprint, provider, modelId: model.modelId, modelRoute: model.route, routeStatus: "available",
  } as AiIdentity;
  const guides: { current?: FieldGuideBundle } = {};
  const sessions: RvSession[] = [];
  const snapshots = new Map<string, SessionSnapshot>();
  const events = new Map<string, SessionEventRecord[]>();
  const create = vi.fn(async (_scope, _id, snapshot) => ({ id: "created", snapshot }));
  const postReveal = "original Viewer evidence";
  const addSession = (id: string, completedAt: string, language: "pl" | "en" = "en") => {
    sessions.push({
      id, profileId: profile.id, workspaceId: "workspace", completedAt, state: "Completed",
      postRevealTranscript: serializePostRevealTurn("assistant", postReveal)
        + serializePostRevealTurn("monitor", "monitor only"), preRevealTranscript: "blind only",
    } as RvSession);
    snapshots.set(id, {
      sessionId: id, profileId: profile.id, workspaceId: "workspace", sessionLanguage: language,
      provider, modelId: model.modelId, modelRoute: model.route, providerConfigId: config.id,
      credentialId: config.credentialId, viewerNotes: { aiIdentityId: identity.id },
    } as SessionSnapshot);
    events.set(id, [
      { id: id + "-viewer", eventType: "POST_REVEAL_ASSISTANT", role: "assistant", content: postReveal, sequenceNumber: 1, sessionId: id, createdAt: completedAt },
      { id: id + "-monitor", eventType: "POST_REVEAL_MONITOR", role: "monitor", content: "monitor only", sequenceNumber: 2, sessionId: id, createdAt: completedAt },
    ]);
  };
  const store = {
    listProfiles: async () => [profile],
    listAiIdentities: async () => [identity],
    listProviderConfigs: async () => [config],
    listProviderModels: async () => [model],
    listWorkspaces: async () => [{ id: "workspace", profileId: profile.id, kind: "rv" }],
    listRvSessions: async () => sessions,
    listTrainingRuns: vi.fn(async () => []),
    listArchivedTrainingRuns: async () => [],
    getSessionSnapshot: async (id: string) => snapshots.get(id),
    getReveal: async () => ({ source: "automatic_target" }),
    listSessionEvents: async (id: string) => events.get(id) ?? [],
    getExistingFieldGuideBundle: async () => guides.current ?? null,
    getExistingViewerNoteBundle: async (): Promise<ViewerNoteBundle | null> => null,
    listFieldGuideLegacyBaselines: async () => [],
    dreaming: { notebook: async () => ({ content: "", capacity: 512, revision: 0 }), list: async () => [], create },
  };
  const input = {
    repository: store as unknown as AppRepository, profile, viewerId: identity.id,
    language: "en", requestedSessions: 10, timeoutMs: 120_000,
  } as const;
  const setGuide = async (language: "pl" | "en", content: string) => {
    const id = language + "-guide";
    guides.current = {
      settings: { activeVersionId: id, capacityTokens: 2048 }, activeVersion: {
        id, language, content, contentSha256: await sha256Text(content),
      },
    } as FieldGuideBundle;
  };
  return { input, config, identity, model, addSession, events, sessions, store, create, setGuide, guides };
}

describe("Dreaming preparation", () => {
  it("filters before limiting, skips private text, and freezes the exact Dry Run at Start", async () => {
    const { input, addSession, sessions, events, create } = fixtures();
    addSession("foreign-language", "2026-12-01", "pl");
    addSession("inconsistent", "2026-11-30");
    events.get("inconsistent")![0].content = "different text";
    addSession("b", "2026-11-25");
    addSession("a", "2026-11-25");
    sessions.push(sessions.at(-1)!);
    for (let index = 1; index <= 10; index++) addSession(`older-${index}`, `2026-11-${String(index).padStart(2, "0")}`);
    const preview = await prepareDreaming(input);
    expect(preview.blockers).toEqual([]);
    expect(preview.selection.selected).toEqual(["a", "b", "older-10", "older-9", "older-8", "older-7", "older-6", "older-5", "older-4", "older-3"]);
    expect(preview.selection.excluded).toEqual([
      { sessionId: "foreign-language", reason: "binding" },
      { sessionId: "inconsistent", reason: "inconsistent_review" },
    ]);
    expect(preview.snapshot.sources).toHaveLength(10);
    expect(preview.snapshot.sources[0]).toMatchObject({ eventId: "a-viewer", text: "original Viewer evidence", sha256: await sha256Text("original Viewer evidence") });
    expect(JSON.stringify(preview.snapshot)).not.toMatch(/blind only|monitor only/);
    expect(preview.preparation.resources.budgets.map(budget => budget.requestedOutputTokens))
      .toEqual([32768, 49152, 34816, 51200, 33792, 50176]);
    expect(preview.preparation.resources).toMatchObject({ maxReviewTurns: 4, maxDispatches: 15, fullSessionRead: false });
    expect(create).not.toHaveBeenCalled();
    await startPreparedDreaming(input, preview);
    expect(create).toHaveBeenCalledExactlyOnceWith(preview.scope, expect.any(String), preview.snapshot);
    addSession("newer", "2026-12-01");
    await expect(startPreparedDreaming(input, preview)).rejects.toThrow("Run inputs changed");
    expect(create).toHaveBeenCalledTimes(1);
    expect(providerChatAttempt).not.toHaveBeenCalled();
  });

  it("uses a completed Training target once and excludes unresolved review checkpoints", async () => {
    const { input, addSession, sessions, events, store } = fixtures();
    addSession("trained", "2026-11-25");
    addSession("failed", "2026-11-26");
    addSession("telepathic", "2026-11-27");
    const { automaticPostRevealReviewRequest } = await import("../sessions/postReveal");
    sessions[0].postRevealTranscript = serializePostRevealTurn("user", automaticPostRevealReviewRequest("en"))
      + sessions[0].postRevealTranscript;
    (await store.getSessionSnapshot("telepathic"))!.telepathic = {} as SessionSnapshot["telepathic"];
    const list = store.listTrainingRuns as unknown as ReturnType<typeof vi.fn>;
    list.mockResolvedValue([{
      profileId: "p", status: "Paused", sessionIds: ["trained", "trained"],
      activeTargetCheckpoint: { sessionId: "failed", postRevealReviewFailure: "failed" },
    }]);
    // A provider receipt by itself does not make the failed target eligible.
    events.get("failed")!.push({ id: "receipt", sessionId: "failed", eventType: "PROVIDER_ATTEMPT",
      sequenceNumber: 3, role: "assistant", content: "private receipt", createdAt: "2026-11-26" });
    const preview = await prepareDreaming(input);
    expect(preview.selection.selected).toEqual(["trained"]);
    expect(preview.selection.excluded).toEqual([
      { sessionId: "telepathic", reason: "other_workflow" },
      { sessionId: "failed", reason: "inconsistent_review" },
    ]);
  });

  it("preflights ordered batches without dropping a source when one batch is too large", async () => {
    const { input, addSession, sessions, events, model } = fixtures();
    model.capabilities.contextTokens = 145_000;
    for (let index = 0; index < 3; index++) {
      const id = `s-${index}`;
      addSession(id, "2026-11-25");
      const content = "description ".repeat(4200).trim();
      sessions.at(-1)!.postRevealTranscript = serializePostRevealTurn("assistant", content);
      events.get(id)![0].content = content;
    }
    const preview = await prepareDreaming(input);
    expect(preview.blockers).toEqual([]);
    expect(preview.preparation.resources.sourceBatches.length).toBeGreaterThan(1);
    expect(preview.preparation.resources.promptVersion).toBe(2);
    expect(preview.preparation.resources.sourceBatches.flat()).toEqual(preview.selection.selected);
  });

  it("uses the current Polish version for English Dreaming without a choice", async () => {
    const { input, addSession, setGuide } = fixtures();
    addSession("first", "2026-11-25");
    await setGuide("pl", "Rozwinięty przewodnik");
    const preview = await prepareDreaming(input);
    expect(preview.blockers).toEqual([]);
    expect(preview.snapshot).toMatchObject({ language: "en", fieldGuideVersionId: "pl-guide" });
    expect(preview.preparation.memory.fieldGuide.content).toBe("Rozwinięty przewodnik");
  });

  it("rejects a changed active guide hash at Start even when its ID stays the same", async () => {
    const { input, addSession, setGuide, create } = fixtures();
    addSession("first", "2026-11-25");
    await setGuide("pl", "Rozwinięty przewodnik");
    await setGuide("en", "Different developed guide");
    const preview = await prepareDreaming(input);
    await setGuide("en", "Changed English guide");
    await expect(startPreparedDreaming(input, preview)).rejects.toThrow("Run inputs changed");
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects text corruption of the active guide with the old hash", async () => {
    const { input, addSession, setGuide, create, guides } = fixtures();
    addSession("first", "2026-11-25");
    await setGuide("pl", "Rozwinięty przewodnik");
    await setGuide("en", "Different developed guide");
    const preview = await prepareDreaming(input);
    guides.current!.activeVersion!.content = "Corrupt English guide";
    await expect(startPreparedDreaming(input, preview)).rejects.toThrow("Field Guide content hash mismatch");
    expect(create).not.toHaveBeenCalled();
  });

  it("treats unknown and insufficient Custom limits as advisory", async () => {
    const { input, model, addSession } = fixtures("custom_openai");
    addSession("review", "2026-11-25");
    delete model.capabilities.contextTokens;
    delete model.capabilities.maxOutputTokens;
    const plan = await prepareDreaming(input);
    expect(plan.blockers).toEqual([]);
    expect(plan.preparation.resources.budgets.every(b => b.unconfirmedContext)).toBe(true);
    model.capabilities.maxOutputTokens = 100;
    expect((await prepareDreaming(input)).blockers).toEqual([]);
    delete model.capabilities.maxOutputTokens;
    model.capabilities.contextTokens = 100;
    expect((await prepareDreaming(input)).blockers).toEqual([]);
    const retry = plan.preparation.resources.budgets.find(b => b.operation === "review" && b.slot === 1)!;
    model.capabilities.contextTokens = retry.requiredContext - 1;
    const adjusted = await prepareDreaming(input);
    expect(adjusted.preparation.resources.budgets.some(b => b.checkAtDispatch)).toBe(true);
  });

  it("still excludes missing review, missing reveal and unfinished blind sessions", async () => {
    const { input, store, sessions, events, addSession } = fixtures("custom_openai");
    for (const id of ["no-review", "no-reveal", "blind"]) addSession(id, "2026-11-25");
    Object.assign(sessions[0], {state: "Revealed", completedAt: undefined});
    events.set("no-review", []);
    Object.assign(store, { getReveal: async (id: string) => id === "no-reveal" ? null : {} });
    Object.assign(sessions[2], { state: "AwaitingReveal" });
    const preview = await prepareDreaming(input);
    expect(preview.selection.excluded.map(e => e.reason).sort()).toEqual(["incomplete", "missing_reveal", "missing_review"]);
    expect(preview.blockers).toContain("sources");
  });

  it("requires sources but lets a speculative retry exceed the reported limit", async () => {
    const { input, addSession, model, create } = fixtures();
    expect((await prepareDreaming(input)).blockers).toContain("sources");
    await expect(startPreparedDreaming(input)).rejects.toThrow("No matching");
    addSession("first", "2026-11-25");
    model.capabilities.maxOutputTokens = 40_000;
    const preview = await prepareDreaming(input);
    expect(preview.blockers).toEqual([]);
    expect(preview.preparation.resources.budgets[1]).toMatchObject({ verified: false, effectiveOutputTokens: 49152 });
    model.capabilities.contextTokens = 5000;
    await startPreparedDreaming(input, preview);
    expect(create).toHaveBeenCalledOnce();
  });

  it.each(["google", "openai", "anthropic", "zai", "deepseek", "mistral", "blackbox", "custom_openai", "ollama_cloud", "openrouter"] as const)(
    "starts %s without a preview or advertised limits", async provider => {
      const { input, model, addSession, create } = fixtures(provider);
      addSession("first", "2026-11-25");
      delete model.capabilities.contextTokens;
      delete model.capabilities.maxOutputTokens;
      const run = await startPreparedDreaming(input);
      expect(create).toHaveBeenCalledOnce();
      expect(run.snapshot.preparation?.resources.budgets[1]).toMatchObject({ verified: false, effectiveOutputTokens: 49152 });
    },
  );

  it("ignores confidence and parameter order, but checks actual profile preferences", async () => {
    const { input, model, addSession, create } = fixtures("custom_openai");
    addSession("first", "2026-11-25");
    model.capabilities.supportedParameters = ["top_p", "temperature"];
    model.capabilities.temperature = { supported: true, confidence: "verified" };
    const plan = await prepareDreaming(input);
    model.capabilities.temperature.confidence = "unknown";
    model.capabilities.supportedParameters.reverse();
    const run = await startPreparedDreaming(input, plan);
    expect(run.snapshot.preparation?.resources.budgets[0].settings.effective.temperature).toBe(0.9);
    await expect(startPreparedDreaming({ ...input, profile: {
      ...input.profile, defaultViewerModelId: model.modelId, defaultViewerTemperature: 0.3,
    } }, plan)).rejects.toThrow("Run inputs changed");
    expect(create).toHaveBeenCalledOnce();
  });

  it("shows OpenRouter endpoint recommendations only in the preview", async () => {
    const { input, addSession } = fixtures("openrouter");
    addSession("first", "2026-11-25");
    vi.mocked(discoverOpenRouterModelEndpoints).mockResolvedValue({
      data: { endpoints: [
        { tag: "strong", context_length: 256_000, max_completion_tokens: 65_536 },
        { tag: "small", context_length: 80_000, max_completion_tokens: 16_384 },
      ] },
    });
    const preview = await prepareDreaming(input);
    expect(preview.blockers).toEqual([]);
    expect(discoverOpenRouterModelEndpoints).toHaveBeenCalledTimes(1);
    expect(preview.preparation.resources.budgets.every(budget => budget.routing?.only?.join() === "strong")).toBe(true);
    const saved = await startPreparedDreaming(input, preview);
    expect(saved.snapshot.preparation!.resources.budgets.every(item => !item.routing)).toBe(true);
    expect(discoverOpenRouterModelEndpoints).toHaveBeenCalledTimes(1);
  });
});

describe("DREAM-6 transport acceptance matrix", () => {
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it.each([[10, false, undefined], [20, false, undefined], [30, false, undefined], [10, true, undefined], [10, false, "openrouter"], [10, false, "ollama_cloud"], [10, false, "openai"]] as const)("runs %i sources with the full lexicon through saved memory, Custom=%s, low limits=%s", async (requestedSessions, custom, lowLimits) => {
    const fixture = fixtures(lowLimits ?? (custom ? "custom_openai" : "openai"));
    const { model, config, identity, store, sessions, events, addSession } = fixture;
    model.capabilities.contextTokens = 175_000;
    if (custom) {
      delete model.capabilities.contextTokens;
      delete model.capabilities.maxOutputTokens;
      model.capabilities.source = "compatibility";
    }
    if (lowLimits) {
      model.capabilities.contextTokens = 4096;
      model.capabilities.maxOutputTokens = 1024;
      vi.mocked(discoverOpenRouterModelEndpoints).mockRejectedValue(new Error("offline"));
    }
    let writes = Promise.resolve();
    vi.stubGlobal("navigator", { locks: { request: (_name: string, _options: LockOptions, callback: (lock: object) => Promise<unknown>) => {
      const next = writes.then(() => callback({}));
      writes = next.then(() => undefined, () => undefined);
      return next;
    } } });
    localStorage.setItem("rvh.dev.profiles", JSON.stringify([profile]));
    localStorage.setItem("rvh.dev.ai_identities", JSON.stringify([identity]));
    const repository = Object.assign(new BrowserRepository(), {
      listAiIdentities: store.listAiIdentities, listProviderConfigs: store.listProviderConfigs,
      listProviderModels: store.listProviderModels, listWorkspaces: store.listWorkspaces,
      listRvSessions: store.listRvSessions, listTrainingRuns: store.listTrainingRuns, listArchivedTrainingRuns: store.listArchivedTrainingRuns,
      getRvSession: async (id: string) => sessions.find(session => session.id === id),
      getSessionSnapshot: store.getSessionSnapshot, getReveal: store.getReveal, listSessionEvents: store.listSessionEvents,
    }) as AppRepository;
    for (let index = 1; index <= 30; index++) {
      const id = `review-${String(index).padStart(2, "0")}`;
      addSession(id, "2026-11-25");
      if (custom && index <= 2) {
        Object.assign(sessions.at(-1)!, { state: "Revealed", completedAt: undefined, updatedAt: "2026-11-26" });
        if (index === 2) events.get(id)!.push({ eventType: "RV_USER_FINISHED", sequenceNumber: 3 } as SessionEventRecord);
      }
      const content = `${id}: retain the exception when the cues disagree. ` + "archive observation ".repeat(750).trim();
      sessions.at(-1)!.postRevealTranscript = serializePostRevealTurn("assistant", content);
      events.get(id)![0].content = content;
    }
    const route = { repository, profile, providerConfig: config, model, language: "en" as const, aiIdentityId: identity.id };
    const initialGuide = await prepareFieldGuideForSession(route);
    const frozenResearch = await captureCurrentResearchFieldGuide({ ...route, profileId: profile.id });
    const frozenPrompt = await researchPromptFromFieldGuide(frozenResearch);
    const input = { ...fixture.input, repository, requestedSessions };
    const started = performance.now();
    const preview = await prepareDreaming(input);
    expect(preview.blockers).toEqual([]);
    expect(preview.preparation.resources.budgets.map(budget => budget.effectiveOutputTokens))
      .toEqual([32768, 49152, 34816, 51200, 33792, 50176]);
    expect(preview.preparation.resources.promptVersion).toBe(2);
    expect(preview.preparation.resources.sourceBatches.flat()).toEqual(preview.selection.selected);
    expect(preview.selection.selected).toHaveLength(requestedSessions);
    if (custom) expect(preview.selection.selected.slice(0, 2)).toEqual(["review-01", "review-02"]);
    const run = await startPreparedDreaming(input, preview);
    if (lowLimits) expect(run.snapshot.preparation!.resources.budgets.every(item => !item.verified)).toBe(true);
    const discoveryCount = vi.mocked(discoverOpenRouterModelEndpoints).mock.calls.length;
    const delivered: string[] = [];
    const measured: Array<{ step: string; input: number; outputLimit: number }> = [];
    let guideAttempts = 0;
    const guideText = "  When cues disagree, retain the exception and mark the interpretation as tentative.\n";
    const notesText = "Separate conflicting observations before consolidating the working notes.  ";
    const oversize = "narrow intermittent detail ".repeat(requestedSessions === 30 ? 3_800 : 310).trim();
    const attempt: ProviderChatAttempt = vi.fn(async request => {
      const payload = request.messages[1].content;
      const match = payload.match(/INPUT DATA \(JSON\):\n([^\n]+)/);
      expect(match).not.toBeNull();
      const data = JSON.parse(match![1]);
      expect(payload).not.toContain("blind only");
      expect(payload).not.toContain("monitor only");
      const response = (step: string, value: unknown) => {
        measured.push({ step, input: estimateProviderInputTokens(request.messages).estimatedInputTokens,
          outputLimit: request.settings.effective.maxOutputTokens! });
        return { content: "```json\n" + JSON.stringify(value) + "\n```", finishReason: "stop", usage: {},
          responseEvidence: { version: 1 as const, transportOutcome: "response_finished" as const, boundary: "body_read" as const } };
      };
      if (data.requiredSourceIds) {
        expect(data.hypotheses).toBe("");
        expect(data.lexicon).toBe(preview.preparation.lexicon.content);
        expect(data).not.toHaveProperty("lexiconCatalog");
        expect(payload).not.toContain("You can return READ");
        if (!data.synthesis) delivered.push(...data.postReveal.map((source: { sessionId: string }) => source.sessionId));
        else expect(data.postReveal).toEqual([]);
        return response(data.synthesis ? "synthesis" : "review", { version: 1, action: "DONE",
          ...(data.synthesis || preview.preparation.resources.sourceBatches.length === 1 ? { hypotheses: "PRIVATE-NOTE" } : {}),
          sourceIds: data.requiredSourceIds, summary: "Hypothesis: preserve exceptions when the cues disagree." });
      }
      expect(payload).not.toContain("PRIVATE-NOTE");
      expect(data.acceptedReview).not.toHaveProperty("hypotheses");
      const sourceIds = [data.acceptedReview.sourceIds[0]];
      const common = { decision: "UPDATE", changeSummary: "Retain the exception", sourceIds };
      if (data.settledFieldGuide) {
        expect(data).not.toHaveProperty("lexicon");
        expect(payload).not.toContain(preview.preparation.lexicon.content);
        expect(data.settledFieldGuide.content).toBe(guideText);
        return response("notes", { ...common, notes: notesText });
      }
      expect(data.lexicon).toBe(preview.preparation.lexicon.content);
      if (++guideAttempts === 1) return response("guide", { ...common, fieldGuide: oversize });
      expect(payload).toContain(oversize);
      expect(payload).toContain("1843");
      return response("repair", { ...common, fieldGuide: guideText });
    });
    const execution = { repository, scope: run.scope, runId: run.id, attempt };
    const review = await executeDreamingReview(execution);
    expect(vi.mocked(discoverOpenRouterModelEndpoints).mock.calls.length).toBe(discoveryCount);
    expect(review.result?.sourceIds).toEqual(preview.selection.selected);
    expect((await prepareDreaming(input)).preparation.notebook?.content).toBe("PRIVATE-NOTE");
    expect(delivered).toEqual(preview.selection.selected.map((_, i) => "S" + String(i + 1).padStart(2, "0")));
    const batches = preview.preparation.resources.sourceBatches;
    if (requestedSessions === 30) expect(batches.map(batch => batch.length)).toEqual([10, 10, 10]);
    if (batches.length === 3) {
      expect(measured.map(item => item.step)).toEqual(["review", "review", "review", "synthesis"]);
    }
    const memory = await executeDreamingMemory(execution);
    expect(memory).toMatchObject({ state: "complete", results: { field_guide: { status: "updated" }, viewer_notes: { status: "updated" } } });
    expect(measured.slice(-3).map(item => item.outputLimit)).toEqual([34816, 51200, 33792]);
    expect((await prepareFieldGuideForSession(route))).toMatchObject({ versionId: memory.results.field_guide?.versionId, content: guideText });
    const { language: _language, ...notesRoute } = route;
    expect(await prepareViewerNotesForSession({ ...notesRoute, profileId: profile.id, enabled: true }))
      .toMatchObject({ content: notesText, versionId: memory.results.viewer_notes?.versionId });
    expect(initialGuide.versionId).not.toBe(memory.results.field_guide?.versionId);
    expect(await researchPromptFromFieldGuide(frozenResearch)).toEqual(frozenPrompt);
    expect(frozenPrompt.content).not.toContain(guideText);
    const exported = JSON.parse((await dreamingExport(execution)).content);
    expect(exported).toMatchObject({ state: "complete", memory });
    expect(exported.attempts).toHaveLength(measured.length);
    const saved = await repository.dreaming.get(run.scope, run.id);
    const guideReceipt = saved?.attempts.find(item => item.operation === "field_guide" && item.slot === 1)?.outcome;
    const notesReceipt = saved?.attempts.find(item => item.operation === "viewer_notes")?.outcome;
    if (guideReceipt?.kind !== "response_received" || notesReceipt?.kind !== "response_received") {
      throw new Error("Missing Dreaming update receipts.");
    }
    const guideVersion = (await repository.listFieldGuideVersions(identity.id)).find(version => version.id === memory.results.field_guide?.versionId);
    const notesVersion = (await repository.listViewerNoteVersions(identity.id)).find(version => version.id === memory.results.viewer_notes?.versionId);
    expect(guideVersion?.sourceSnapshot.dreamingResponseSha256).toBe(await sha256Text(guideReceipt.receipt.text));
    expect(notesVersion?.sourceSnapshot.dreamingResponseSha256).toBe(await sha256Text(notesReceipt.receipt.text));
    expect(providerChatAttempt).not.toHaveBeenCalled();
    if (process.env.DREAMING_ACCEPTANCE_TRACE === "1") {
      console.info("DREAM-6 trace", JSON.stringify({ requestedSessions, lexiconMode: "full",
        batches: batches.map(batch => batch.length), lexiconReads: review.reads.length,
        estimatedInput: measured.reduce((sum, item) => sum + item.input, 0), steps: measured, elapsedMs: Math.round(performance.now() - started) }));
    }
  }, 15_000);
});
