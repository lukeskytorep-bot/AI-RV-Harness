import type { DreamingV2SettlementRow } from "../storage/dreamingV2";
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

import { prepareDreamingV2, startPreparedDreamingV2 } from "./prepareV2";
import { reservePreparedDreamingV2Attempt } from "./attemptExecution";
import { executeDreamingV2Analysis } from "./v2Execution";
import { dreamingV2State } from "./v2History";
import { buildDreamingV2Messages, dreamingV2Paths, forecastDreamingV2Messages } from "./v2Messages";
import { canonicalDreamingJson, makeHypothesisCatalog, type DreamingV2Run } from "./v2StorageContract";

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
  const [model] = normalizeModelDiscovery(config, { data: [{ id: "m", context_length: 256_000 }] });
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
    dreaming: { list: async () => [], create },
  };
  const input = {
    repository: store as unknown as AppRepository, profile, viewerId: identity.id,
    language: "en", requestedSessions: 10, lexiconMode: "concepts", timeoutMs: 120_000,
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
    expect(preview.preparation.resources).toMatchObject({ maxReviewTurns: 4, maxDispatches: 12, fullSessionRead: false });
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
    expect(preview.preparation.resources.sourceBatches.flat()).toEqual(preview.selection.selected);
  });

  it("uses the current Polish version for English Dreaming without a choice", async () => {
    const { input, addSession, setGuide, create } = fixtures();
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

  it("blocks unverified capacity and an empty source selection before persisting", async () => {
    const { input, addSession, model, create } = fixtures();
    expect((await prepareDreaming(input)).blockers).toContain("sources");
    addSession("first", "2026-11-25");
    model.capabilities.maxOutputTokens = 40_000;
    const preview = await prepareDreaming(input);
    expect(preview.blockers).toEqual(["capacity"]);
    await expect(startPreparedDreaming(input, preview)).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  });

  it("verifies endpoint capacity once per discovery and pins only eligible OpenRouter routes", async () => {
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
  });
});

describe("DREAM-6 transport acceptance matrix", () => {
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  const matrix = ([10, 20, 30] as const).flatMap(requestedSessions =>
    (["full", "concepts"] as const).map(lexiconMode => ({ requestedSessions, lexiconMode })));

  it.each(matrix)("runs $requestedSessions sources in $lexiconMode mode through saved memory", async ({ requestedSessions, lexiconMode }) => {
    const fixture = fixtures();
    const { model, config, identity, store, sessions, events, addSession } = fixture;
    model.capabilities.contextTokens = 175_000;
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
      const content = `${id}: retain the exception when the cues disagree. ` + "archive observation ".repeat(750).trim();
      sessions.at(-1)!.postRevealTranscript = serializePostRevealTurn("assistant", content);
      events.get(id)![0].content = content;
    }
    const route = { repository, profile, providerConfig: config, model, language: "en" as const, aiIdentityId: identity.id };
    const initialGuide = await prepareFieldGuideForSession(route);
    const frozenResearch = await captureCurrentResearchFieldGuide({ ...route, profileId: profile.id });
    const frozenPrompt = await researchPromptFromFieldGuide(frozenResearch);
    const input = { ...fixture.input, repository, requestedSessions, lexiconMode };
    const started = performance.now();
    const preview = await prepareDreaming(input);
    expect(preview.blockers).toEqual([]);
    expect(preview.preparation.resources.budgets.map(budget => budget.effectiveOutputTokens))
      .toEqual([32768, 49152, 34816, 51200, 33792, 50176]);
    expect(preview.preparation.resources.sourceBatches.flat()).toEqual(preview.selection.selected);
    expect(preview.selection.selected).toHaveLength(requestedSessions);
    const run = await startPreparedDreaming(input, preview);
    const delivered: string[] = [];
    const measured: Array<{ step: string; input: number; outputLimit: number }> = [];
    let didRead = false;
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
        if (lexiconMode === "full") expect(data.lexicon).toBe(preview.preparation.lexicon.content);
        else expect(data).not.toHaveProperty("lexicon");
        if (data.lexiconCatalog && !didRead && payload.includes("You can return READ")) {
          didRead = true;
          return response("read", { version: 1, action: "READ", ids: [data.lexiconCatalog[0].id] });
        }
        if (didRead) expect(data.lexiconFragments).toHaveLength(1);
        if (!data.synthesis) delivered.push(...data.postReveal.map((source: { sessionId: string }) => source.sessionId));
        else expect(data.postReveal).toEqual([]);
        return response(data.synthesis ? "synthesis" : "review", { version: 1, action: "DONE",
          sourceIds: data.requiredSourceIds, summary: "Hypothesis: preserve exceptions when the cues disagree." });
      }
      const sourceIds = [data.acceptedReview.sourceIds[0]];
      const common = { decision: "UPDATE", changeSummary: "Retain the exception", sourceIds };
      if (data.settledFieldGuide) {
        expect(data.settledFieldGuide.content).toBe(guideText);
        return response("notes", { ...common, notes: notesText });
      }
      if (++guideAttempts === 1) return response("guide", { ...common, fieldGuide: oversize });
      expect(payload).toContain(oversize);
      expect(payload).toContain("1843");
      return response("repair", { ...common, fieldGuide: guideText });
    });
    const execution = { repository, scope: run.scope, runId: run.id, attempt };
    const review = await executeDreamingReview(execution);
    expect(review.result?.sourceIds).toEqual(preview.selection.selected);
    expect(delivered).toEqual(preview.selection.selected);
    const batches = preview.preparation.resources.sourceBatches;
    if (requestedSessions === 30) expect(batches.map(batch => batch.length)).toEqual([10, 10, 10]);
    expect(didRead).toBe(lexiconMode === "concepts" && batches.length < 3);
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
      console.info("DREAM-6 trace", JSON.stringify({ requestedSessions, lexiconMode,
        batches: batches.map(batch => batch.length), lexiconReads: review.reads.length,
        estimatedInput: measured.reduce((sum, item) => sum + item.input, 0), steps: measured, elapsedMs: Math.round(performance.now() - started) }));
    }
  }, 15_000);
});

