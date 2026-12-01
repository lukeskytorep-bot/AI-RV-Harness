import { describe, expect, it, vi } from "vitest";
import type { AiIdentity } from "../aiCenter/types";
import type { FieldGuideBundle } from "../aiCenter/fieldGuideTypes";
import { sha256Text } from "../application/sha256";
import { normalizeModelDiscovery } from "../providers/capabilities";
import { discoverOpenRouterModelEndpoints, providerChatAttempt } from "../providers/native";
import type { ProviderConfig } from "../providers/types";
import { serializePostRevealTurn } from "../sessions/postRevealTranscript";
import type { RvSession, SessionEventRecord, SessionSnapshot } from "../sessions/types";
import type { AppRepository } from "../storage/repository";
import type { Profile } from "../types";
import { prepareDreaming, startPreparedDreaming } from "./prepare";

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
  const guides: Partial<Record<"pl" | "en", FieldGuideBundle>> = {};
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
    getExistingFieldGuideBundle: async (_id: string, language: "pl" | "en") => guides[language] ?? null,
    getExistingViewerNoteBundle: async () => null,
    listFieldGuideLegacyBaselines: async () => [],
    dreaming: { commonGuideLanguage: async () => null, list: async () => [], create },
  };
  const input = {
    repository: store as unknown as AppRepository, profile, viewerId: identity.id,
    language: "en", requestedSessions: 10, lexiconMode: "concepts", timeoutMs: 120_000,
  } as const;
  const setGuide = async (language: "pl" | "en", content: string) => {
    const id = language + "-guide";
    guides[language] = {
      settings: { activeVersionId: id, capacityTokens: 2048 }, activeVersion: {
        id, language, content, contentSha256: await sha256Text(content),
      },
    } as FieldGuideBundle;
  };
  return { input, model, addSession, events, sessions, store, create, setGuide, guides };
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
    expect(create).toHaveBeenCalledExactlyOnceWith(preview.scope, expect.any(String), preview.snapshot, { en: null, pl: null });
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

  it("requires a choice for two distinct guides and retains separate session and guide languages", async () => {
    const { input, addSession, setGuide, create } = fixtures();
    addSession("first", "2026-11-25");
    await setGuide("pl", "Rozwinięty przewodnik");
    await setGuide("en", "Different developed guide");
    const ambiguous = await prepareDreaming(input);
    expect(ambiguous.blockers).toEqual(["guide_choice"]);
    expect(create).not.toHaveBeenCalled();
    const chosen = { ...input, chosenGuide: "pl" } as const;
    const preview = await prepareDreaming(chosen);
    expect(preview.blockers).toEqual([]);
    expect(preview.snapshot).toMatchObject({ fieldGuideLanguage: "pl", language: "en", fieldGuideVersionId: "pl-guide" });
    expect(preview.preparation.memory.fieldGuide.content).toBe("Rozwinięty przewodnik");
  });

  it("rejects a changed nonselected guide hash at Start even when its ID stays the same", async () => {
    const { input, addSession, setGuide, create } = fixtures();
    addSession("first", "2026-11-25");
    await setGuide("pl", "Rozwinięty przewodnik");
    await setGuide("en", "Different developed guide");
    const chosen = { ...input, chosenGuide: "pl" } as const;
    const preview = await prepareDreaming(chosen);
    await setGuide("en", "Changed English guide");
    await expect(startPreparedDreaming(chosen, preview)).rejects.toThrow("Run inputs changed");
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects text corruption of the nonselected guide with the old hash", async () => {
    const { input, addSession, setGuide, create, guides } = fixtures();
    addSession("first", "2026-11-25");
    await setGuide("pl", "Rozwinięty przewodnik");
    await setGuide("en", "Different developed guide");
    const chosen = { ...input, chosenGuide: "pl" } as const;
    const preview = await prepareDreaming(chosen);
    guides.en!.activeVersion!.content = "Corrupt English guide";
    await expect(startPreparedDreaming(chosen, preview)).rejects.toThrow("Field Guide content hash mismatch");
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
