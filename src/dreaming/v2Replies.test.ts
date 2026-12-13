import { describe, expect, it } from "vitest";
import { validateDreamingV2Reply } from "./v2Replies";
import { assertDreamingV2Ledger, makeHypothesisCatalog, type DreamingV2Run, type HypothesisRevision } from "./v2StorageContract";

const candidate = {
  key: "new-1", title: "Pattern", statement: "Claim", scopeOfClaim: "Current sources", nextCheck: "Independent check",
  reason: "Observed", evidence: [{ eventId: "e", stance: "support", reason: "Observed" }],
};
const decision = { key: candidate.key, action: "KEEP", assessment: "new", candidate, reason: "Cited" };

async function fixture(active: HypothesisRevision[] = []) {
  const hypotheses = await makeHypothesisCatalog(active.length, active, []);
  return {
    id: "run", snapshot: { hypotheses, sources: [{ eventId: "e", sessionId: "s", sha256: "a".repeat(64) }],
      preparation: { resources: { promptContractVersion: 2 }, memory: { fieldGuide: { content: "exact base" }, viewerNotes: { content: "" } } } },
  } as unknown as DreamingV2Run;
}

async function reflection(run: DreamingV2Run, candidates = [candidate]) {
  const result = await validateDreamingV2Reply(run, "reflection", JSON.stringify({ version: 2, summary: "Review", candidates }));
  if (result.kind !== "accepted" || !result.reflection) throw new Error("Reflection fixture was rejected.");
  return result.reflection;
}

