import { describe, expect, it } from "vitest";
import { validateDreamingV2Reply } from "./v2Replies";
import { makeHypothesisCatalog, type DreamingV2Run, type HypothesisRevision } from "./v2StorageContract";

const candidate = {
  key: "new-1", title: "Pattern", statement: "Claim", scopeOfClaim: "Current sources", nextCheck: "Independent check",
  evidence: [{ eventId: "e", stance: "support" as const, reason: "Observed" }],
};

async function runV3(active: HypothesisRevision[] = []) {
  return { id: "run-v3", attempts: [], snapshot: {
    language: "en", sources: [{ eventId: "e", sessionId: "s", sha256: "a".repeat(64) }],
    hypotheses: await makeHypothesisCatalog(active.length, active, []),
    preparation: { resources: { promptContractVersion: 3, fragmentMaps: { field_guide: [{ id: "FG-001" }], viewer_notes: [] } },
      memory: { fieldGuide: { content: "Base" }, viewerNotes: { content: "" } } },
  } } as unknown as DreamingV2Run;
}

async function acceptedReflection(run: DreamingV2Run, value = candidate) {
  const result = await validateDreamingV2Reply(run, "reflection", JSON.stringify({ version: 3, summary: "Review", candidates: [value] }));
  if (result.kind !== "accepted" || !result.reflection) throw new Error("fixture rejected");
  return result.reflection;
}

