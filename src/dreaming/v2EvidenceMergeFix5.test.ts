import { describe, expect, it } from "vitest";
import { validateDreamingV2Reply } from "./v2Replies";
import { assertDreamingV2Ledger, makeHypothesisCatalog, type DreamingV2Run } from "./v2StorageContract";
import { classifyDreamingSourceHistory } from "./sourceHistory";
import type { DreamingReviewRun } from "./review";

const uuid = "289ad2dc-0f60-49e8-9ec2-18dffa91f389";
const source = { eventId: "event-real", sessionId: `session_${uuid}`, sha256: "a".repeat(64) };

async function run(events = [source], merge = true) {
  return { id: "fix5", attempts: [], snapshot: {
    language: "en", sources: events, hypotheses: await makeHypothesisCatalog(0, [], []),
    preparation: { resources: { promptContractVersion: 3, ...(merge ? { evidenceMergeVersion: 1 as const } : {}) },
      memory: { fieldGuide: { content: "" }, viewerNotes: { content: "" } } },
  } } as unknown as DreamingV2Run;
}

function candidate(key: string, evidence: Array<{ eventId: string; stance: "support" | "contradict" | "ambiguous"; reason: string }>) {
  return { key, title: "Pattern", statement: "Claim", scopeOfClaim: "Current sources", nextCheck: "Independent check", evidence };
}

function reflection(candidates: ReturnType<typeof candidate>[]) {
  return JSON.stringify({ version: 3, summary: "Review", candidates });
}