describe("Dreaming V2 strict replies", () => {
  it("preserves the historical contract-2 settlement shape and hashes", async () => {
    const run = await fixture();
    run.snapshot.preparation.resources = { ...run.snapshot.preparation.resources, promptContractVersion: 2 };
    const reflected = await reflection(run);
    expect(reflected).toBeDefined();
    const raw = JSON.stringify({ version: 2, summary: "Plan", decision: "ACCEPT", maintenance: [],
      decisions: [{ key: "new-1", action: "KEEP", assessment: "new", candidate, reason: "Cited" }] });
    const result = await validateDreamingV2Reply(run, "reconsideration", raw, reflected);
    expect(result).toMatchObject({ kind: "accepted", acceptedSha256: "2be8d92c175b97c48e5adddf19e15489df71d231bc43b650cd3db1ac5f78fab4",
      settlement: { planSha256: "2be8d92c175b97c48e5adddf19e15489df71d231bc43b650cd3db1ac5f78fab4" } });
    if (result.kind === "accepted") expect(result.settlement?.revisions[0]).not.toHaveProperty("reasonSource");
  });
  it("resolves the reported session-prefix mix-up and verifies the normalization on reload", async () => {
    const run = await fixture();
    const sessionId = "session_289ad2dc-0f60-49e8-9ec2-18dffa91f389";
    const source = run.snapshot.sources[0];
    source.sessionId = sessionId;
    run.snapshot.preparation.resources = { executionProtocol: 1 } as typeof run.snapshot.preparation.resources;
    const evidence = [{ ...candidate.evidence[0], eventId: sessionId.replace("session_", "event_") }];
    const raw = JSON.stringify({ version: 2, summary: "Review", candidates: [{ ...candidate, evidence }] });
    const result = await validateDreamingV2Reply(run, "reflection", raw);
    expect(result).toMatchObject({ kind: "accepted", normalization: { operations: ["source_alias"] },
      reflection: { candidates: [{ evidence: [{ eventId: source.eventId }] }] } });
    if (result.kind !== "accepted") throw new Error("Reflection fixture was rejected.");
    const contractSha256 = "b".repeat(64);
    const outcome = {
      kind: "response_received", receipt: { text: raw, rawSha256: result.normalization.rawSha256, contractSha256 },
      validation: { kind: "accepted", acceptedSha256: result.acceptedSha256, normalization: result.normalization },
    };
    const ledger: DreamingV2Run["attempts"] = JSON.parse(JSON.stringify([
      { operation: "reflection", turn: 0, slot: 0, ownerEpoch: 1, contractSha256, outcome },
    ]));
    await expect(assertDreamingV2Ledger(ledger, 1, run.snapshot)).resolves.toBeUndefined();
    run.snapshot.sources.push({ ...source, eventId: "another-event" });
    await expect(assertDreamingV2Ledger(ledger, 1, run.snapshot)).rejects.toThrow("normalization checkpoint");
    await expect(validateDreamingV2Reply(run, "reflection", raw)).resolves.toMatchObject({ kind: "rejected" });
  });

  it("reports independent field and citation errors together", async () => {
    const run = await fixture();
    const result = await validateDreamingV2Reply(run, "reflection", JSON.stringify({ version: 3, summary: "",
      candidates: [{ ...candidate, evidence: [{ eventId: "foreign", stance: "unrelated", reason: "" }] }] }));
    expect(result.kind).toBe("rejected");
    if (result.kind === "rejected") {
      for (const path of ["$.version", "$.summary", "$.candidates[0].evidence[0].eventId", "$.candidates[0].evidence[0].stance"]) {
        expect(result.diagnostic).toContain(path);
      }
    }
  });

  it("keeps a promoted hypothesis open until the document stage", async () => {
    const run = await fixture();
    const raw = JSON.stringify({ version: 2, summary: "Plan", decision: "ACCEPT", maintenance: [],
      decisions: [{ ...decision, action: "PROMOTE", promotion: { destination: "field_guide", text: "Approved text", requiresGuideKeys: [] } }] });
    const result = await validateDreamingV2Reply(run, "reconsideration", raw, await reflection(run));
    expect(result).toMatchObject({ kind: "accepted", settlement: { revisions: [{ lifecycle: "open" }],
      evidence: [{ eventId: "e", sessionId: "s", sourceSha256: "a".repeat(64) }] } });
  });

  it("rejects foreign dependencies, nonliteral maintenance, and KEEP rewrites", async () => {
    const { key: _key, evidence: _evidence, ...text } = candidate;
    const run = await fixture([{ ...text, id: "known", revision: 1, lifecycle: "open", assessment: "new" }]);
    const old = { ...candidate, key: "known" };
    const accepted = await reflection(run, [candidate, old]);
    const raw = JSON.stringify({ version: 2, summary: "Plan", decision: "ACCEPT",
      decisions: [
        { ...decision, action: "PROMOTE", promotion: { destination: "viewer_notes", text: "Test", requiresGuideKeys: ["known"] } },
        { ...decision, key: "known", candidate: { ...old, title: "Rewritten" } },
      ],
      maintenance: [{ destination: "field_guide", priorText: "Exact base", intent: "Adjust it", sourceIds: ["s"] }],
    });
    const result = await validateDreamingV2Reply(run, "reconsideration", raw, accepted);
    expect(result.kind).toBe("rejected");
    if (result.kind === "rejected") {
      expect(result.diagnostic).toContain("requiresGuideKeys[0]");
      expect(result.diagnostic).toContain("KEEP must preserve");
      expect(result.diagnostic).toContain("literal fragment");
    }
  });
});