describe("D2-2 Dreaming V2 preparation", () => {
  function v2Fixture(
    language: "pl" | "en", requestedSessions: 10 | 20 | 30, lexiconMode: "full" | "concepts",
    provider: ProviderConfig["provider"] = "openai",
  ) {
    const fixture = fixtures(provider);
    fixture.model.capabilities.contextTokens = 512_000;
    const history = vi.fn(async () => ({ rows: [] as DreamingV2SettlementRow[], catalog: await makeHypothesisCatalog(0, [], []) }));
    const create = vi.fn();
    const get = vi.fn();
    const saveAttempts = vi.fn();
    const repository = { ...fixture.store, dreamingV2: { history, list: async () => [], create, get, saveAttempts } } as unknown as AppRepository;
    const input = { ...fixture.input, language, requestedSessions, lexiconMode, repository };
    for (let index = 0; index < requestedSessions; index++) fixture.addSession(`s${index}`, "2026-11-25", language);
    return { ...fixture, input, history, createV2: create, get, saveAttempts };
  }

  it.each([["en", "pl"], ["pl", "en"]] as const)(
    "Dreaming V1 and V2 in %s read one %s guide and refuse a stale preview",
    async (language, previous) => {
      const { input, setGuide, createV2 } = v2Fixture(language, 10, "full");
      await setGuide(previous, "Shared content — łuk");
      const read = vi.spyOn(input.repository, "getExistingFieldGuideBundle");
      const v1 = await prepareDreaming(input);
      const v2 = await prepareDreamingV2(input);
      expect(read.mock.calls).toEqual([[input.viewerId], [input.viewerId]]);
      expect(v2.snapshot.preparation.memory.fieldGuide).toEqual(v1.preparation.memory.fieldGuide);
      expect(v2.snapshot.fieldGuideVersionId).toBe(previous + "-guide");
      expect(v2.blockers).toEqual([]);
      await setGuide(previous, "Changed before start");
      await expect(startPreparedDreamingV2(input, v2)).rejects.toThrow();
      expect(createV2).not.toHaveBeenCalled();
    },
  );

  it.each((["pl", "en"] as const).flatMap(language =>
    ([10, 20, 30] as const).flatMap(requestedSessions =>
      (["full", "concepts"] as const).map(lexiconMode => ({ language, requestedSessions, lexiconMode }))),
  ))("freezes $language $requestedSessions $lexiconMode measured slots", async options => {
    const { input, createV2 } = v2Fixture(options.language, options.requestedSessions, options.lexiconMode);
    const preview = await prepareDreamingV2(input);
    expect(preview.blockers).toEqual([]);
    expect(preview.snapshot.sources).toHaveLength(options.requestedSessions);
    expect(preview.snapshotSha256).toBe(await sha256Text(canonicalDreamingJson(preview.snapshot)));
    expect(JSON.stringify(preview.snapshot)).not.toMatch(/blind only|monitor only/);
    const budgets = preview.snapshot.preparation.resources.budgets;
    const paths = dreamingV2Paths(preview.snapshot);
    expect(budgets).toHaveLength(paths.length * 2);
    expect(paths.filter(path => path.operation === "review")).toHaveLength(options.lexiconMode === "full" ? 1 : 4);
    expect(budgets.every(row => row.verified)).toBe(true);
    expect(budgets.filter(row => row.slot === 1).every(row => row.replayUnits! >= 32768 * 8)).toBe(true);
    expect(createV2).not.toHaveBeenCalled();
    await startPreparedDreamingV2(input, preview);
    expect(createV2).toHaveBeenCalledExactlyOnceWith(preview.scope, expect.any(String), preview.snapshot);
    expect(providerChatAttempt).not.toHaveBeenCalled();
  });

  it.each((["pl", "en"] as const).flatMap(language =>
    ([10, 20, 30] as const).flatMap(requestedSessions =>
      (["full", "concepts"] as const).map(lexiconMode => ({ language, requestedSessions, lexiconMode }))),
  ))("measures $language $requestedSessions $lexiconMode with a near-limit catalogue", async options => {
    const { input, history, events, sessions, store, setGuide } = v2Fixture(
      options.language, options.requestedSessions, options.lexiconMode,
    );
    const pl = options.language === "pl";
    const observation = pl ? "Porównaj zapisane wrażenia z wynikiem i odnotuj rozbieżności. "
      : "Compare the recorded impressions to the outcome and note any differences. ";
    const reviews = pl ? "Widoczna jest zmiana jasności, ale położenie pozostaje niepewne. "
      : "The brightness changes, but the position remains uncertain. ";
    for (const [index, session] of sessions.entries()) {
      const review = `${index + 1}. ${reviews.repeat(85).slice(0, 4523)}`;
      events.get(session.id)![0].content = review;
      session.postRevealTranscript = serializePostRevealTurn("assistant", review);
    }
    await setGuide(options.language, observation.repeat(120).slice(0, 5950));
    const notes = observation.repeat(60).slice(0, 2950);
    const notesHash = await sha256Text(notes);
    vi.spyOn(store, "getExistingViewerNoteBundle").mockResolvedValue({
      settings: { capacityTokens: 1024, activeVersionId: "notes" },
      activeVersion: { id: "notes", content: notes, contentSha256: notesHash },
    } as ViewerNoteBundle);
    const active = Array.from({ length: 32 }, (_, index) => ({
      id: `h-${index}`, revision: 1, title: `Hypothesis ${index + 1}`,
      statement: observation.repeat(12).slice(0, 165), scopeOfClaim: "This profile",
      nextCheck: "Independent check", reason: "Observed", lifecycle: "open" as const, assessment: "new" as const,
    }));
    history.mockResolvedValue({ rows: [], catalog: await makeHypothesisCatalog(1, active, []) });
    const preview = await prepareDreamingV2(input);
    expect(preview.blockers, `Hypothesis context has ${preview.hypothesisContextTokens} tokens`).toEqual([]);
    expect(preview.selection.selected).toHaveLength(options.requestedSessions);
    expect(preview.hypothesisContextTokens).toBeGreaterThan(7600);
    expect(preview.hypothesisContextTokens).toBeLessThanOrEqual(8192);
    const { budgets } = preview.snapshot.preparation.resources;
    expect(budgets).toHaveLength(dreamingV2Paths(preview.snapshot).length * 2);
    for (const row of budgets) {
      expect(row.verified).toBe(true);
      expect(row.effectiveOutputTokens).toBe(row.requestedOutputTokens);
      expect(row.requiredContext).toBe(row.inputTokens + row.requestedOutputTokens + 1024);
      expect(row.requestBytes).toBeLessThan(8 * 1024 * 1024);
      expect(row.refusal).toBeUndefined();
      if (process.env.DREAMING_ACCEPTANCE_TRACE === "1") {
        console.info("D2-6-MEASUREMENT", JSON.stringify({ ...options, hypothesisTokens: preview.hypothesisContextTokens, ...row }));
      }
    }
    expect(providerChatAttempt).not.toHaveBeenCalled();
  });

  it("keeps the active text intact and blocks a combined history context above 8192 tokens", async () => {
    const { input, history, createV2 } = v2Fixture("en", 10, "full");
    const active = Array.from({ length: 28 }, (_, index) => ({
      id: `h-${index}`, revision: 1, title: "Test", statement: "x".repeat(540), scopeOfClaim: "This profile",
      nextCheck: "Independent check", reason: "Observed", lifecycle: "open" as const, assessment: "new" as const,
    }));
    history.mockResolvedValue({ rows: [], catalog: await makeHypothesisCatalog(1, active, []) });
    const preview = await prepareDreamingV2(input);
    expect(preview.blockers).not.toContain("hypothesis_capacity");
    expect(preview.hypothesisContextTokens).toBeLessThanOrEqual(8192);
    expect(preview.snapshot.preparation.resources.hypothesisView?.omittedIds.length).toBeGreaterThan(0);
    expect(preview.snapshot.hypotheses.active).toEqual(active);
    expect(preview.snapshotSha256).not.toBeNull();
    expect(createV2).not.toHaveBeenCalled();
  });

  it("rejects Start if no-change history arrived since Dry Run", async () => {
    const { input, history, createV2 } = v2Fixture("en", 10, "full");
    const approved = await prepareDreamingV2(input);
    const { catalog } = await history();
    history.mockResolvedValue({ catalog, rows: [{
      runId: "no-change", sha256: "a".repeat(64), payload: '{"revisions":[],"evidence":[]}',
      baseRevision: catalog.revision, baseSha256: catalog.sha256, resultRevision: catalog.revision, resultSha256: catalog.sha256, createdAt: "t",
    }] });
    await expect(startPreparedDreamingV2(input, approved)).rejects.toThrow();
    expect(createV2).not.toHaveBeenCalled();
  });

  it("reserves a Venice attempt with sufficient context and an unconfirmed output ceiling", async () => {
    const { input, config, identity, model, get, saveAttempts } = v2Fixture("en", 10, "full", "custom_openai");
    const baseUrl = "https://api.venice.ai/api/v1";
    Object.assign(config, { baseUrl });
    identity.normalizedBaseUrl = baseUrl;
    const [discovered] = normalizeModelDiscovery({ ...config, baseUrl }, {
      data: [{ id: model.modelId, model_spec: { availableContextTokens: 512_000 } }],
    });
    model.capabilities = discovered.capabilities;
    const preview = await prepareDreamingV2(input);
    expect(preview.blockers).toEqual([]);
    expect(preview.snapshot.preparation.resources.budgets.every(row => !row.verified && row.unconfirmedOutput)).toBe(true);
    await startPreparedDreamingV2(input, preview);
    const run: DreamingV2Run = {
      id: "run", scope: preview.scope, snapshot: preview.snapshot, snapshotSha256: preview.snapshotSha256!,
      createdAt: "t", revision: 1, ownerEpoch: 1, owner: "owner", expiresAt: Date.now() + 30_000,
      phase: "running", attempts: [],
    };
    get.mockResolvedValue(run);
    const result = await reservePreparedDreamingV2Attempt({
      repository: input.repository, scope: preview.scope, runId: run.id, expectedRevision: 1,
      lease: { owner: "owner", epoch: 1 }, key: { operation: "review", turn: 0, slot: 0 },
    });
    expect(result.settings.effective.maxOutputTokens).toBe(16384);
    expect(saveAttempts).toHaveBeenCalledTimes(1);

    // The worst-case retry is above 64k, but the live request can still fit.
    model.capabilities.contextTokens = 64_000;
    const constrained = await prepareDreamingV2(input);
    expect(constrained.blockers).not.toContain("capacity");
    expect(constrained.snapshot.preparation.resources.budgets.some(row => row.unconfirmedOutput)).toBe(true);
    expect(constrained.snapshot.preparation.resources.budgets.every(row => row.capacityPolicy === "custom_advisory_v1")).toBe(true);
  });

  it("persists a known impossible Custom request as a non-resumable refusal before any reservation", async () => {
    const { input, model, get, saveAttempts } = v2Fixture("en", 10, "full", "custom_openai");
    model.capabilities.contextTokens = 500;
    model.capabilities.maxOutputTokens = 4_096;
    const preview = await prepareDreamingV2(input);
    expect(preview.blockers).not.toContain("capacity"); // Speculative retry remains advisory.
    let run: DreamingV2Run = {
      id: "custom-refused", scope: preview.scope, snapshot: preview.snapshot, snapshotSha256: preview.snapshotSha256!,
      createdAt: "t", revision: 0, ownerEpoch: 0, owner: null, expiresAt: 0, phase: "paused", attempts: [],
    };
    get.mockImplementation(async () => run);
    const claim = vi.fn(async (_scope: unknown, _id: string, owner: string) => {
      run = { ...run, owner, ownerEpoch: run.ownerEpoch + 1, revision: run.revision + 1,
        phase: "running", expiresAt: Date.now() + 30_000 };
      return { owner, epoch: run.ownerEpoch };
    });
    const updateLease = vi.fn(async (_scope: unknown, _id: string, _lease: unknown, action: "renew" | "stop", refusal?: string) => {
      if (action !== "stop") throw new Error("Unexpected lease renewal");
      run = { ...run, phase: "paused", owner: null, expiresAt: 0, revision: run.revision + 1,
        ...(refusal ? { preflightRefusal: refusal as DreamingV2Run["preflightRefusal"] } : {}) };
    });
    Object.assign(input.repository.dreamingV2, { claim, updateLease });
    const attempt = vi.fn();
    const execute = () => executeDreamingV2Analysis({ repository: input.repository, scope: preview.scope,
      runId: run.id, attempt });
    expect(await execute()).toMatchObject({ state: "failed", reason: "payload_exceeds_budget" });
    expect(run.preflightRefusal).toBe("payload_exceeds_budget");
    expect(dreamingV2State(run, [])).toBe("failed");
    expect(saveAttempts).not.toHaveBeenCalled();
    expect(attempt).not.toHaveBeenCalled();
    expect(claim).toHaveBeenCalledTimes(1);
    expect(await execute()).toMatchObject({ state: "failed", reason: "payload_exceeds_budget" });
    expect(claim).toHaveBeenCalledTimes(1); // No identical Resume loop.
  });

  it("permits Custom OpenAI dry run with unknown context and output metadata, but never certifies it", async () => {
    const { input, model } = v2Fixture("pl", 10, "full", "custom_openai");
    model.capabilities.contextTokens = undefined;
    model.capabilities.maxOutputTokens = undefined;
    const preview = await prepareDreamingV2(input);
    expect(preview.blockers).not.toContain("capacity");
    expect(preview.snapshot.preparation.resources.budgets.every(row => row.unconfirmedOutput)).toBe(true);
    expect(preview.snapshot.preparation.resources.budgets.every(row => row.capacityPolicy === "custom_advisory_v1")).toBe(true);
    expect(preview.snapshot.preparation.resources.budgets.every(row => row.requestedOutputTokens <= 16384)).toBe(true);
  });

  it("reports inadequate capacity without dropping any eligible evidence", async () => {
    const { input, model, createV2 } = v2Fixture("pl", 30, "concepts");
    model.capabilities.contextTokens = 64_000;
    const preview = await prepareDreamingV2(input);
    expect(preview.blockers).toContain("capacity");
    expect(preview.snapshot.sources).toHaveLength(30);
    expect(preview.snapshot.preparation.resources.budgets).toContainEqual(expect.objectContaining({
      operation: "reconsideration", slot: 1, verified: false, refusal: "capacity",
    }));
    await expect(startPreparedDreamingV2(input, preview)).rejects.toThrow();
    expect(createV2).not.toHaveBeenCalled();
  });

  it("requires an exact post-Reveal transcript and the full source window", async () => {
    const { input, sessions } = v2Fixture("en", 10, "full");
    sessions[0].postRevealTranscript = "";
    const preview = await prepareDreamingV2(input);
    expect(preview.blockers).toContain("sources");
    expect(preview.selection.excluded).toContainEqual({ sessionId: "s0", reason: "inconsistent_review" });
  });

  it("requires a fresh Dry Run when the hypothesis catalog changes", async () => {
    const { input, history, createV2 } = v2Fixture("pl", 10, "full");
    const approved = await prepareDreamingV2(input);
    history.mockResolvedValue({ rows: [], catalog: await makeHypothesisCatalog(1, [], []) });
    await expect(startPreparedDreamingV2(input, approved)).rejects.toThrow();
    expect(createV2).not.toHaveBeenCalled();
  });

  it("measures both slots for two Review batches, the additional READ turn and synthesis", async () => {
    const { input } = v2Fixture("en", 10, "concepts");
    const { snapshot, selection } = await prepareDreamingV2(input);
    snapshot.preparation.resources.sourceBatches = [selection.selected.slice(0, 5), selection.selected.slice(5)];
    const paths = dreamingV2Paths(snapshot).filter(path => path.operation === "review");
    expect(paths.map(({ turn, batch }) => [turn, batch])).toEqual([[0, 0], [1, 0], [1, 1], [2, 1], [2, 2], [3, 2]]);
    for (const path of paths) {
      expect(forecastDreamingV2Messages(snapshot, path, 1).requestBytes)
        .toBeGreaterThan(forecastDreamingV2Messages(snapshot, path, 0).requestBytes);
    }
    const synthesis = forecastDreamingV2Messages(snapshot, paths.at(-1)!, 0);
    const payload = JSON.parse(synthesis.messages[1].content.split("INPUT DATA (JSON):\n")[1]);
    expect(payload).toMatchObject({ synthesis: true, batchResults: [expect.any(Object), expect.any(Object)], readResults: [expect.any(Object)] });
  });

  it("skips a corrupt historical hint while rejecting the same checkpoint for live use", async () => {
    const { input } = v2Fixture("pl", 10, "full");
    const { snapshot } = await prepareDreamingV2(input);
    const prior = {
      id: "archive", snapshot, createdAt: "2026-12-15", phase: "paused",
      attempts: [{ operation: "reconsideration", outcome: {kind: "response_received",
        receipt: {text: "{}"}, validation: {kind: "accepted", acceptedSha256: "0".repeat(64)} } }],
      memoryV2: {viewer_notes: {status: "preserved", deferred: [{kind: "promotion", key: "new-1", cause: "capacity"}]}},
    } as unknown as DreamingV2Run;
    const { acceptedPlan, InvalidDreamingCheckpoint } = await import("./v2Execution");
    await expect(acceptedPlan(prior)).rejects.toBeInstanceOf(InvalidDreamingCheckpoint);
    input.repository.dreamingV2.list = async () => [prior];
    const next = await prepareDreamingV2(input);
    expect(next.snapshot.preparation.resources.controllerInstruction).not.toContain("[FIX8-DATA]");
  });

  it("passes the exact accepted inputs to their stages and keeps hypotheses out of Review", async () => {
    const { input } = v2Fixture("en", 10, "full");
    const { snapshot, selection } = await prepareDreamingV2(input);
    snapshot.hypotheses = await makeHypothesisCatalog(1, [{
      id: "h1", title: "Test", statement: "Observation", scopeOfClaim: "This profile", nextCheck: "A new source",
      reason: "Initial observation", revision: 1, lifecycle: "open", assessment: "new",
    }], []);
    const data = {
      review: { state: "done", turn: 0, batch: 0, slot: 0, reads: [], summaries: [], suppliedSessions: new Set<string>(),
        result: { summary: "review", sourceIds: selection.selected } } as const,
      acceptedReflection: '{"summary":"reflection"}', acceptedPlan: '{"summary":"plan"}', settledGuide: "Field Guide\r\n",
      guideAppliedKeys: ["new-1"],
    };
    const review = { ...data.review, reads: [], summaries: [] };
    const build = (operation: "review" | "reflection" | "reconsideration" | "viewer_notes") =>
      buildDreamingV2Messages(snapshot, operation, 0, { ...data, review });
    expect(JSON.parse(build("review")[1].content.split("INPUT DATA (JSON):\n")[1])).not.toHaveProperty("hypotheses");
    expect(JSON.parse(build("reflection")[2].content.split("JSON DATA:\n")[1])).toHaveProperty("hypotheses", snapshot.hypotheses);
    expect(build("reconsideration").at(-1)?.content).toBe(`Accepted Reflection:\n${data.acceptedReflection}`);
    const notes = build("viewer_notes");
    expect(notes.at(-1)?.content).toBe(`Settled Field Guide:\n${data.settledGuide}`);
    expect(notes.map(m => m.content).join("\n")).not.toMatch(/Approved plan:|Committed Field Guide promotion keys:/);
    // Previously frozen contracts retain the exact historical layout on resume.
    snapshot.preparation.resources.controllerInstruction = "Dreaming V2.";
    expect(build("viewer_notes").at(-3)?.content).toBe(`Approved plan:\n${data.acceptedPlan}`);
    expect(build("viewer_notes").at(-2)?.content).toBe(`Settled Field Guide:\n${data.settledGuide}`);
    expect(build("viewer_notes").at(-1)?.content).toBe('Committed Field Guide promotion keys:\n["new-1"]');
  });

  it("replays the complete rejected receipt and consumes no slot for an oversized receipt or route change", async () => {
    const { input, model, get, saveAttempts } = v2Fixture("en", 10, "full");
    const preview = await prepareDreamingV2(input);
    const previous = 'BEGIN\n' + '"Żółć 🧪\n'.repeat(2_000) + '\nEND';
    const contractSha256 = "a".repeat(64);
    const receipt = { text: previous, rawSha256: await sha256Text(previous), contractSha256 };
    const run: DreamingV2Run = {
      id: "run", scope: preview.scope, snapshot: preview.snapshot, snapshotSha256: preview.snapshotSha256!,
      createdAt: "t", revision: 5, ownerEpoch: 1, owner: "owner", expiresAt: Date.now() + 30_000, phase: "running",
      attempts: [{
        operation: "review", turn: 0, slot: 0, ownerEpoch: 1, contractSha256,
        outcome: { kind: "response_received", receipt, validation: { kind: "rejected", reason: "invalid_json" } },
      }],
    };
    get.mockResolvedValue(run);
    const request = { repository: input.repository, scope: preview.scope, runId: run.id, expectedRevision: 5,
      lease: { owner: "owner", epoch: 1 }, key: { operation: "review", turn: 0, slot: 1 } } as const;
    const prepared = await reservePreparedDreamingV2Attempt({ ...request, diagnostic: "JSON could not be decoded at root." });
    expect(prepared.messages.at(-1)?.content).toBe(`Full previous answer:\n${previous}`);
    expect(saveAttempts).toHaveBeenCalledTimes(1);
    saveAttempts.mockClear();
    receipt.text = "X".repeat(300_000);
    receipt.rawSha256 = await sha256Text(receipt.text);
    await expect(reservePreparedDreamingV2Attempt(request)).rejects.toThrow("complete previous response");
    receipt.text = previous;
    receipt.rawSha256 = await sha256Text(previous);
    model.capabilities.contextTokens = 64_000;
    await expect(reservePreparedDreamingV2Attempt(request)).rejects.toThrow("capabilities changed");
    expect(saveAttempts).not.toHaveBeenCalled();
    expect(providerChatAttempt).not.toHaveBeenCalled();
  });
});