describe("FIX5 Dreaming V2 evidence grouping", () => {
  it.each([[10, 0], [8, 2], [1, 9], [0, 10]] as const)("keeps source history valid for %i new + %i repeated sessions", async (fresh, repeated) => {
    const priorSources = Array.from({ length: 10 }, (_, index) => ({
      sessionId: `s-${index}`, eventId: `e-${index}`, text: `text-${index}`, sha256: `${index}`.repeat(64).slice(0, 64),
    }));
    const ids = priorSources.map(item => item.sessionId);
    const receipt = JSON.stringify({ version: 1, action: "DONE", summary: "Review", sourceIds: ids });
    const prior = { id: "prior", createdAt: "2026-01-01", snapshot: { version: 2, language: "en", sources: priorSources,
      preparation: { lexicon: { mode: "full" }, resources: { reviewProtocol: 1, lexiconIndexVersion: 1, fullSessionRead: false,
        maxReviewTurns: 4, maxDispatches: 16, maxReviewResultTokens: 2048, slotsPerOperation: 2, timeoutMs: 1,
        sourceBatches: [ids] } } }, attempts: [{ operation: "review", turn: 0, slot: 0, outcome: {
          kind: "response_received", receipt: { text: receipt }, validation: { kind: "accepted" },
        } }] } as unknown as DreamingReviewRun;
    const current = [
      ...priorSources.slice(0, repeated),
      ...Array.from({ length: fresh }, (_, index) => ({ sessionId: `new-s-${index}`, eventId: `new-e-${index}`,
        text: `new-${index}`, sha256: "f".repeat(64) })),
    ];
    const statuses = Object.values(await classifyDreamingSourceHistory(current, [prior]));
    expect(statuses.filter(status => status === "new")).toHaveLength(fresh);
    expect(statuses.filter(status => status === "repeated")).toHaveLength(repeated);
  });

  it("accepts both incident variants separately and produces the same 249-character evidence", async () => {
    const firstReason = "A".repeat(120);
    const secondReason = "B".repeat(128);
    const actual = { eventId: source.eventId, stance: "support" as const, reason: firstReason };
    const eight = (eventId: string) => reflection(Array.from({ length: 8 }, (_, index) =>
      candidate(`new-${index + 1}`, index === 4 ? [actual, { ...actual, eventId, reason: secondReason }] : [actual])));
    const repeated = eight(source.eventId);
    const aliased = eight(`event_${uuid}`);
    const first = await validateDreamingV2Reply(await run(), "reflection", repeated);
    const second = await validateDreamingV2Reply(await run(), "reflection", aliased);
    expect(first).toMatchObject({ kind: "accepted", normalization: { operations: ["evidence_merge"] } });
    expect(second).toMatchObject({ kind: "accepted", normalization: { operations: ["source_alias", "evidence_merge"] } });
    if (first.kind !== "accepted" || second.kind !== "accepted") throw new Error("incident fixture rejected");
    expect(first.reflection?.candidates).toHaveLength(8);
    expect(second.reflection?.candidates).toHaveLength(8);
    const evidence1 = first.reflection?.candidates[4].evidence;
    const evidence2 = second.reflection?.candidates[4].evidence;
    expect(evidence1).toEqual(evidence2);
    expect(evidence1).toHaveLength(1);
    expect(evidence1?.[0]).toMatchObject({ eventId: source.eventId, stance: "support" });
    expect(Array.from(evidence1?.[0].reason ?? "")).toHaveLength(249);
  });

  it.each(["support", "contradict", "ambiguous"] as const)("deduplicates identical %s citations and preserves distinct reasons", async stance => {
    const value = reflection([candidate("new-1", [
      { eventId: source.eventId, stance, reason: " First " },
      { eventId: source.eventId, stance, reason: "First" },
      { eventId: source.eventId, stance, reason: "Second" },
    ])]);
    const result = await validateDreamingV2Reply(await run(), "reflection", value);
    expect(result).toMatchObject({ kind: "accepted", reflection: { candidates: [{ evidence: [
      { eventId: source.eventId, stance, reason: "First Second" },
    ] }] } });
  });

  it("preserves first-event order across interleaved groups and never groups by sessionId", async () => {
    const second = { eventId: "event-second", sessionId: source.sessionId, sha256: "b".repeat(64) };
    const result = await validateDreamingV2Reply(await run([source, second]), "reflection", reflection([candidate("new-1", [
      { eventId: source.eventId, stance: "support", reason: "A" },
      { eventId: second.eventId, stance: "support", reason: "B" },
      { eventId: source.eventId, stance: "support", reason: "C" },
    ])]));
    expect(result).toMatchObject({ kind: "accepted", reflection: { candidates: [{ evidence: [
      { eventId: source.eventId, reason: "A C" }, { eventId: second.eventId, reason: "B" },
    ] }] } });
  });

  it("allows the same event in different hypotheses", async () => {
    const cite = { eventId: source.eventId, stance: "support" as const, reason: "Observed" };
    const result = await validateDreamingV2Reply(await run(), "reflection", reflection([
      candidate("new-1", [cite]), candidate("new-2", [cite]),
    ]));
    expect(result.kind).toBe("accepted");
  });

  it("accepts 400 Unicode characters after merging and requests repair at 401 without truncation", async () => {
    const exact = await validateDreamingV2Reply(await run(), "reflection", reflection([candidate("new-1", [
      { eventId: source.eventId, stance: "support", reason: "😀".repeat(199) },
      { eventId: source.eventId, stance: "support", reason: "x".repeat(200) },
    ])]));
    expect(exact.kind).toBe("accepted");
    const over = await validateDreamingV2Reply(await run(), "reflection", reflection([candidate("new-1", [
      { eventId: source.eventId, stance: "support", reason: "😀".repeat(200) },
      { eventId: source.eventId, stance: "support", reason: "x".repeat(200) },
    ])]));
    expect(over).toMatchObject({ kind: "rejected", diagnostic: expect.stringContaining("401 Unicode characters") });
  });

  it("preserves conflicts and malformed later citations for explicit diagnostics", async () => {
    const conflict = await validateDreamingV2Reply(await run(), "reflection", reflection([candidate("new-1", [
      { eventId: source.eventId, stance: "support", reason: "A" },
      { eventId: source.eventId, stance: "contradict", reason: "B" },
    ])]));
    expect(conflict).toMatchObject({ kind: "rejected", diagnostic: expect.stringContaining("conflicting stances support|contradict") });
    const malformed = JSON.parse(reflection([candidate("new-1", [
      { eventId: source.eventId, stance: "support", reason: "A" },
      { eventId: source.eventId, stance: "support", reason: "B" },
    ])]));
    malformed.candidates[0].evidence[1].reason = "";
    malformed.candidates[0].evidence[1].extra = true;
    const invalid = await validateDreamingV2Reply(await run(), "reflection", JSON.stringify(malformed));
    expect(invalid).toMatchObject({ kind: "rejected", diagnostic: expect.stringContaining("$.candidates[0].evidence[1]") });
  });

  it("rejects unknown and ambiguous aliases instead of guessing", async () => {
    const duplicatedSession = [{ ...source, eventId: "event-a" }, { ...source, eventId: "event-b", sha256: "b".repeat(64) }];
    const result = await validateDreamingV2Reply(await run(duplicatedSession), "reflection", reflection([candidate("new-1", [
      { eventId: `event_${uuid}`, stance: "support", reason: "A" },
      { eventId: `event_${uuid}`, stance: "support", reason: "B" },
    ])]));
    expect(result).toMatchObject({ kind: "rejected", diagnostic: expect.stringContaining("source was not supplied") });
  });

  it("applies the same rule only to explicit revise.evidence", async () => {
    const rv = await run();
    const reflected = await validateDreamingV2Reply(rv, "reflection", reflection([candidate("new-1", [
      { eventId: source.eventId, stance: "support", reason: "Inherited" },
    ])]));
    if (reflected.kind !== "accepted" || !reflected.reflection) throw new Error("reflection rejected");
    const raw = JSON.stringify({ version: 3, decision: "REVISE", summary: "Plan", maintenance: [], decisions: [{
      key: "new-1", action: "REVISE", assessment: "mixed", reason: "New evidence", revise: { evidence: [
        { eventId: source.eventId, stance: "ambiguous", reason: "One" },
        { eventId: source.eventId, stance: "ambiguous", reason: "Two" },
      ] },
    }] });
    const result = await validateDreamingV2Reply(rv, "reconsideration", raw, reflected.reflection);
    expect(result).toMatchObject({ kind: "accepted", plan: { decisions: [{ candidate: { evidence: [
      { eventId: source.eventId, stance: "ambiguous", reason: "One Two" },
    ] } }] } });
  });

  it("keeps historical snapshots on the strict duplicate path", async () => {
    const cite = { eventId: source.eventId, stance: "support" as const, reason: "Observed" };
    const result = await validateDreamingV2Reply(await run([source], false), "reflection",
      reflection([candidate("new-1", [cite, cite])]));
    expect(result).toMatchObject({ kind: "rejected", diagnostic: expect.stringContaining("expected list of 1–1 entries") });
  });

  it("replays aliasing and evidence merging from the raw receipt during ledger validation", async () => {
    const rv = await run();
    rv.snapshot.preparation.resources.executionProtocol = 1;
    const raw = reflection([candidate("new-1", [
      { eventId: source.eventId, stance: "support", reason: "One" },
      { eventId: `event_${uuid}`, stance: "support", reason: "Two" },
    ])]);
    const result = await validateDreamingV2Reply(rv, "reflection", raw);
    if (result.kind !== "accepted") throw new Error("fixture rejected");
    const contractSha256 = "c".repeat(64);
    rv.attempts = [{ operation: "reflection", turn: 0, slot: 0, ownerEpoch: 1, contractSha256, outcome: {
      kind: "response_received", receipt: { text: raw, rawSha256: result.normalization.rawSha256, contractSha256 },
      validation: { kind: "accepted", acceptedSha256: result.acceptedSha256, normalization: result.normalization },
    } }];
    await expect(assertDreamingV2Ledger(rv.attempts, 1, rv.snapshot)).resolves.toBeUndefined();
    const saved = rv.attempts[0].outcome;
    if (saved?.kind !== "response_received" || saved.validation?.kind !== "accepted" || !saved.validation.normalization) {
      throw new Error("missing accepted checkpoint");
    }
    saved.validation.normalization.operations.reverse();
    await expect(assertDreamingV2Ledger(rv.attempts, 1, rv.snapshot)).rejects.toThrow("normalization checkpoint");
  });
});