describe("D2-3 capacity diagnostics", () => {
  it.each(["pl", "en"] as const)("preserves numeric capacity and source errors with many invalid fields (%s)", async language => {
    const run = await fixture();
    run.snapshot.language = language;
    const raw = JSON.stringify({ version: 2, summary: "x".repeat(26_000),
      candidates: Array.from({ length: 8 }, (_, index) => ({
        key: `new-${index + 1}`, evidence: [{ eventId: "historical-event-not-in-window", stance: "support", reason: "Outside" }],
      })),
    });
    const result = await validateDreamingV2Reply(run, "reflection", raw);
    expect(result.kind).toBe("rejected");
    if (result.kind === "rejected") {
      expect(result.reason).toBe("capacity");
      expect(result.diagnostic).toMatch(language === "pl" ? /^Wynik: \d+ \/ 4096 .*przekroczenie \d+/ : /^Result: \d+ \/ 4096 .*excess \d+/);
      expect(result.diagnostic).toContain("$.candidates[0].title");
      expect(result.diagnostic).toContain("$.candidates[0].evidence[0].eventId");
      expect(result.diagnostic).toMatch(/Pominięto|omitted/);
      expect(result.diagnostic.length).toBeLessThanOrEqual(2048);
    }
  });

  it("reports actual catalog counts and token sizing, while propagating transition failures", async () => {
    const { key: _key, evidence: _evidence, ...text } = candidate;
    const active: HypothesisRevision[] = Array.from({ length: 32 }, (_, index) => ({
      ...text, id: `existing-${index}`, revision: 1, lifecycle: "open", assessment: "new",
    }));
    const run = await fixture(active);
    run.snapshot.language = "en";
    const raw = JSON.stringify({ version: 2, decision: "ACCEPT", summary: "Plan", decisions: [decision], maintenance: [] });
    const reflected = await reflection(run);
    const result = await validateDreamingV2Reply(run, "reconsideration", raw, reflected);
    expect(result).toMatchObject({ kind: "rejected", reason: "capacity" });
    if (result.kind === "rejected") {
      expect(result.diagnostic).toContain("Active hypotheses: 33 / 32 (entries), excess 1");
      expect(result.diagnostic).toMatch(/Catalog: \d+ \/ 8192 \(estimated tokens\)/);
    }
    run.snapshot.hypotheses.terminal = [{ id: "existing-0", revision: 1, title: "Collision", lifecycle: "archived" }];
    // A corrupt transition is not returned as advice to compress the catalog.
    const invalid = { ...active[0], relatedHypothesisId: "missing-parent" };
    run.snapshot.hypotheses.active[0] = invalid;
    const candidateOld = { ...candidate, key: invalid.id, relatedHypothesisId: invalid.relatedHypothesisId };
    const acceptedOld = await reflection(run, [candidateOld]);
    active[0].revision = Number.MAX_SAFE_INTEGER;
    run.snapshot.hypotheses.active[0].revision = Number.MAX_SAFE_INTEGER;
    await expect(validateDreamingV2Reply(run, "reconsideration", JSON.stringify({
      version: 2, decision: "ACCEPT", summary: "Plan", maintenance: [],
      decisions: [{ ...decision, key: invalid.id, candidate: candidateOld }],
    }), acceptedOld)).rejects.toThrow("Invalid Dreaming hypothesis revision");
  });
});

it("reports token overflow of a projected catalog even below the active-count limit", async () => {
  const { key: _key, evidence: _evidence, ...text } = candidate;
  const active = Array.from({ length: 20 }, (_, index): HypothesisRevision => ({
    ...text, statement: "x".repeat(960), id: `known-${index}`, revision: 1, lifecycle: "open", assessment: "new",
  }));
  const run = await fixture(active);
  run.snapshot.language = "en";
  const large = { ...candidate, title: "t".repeat(120), statement: "x".repeat(1000), nextCheck: "x".repeat(600),
    scopeOfClaim: "x".repeat(400), reason: "r".repeat(800) };
  const raw = JSON.stringify({ version: 2, decision: "ACCEPT", summary: "Plan", maintenance: [],
    decisions: [{ ...decision, candidate: large, reason: large.reason }] });
  const result = await validateDreamingV2Reply(run, "reconsideration", raw, await reflection(run, [large]));
  expect(result.kind).toBe("rejected");
  if (result.kind === "rejected") {
    expect(result.reason).toBe("capacity");
    expect(result.diagnostic).toContain("Active hypotheses: 21 / 32 (entries), excess 0");
    expect(result.diagnostic).toMatch(/Catalog: \d+ \/ 8192 \(estimated tokens\), excess [1-9]\d*/);
  }
});