describe("Dreaming V2 compact reconsideration v3", () => {
  it("accepts Reflection without candidate.reason when evidence is described", async () => {
    expect((await validateDreamingV2Reply(await runV3(), "reflection",
      JSON.stringify({ version: 3, summary: "Review", candidates: [candidate] }))).kind).toBe("accepted");
  });

  it("accepts KEEP/PROMOTE without copying candidate or adding a separate reason", async () => {
    const run = await runV3();
    const result = await validateDreamingV2Reply(run, "reconsideration", JSON.stringify({
      version: 3, decision: "ACCEPT", summary: "Plan", maintenance: [], decisions: [{
        key: "new-1", action: "PROMOTE", assessment: "strengthened",
        promotion: { destination: "field_guide", text: "Approved text", requiresGuideKeys: [] },
      }],
    }), await acceptedReflection(run));
    expect(result).toMatchObject({ kind: "accepted", settlement: { revisions: [{ reasonSource: "system_action", lifecycle: "open" }] } });
  });

  it("requires a short reason only for a material REVISE", async () => {
    const prior: HypothesisRevision = { id: "known", revision: 1, title: "Old", statement: "Claim", scopeOfClaim: "Scope",
      nextCheck: "Check", reason: "Prior basis", lifecycle: "open", assessment: "new" };
    const run = await runV3([prior]);
    const reflected = { ...candidate, key: "known", title: "Possible change" };
    const result = await validateDreamingV2Reply(run, "reconsideration", JSON.stringify({
      version: 3, decision: "REVISE", summary: "Plan", maintenance: [],
      decisions: [{ key: "known", action: "REVISE", assessment: "mixed", revise: { title: "Changed" } }],
    }), await acceptedReflection(run, reflected));
    expect(result).toMatchObject({ kind: "rejected", diagnostic: expect.stringContaining("$.decisions[0].reason") });
  });

  it("does not demand a decision reason for a REVISE that makes no material change", async () => {
    const prior: HypothesisRevision = { id: "known", revision: 1, title: "Old", statement: "Claim", scopeOfClaim: "Scope",
      nextCheck: "Check", reason: "Prior basis", lifecycle: "open", assessment: "new" };
    const run = await runV3([prior]);
    const reflected = { ...candidate, key: "known", title: "Old", statement: "Claim", scopeOfClaim: "Scope", nextCheck: "Check" };
    const result = await validateDreamingV2Reply(run, "reconsideration", JSON.stringify({
      version: 3, decision: "REVISE", summary: "No material change", maintenance: [],
      decisions: [{ key: "known", action: "REVISE", assessment: "unchanged", revise: { title: "Old" } }],
    }), await acceptedReflection(run, reflected));
    expect(result.kind).toBe("accepted");
  });

  it("keeps a rejected new candidate in the accepted decision plan without creating a fake hypothesis revision", async () => {
    const run = await runV3();
    const result = await validateDreamingV2Reply(run, "reconsideration", JSON.stringify({
      version: 3, decision: "ACCEPT", summary: "Plan", maintenance: [],
      decisions: [{ key: "new-1", action: "REJECT", assessment: "insufficient_evidence", cause: "insufficient_evidence" }],
    }), await acceptedReflection(run));
    expect(result).toMatchObject({ kind: "accepted", settlement: { revisions: [], evidence: [] }, plan: { decisions: [{ action: "REJECT" }] } });
  });

  it("rejects maintenance that references a foreign frozen fragment", async () => {
    const run = await runV3();
    const result = await validateDreamingV2Reply(run, "reconsideration", JSON.stringify({
      version: 3, decision: "ACCEPT", summary: "Plan",
      decisions: [{ key: "new-1", action: "KEEP", assessment: "unchanged" }],
      maintenance: [{ destination: "field_guide", intent: "Update", fragmentId: "FG-999", sourceIds: ["s"] }],
    }), await acceptedReflection(run));
    expect(result).toMatchObject({ kind: "rejected", diagnostic: expect.stringContaining("unknown fragment ID") });
  });
  it("keeps valid first-attempt decisions fixed when only another path needs repair", async () => {
    const run = await runV3();
    const reflection = await acceptedReflection(run);
    const first = JSON.stringify({ version: 3, decision: "ACCEPT", summary: "Plan",
      decisions: [{ key: "new-1", action: "PROMOTE", assessment: "strengthened",
        promotion: { destination: "field_guide", text: "Approved text", requiresGuideKeys: [] } }],
      maintenance: [{ destination: "field_guide", intent: "Bad fragment", fragmentId: "FG-999", sourceIds: ["s"] }] });
    run.attempts = [{ operation: "reconsideration", turn: 0, slot: 0, ownerEpoch: 1, contractSha256: "b".repeat(64), outcome: {
      kind: "response_received", receipt: { text: first, rawSha256: "c".repeat(64), contractSha256: "b".repeat(64) },
      validation: { kind: "rejected", reason: "invalid_schema", diagnostic: "$.maintenance[0].fragmentId: unknown fragment ID" },
    } }];
    const second = JSON.stringify({ version: 3, decision: "ACCEPT", summary: "Plan",
      decisions: [{ key: "new-1", action: "PROMOTE", assessment: "strengthened",
        promotion: { destination: "field_guide", text: "Changed accepted text", requiresGuideKeys: [] } }], maintenance: [] });
    run.attempts.push({ operation: "reconsideration", turn: 0, slot: 1, ownerEpoch: 1, contractSha256: "d".repeat(64), outcome: {
      kind: "response_received", receipt: { text: second, rawSha256: "e".repeat(64), contractSha256: "d".repeat(64) },
    } });
    const result = await validateDreamingV2Reply(run, "reconsideration", second, reflection);
    expect(result).toMatchObject({ kind: "rejected", diagnostic: expect.stringContaining("accepted decision changed outside") });
  });

  it("treats whitespace-only optional reasons like omitted fields", async () => {
    const run = await runV3();
    const reflected = { ...candidate, reason: "" };
    const result = await validateDreamingV2Reply(run, "reconsideration", JSON.stringify({
      version: 3, decision: "ACCEPT", summary: "Plan", maintenance: [], decisions: [{
        key: "new-1", action: "PROMOTE", assessment: "strengthened", reason: "   ",
        promotion: { destination: "field_guide", text: "Approved text", requiresGuideKeys: [] },
      }],
    }), await acceptedReflection(run, reflected));
    expect(result.kind).toBe("accepted");
  });

  it("rejects a REVISE that changes an existing relatedHypothesisId before storage", async () => {
    const prior: HypothesisRevision = { id: "known", revision: 1, title: "Old", statement: "Claim", scopeOfClaim: "Scope",
      nextCheck: "Check", reason: "Prior basis", lifecycle: "open", assessment: "new", relatedHypothesisId: "parent" };
    const parent: HypothesisRevision = { id: "parent", revision: 1, title: "Parent", statement: "Parent", scopeOfClaim: "Scope",
      nextCheck: "Check", reason: "Prior", lifecycle: "open", assessment: "new" };
    const run = await runV3([prior, parent]);
    const reflected = { ...candidate, key: "known", title: "Old", statement: "Claim", scopeOfClaim: "Scope", nextCheck: "Check", relatedHypothesisId: "parent" };
    const result = await validateDreamingV2Reply(run, "reconsideration", JSON.stringify({
      version: 3, decision: "REVISE", summary: "Plan", maintenance: [], decisions: [{
        key: "known", action: "REVISE", assessment: "mixed", reason: "Material change", revise: { relatedHypothesisId: "other" },
      }],
    }), await acceptedReflection(run, reflected));
    expect(result).toMatchObject({ kind: "rejected", diagnostic: expect.stringContaining("existing hypothesis link is immutable") });
  });

  it("accepts valid hypothesis decisions after the final repair and explicitly defers unresolved maintenance", async () => {
    const run = await runV3();
    const accepted = await acceptedReflection(run);
    const first = JSON.stringify({ version: 3, decision: "ACCEPT", summary: "Plan",
      decisions: [{ key: "new-1", action: "PROMOTE", assessment: "strengthened",
        promotion: { destination: "field_guide", text: "Approved text", requiresGuideKeys: [] } }],
      maintenance: [{ destination: "field_guide", intent: "Bad fragment", fragmentId: "FG-999", sourceIds: ["s"] }] });
    run.attempts = [{ operation: "reconsideration", turn: 0, slot: 0, ownerEpoch: 1, contractSha256: "b".repeat(64), outcome: {
      kind: "response_received", receipt: { text: first, rawSha256: "c".repeat(64), contractSha256: "b".repeat(64) },
      validation: { kind: "rejected", reason: "invalid_schema", diagnostic: "bad maintenance" },
    } }];
    const second = JSON.stringify({ version: 3, decision: "ACCEPT", summary: "Plan",
      decisions: [{ key: "new-1", action: "PROMOTE", assessment: "strengthened",
        promotion: { destination: "field_guide", text: "Approved text", requiresGuideKeys: [] } }], maintenance: [] });
    run.attempts.push({ operation: "reconsideration", turn: 0, slot: 1, ownerEpoch: 1, contractSha256: "d".repeat(64), outcome: {
      kind: "response_received", receipt: { text: second, rawSha256: "e".repeat(64), contractSha256: "d".repeat(64) }, validation: undefined,
    } });
    const result = await validateDreamingV2Reply(run, "reconsideration", second, accepted);
    expect(result).toMatchObject({ kind: "accepted", plan: { deferredMaintenance: [{ destination: "field_guide", cause: "invalidated" }] } });
  });

  it("merges a partial second repair with decisions already validated in the first response", async () => {
    const run = await runV3();
    const secondCandidate = { ...candidate, key: "new-2", title: "Second" };
    const reflectionResult = await validateDreamingV2Reply(run, "reflection", JSON.stringify({
      version: 3, summary: "Review", candidates: [candidate, secondCandidate],
    }));
    if (reflectionResult.kind !== "accepted" || !reflectionResult.reflection) throw new Error("fixture rejected");
    const first = JSON.stringify({ version: 3, decision: "ACCEPT", summary: "Plan", maintenance: [], decisions: [
      { key: "new-1", action: "KEEP", assessment: "unchanged" },
      { key: "new-2", action: "PROMOTE", assessment: "strengthened", promotion: { destination: "bad", text: "Second text", requiresGuideKeys: [] } },
    ] });
    run.attempts = [{ operation: "reconsideration", turn: 0, slot: 0, ownerEpoch: 1, contractSha256: "b".repeat(64), outcome: {
      kind: "response_received", receipt: { text: first, rawSha256: "c".repeat(64), contractSha256: "b".repeat(64) },
      validation: { kind: "rejected", reason: "invalid_schema", diagnostic: "$.decisions[1].promotion.destination: invalid" },
    } }];
    const repair = JSON.stringify({ version: 3, decision: "ACCEPT", summary: "Plan", maintenance: [], decisions: [
      { key: "new-2", action: "PROMOTE", assessment: "strengthened", promotion: { destination: "field_guide", text: "Second text", requiresGuideKeys: [] } },
    ] });
    run.attempts.push({ operation: "reconsideration", turn: 0, slot: 1, ownerEpoch: 1, contractSha256: "d".repeat(64), outcome: {
      kind: "response_received", receipt: { text: repair, rawSha256: "e".repeat(64), contractSha256: "d".repeat(64) }, validation: undefined,
    } });
    const result = await validateDreamingV2Reply(run, "reconsideration", repair, reflectionResult.reflection);
    expect(result).toMatchObject({ kind: "accepted", plan: { decisions: [{ key: "new-1" }, { key: "new-2" }] } });
  });

  it("preserves valid maintenance when the second repair returns only the corrected decision", async () => {
    const run = await runV3();
    const secondCandidate = { ...candidate, key: "new-2", title: "Second" };
    const reflectionResult = await validateDreamingV2Reply(run, "reflection", JSON.stringify({
      version: 3, summary: "Review", candidates: [candidate, secondCandidate],
    }));
    if (reflectionResult.kind !== "accepted" || !reflectionResult.reflection) throw new Error("fixture rejected");
    const first = JSON.stringify({ version: 3, decision: "ACCEPT", summary: "Plan", decisions: [
      { key: "new-1", action: "KEEP", assessment: "unchanged" },
      { key: "new-2", action: "PROMOTE", assessment: "strengthened", promotion: { destination: "bad", text: "Second text", requiresGuideKeys: [] } },
    ], maintenance: [{ destination: "field_guide", intent: "Keep valid maintenance", fragmentId: "FG-001", sourceIds: ["s"] }] });
    run.attempts = [{ operation: "reconsideration", turn: 0, slot: 0, ownerEpoch: 1, contractSha256: "b".repeat(64), outcome: {
      kind: "response_received", receipt: { text: first, rawSha256: "c".repeat(64), contractSha256: "b".repeat(64) },
      validation: { kind: "rejected", reason: "invalid_schema", diagnostic: "$.decisions[1].promotion.destination: invalid" },
    } }];
    const repair = JSON.stringify({ version: 3, decision: "ACCEPT", summary: "Plan", decisions: [
      { key: "new-2", action: "PROMOTE", assessment: "strengthened", promotion: { destination: "field_guide", text: "Second text", requiresGuideKeys: [] } },
    ], maintenance: [] });
    run.attempts.push({ operation: "reconsideration", turn: 0, slot: 1, ownerEpoch: 1, contractSha256: "d".repeat(64), outcome: {
      kind: "response_received", receipt: { text: repair, rawSha256: "e".repeat(64), contractSha256: "d".repeat(64) }, validation: undefined,
    } });
    const result = await validateDreamingV2Reply(run, "reconsideration", repair, reflectionResult.reflection);
    expect(result).toMatchObject({ kind: "accepted", plan: {
      decisions: [{ key: "new-1" }, { key: "new-2" }],
      maintenance: [{ destination: "field_guide", fragmentId: "FG-001", intent: "Keep valid maintenance" }],
    } });
  });

});
