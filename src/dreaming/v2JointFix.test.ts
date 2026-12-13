import { describe, expect, it } from "vitest";
import type { ModelCapabilities } from "../providers/types";
import { deriveDreamingDocumentContract, validateDreamingV2Document, type DreamingV2DocumentTask } from "./v2Consolidation";
import { buildDreamingV2Messages, dreamingV2Output } from "./v2Messages";
import { assessCustomDreamingCapacity } from "./v2CustomCapacity";
import type { DreamingReviewProgress } from "./review";
import type { DreamingV2Run, DreamingV2Snapshot } from "./v2StorageContract";

const sessionIds = Array.from({ length: 10 }, (_, index) => `session_${index}`);
const sources = sessionIds.map((sessionId, index) => ({ sessionId, eventId: `event_${index}`, sha256: "a".repeat(64), text: "Observation" }));
const promotions = ["new-2", "new-6", "new-7"].map((key, index) => ({
  key, action: "PROMOTE", candidate: { evidence: [{ eventId: `event_${index * 2}` }, { eventId: `event_${index * 2 + 1}` }] },
  promotion: { destination: "field_guide", text: `Exact approved fragment ${key}.`, requiresGuideKeys: [] },
}));
const approvedPlan = JSON.stringify({ decisions: promotions, maintenance: [] });
const memory = { fieldGuide: { content: "Old guide", capacityTokens: 2048 },
  viewerNotes: { content: "Old notes", capacityTokens: 1024 } };
const snapshot = {
  language: "pl", sources, hypotheses: { active: [] },
  preparation: { memory, lexicon: { mode: "full", content: "" }, resources: {
    controllerInstruction: "Dreaming V2", consolidationProtocol: 1, promptContractVersion: 2,
  }, route: { provider: "openrouter", capabilities: {} } },
} as unknown as DreamingV2Snapshot;
const run = { id: "run", snapshot } as DreamingV2Run;
const contract = deriveDreamingDocumentContract(snapshot, "field_guide", approvedPlan);
const task: DreamingV2DocumentTask = {
  promotions: contract.promotions.map(({ key, text, requiresGuideKeys }) => ({ key, hypothesisId: key, text, requiresGuideKeys })),
  maintenance: contract.maintenance, eligibleSourceIds: contract.eligibleSourceIds,
};
const review = { state: "done", turn: 0, batch: 0, slot: 0, reads: [], summaries: [], suppliedSessions: new Set<string>(),
  result: { summary: "Accepted review", sourceIds: sessionIds } } as DreamingReviewProgress;

function capabilities(partial: Partial<ModelCapabilities>): ModelCapabilities {
  return { contextTokens: undefined, maxOutputTokens: undefined, inputModalities: [], outputModalities: [],
    supportsVision: false, supportsStreaming: false, reasoning: { supported: false },
    temperature: { supported: false }, supportedParameters: [], source: "compatibility", capturedAt: "t",
    ...partial } as ModelCapabilities;
}

describe("Dreaming V2 joint FIX A, approved metadata and retries", () => {
  it("derives six eligible sources and only three approved keys from the plan, not all ten sources", () => {
    expect(contract.eligibleSourceIds).toEqual(sessionIds.slice(0, 6));
    expect(contract.promotions.map(item => item.key)).toEqual(["new-2", "new-6", "new-7"]);
  });
  it("includes the exact allowlists and literal promotion texts in the Field Guide prompt", () => {
    const messages = buildDreamingV2Messages(snapshot, "field_guide", 0, { review, acceptedPlan: approvedPlan });
    expect(messages[1].content).toContain('promotedKeys=["new-2","new-6","new-7"]');
    expect(messages[1].content).toContain('sourceIds=["session_0","session_1","session_2","session_3","session_4","session_5"]');
    expect(messages[1].content).toContain("Exact approved fragment new-7.");
  });
  it("rejects all ten sources and promotion texts in place of keys with actionable diagnostics", async () => {
    const raw = JSON.stringify({ decision: "UPDATE", fieldGuide: promotions.map(p => p.promotion.text).join("\n"),
      changeSummary: "Updated", sourceIds: sessionIds, promotedKeys: promotions.map(p => p.promotion.text) });
    const verdict = await validateDreamingV2Document(run, "field_guide", task, raw);
    expect(verdict.validation).toMatchObject({ kind: "rejected", reason: "invalid_schema" });
    if (verdict.validation.kind !== "rejected") throw new Error("Expected invalid schema");
    expect(verdict.validation.diagnostic).toContain('allowed=["session_0"');
    expect(verdict.validation.diagnostic).toContain('allowed=["new-2","new-6","new-7"]');
  });
  it("keeps both source and promotion repair instructions when a bad source ID is very long", async () => {
    const raw = JSON.stringify({ decision: "UPDATE", fieldGuide: promotions.map(p => p.promotion.text).join("\n"),
      changeSummary: "Updated", sourceIds: ["x".repeat(2_200)], promotedKeys: ["full promotion prose, not a key"] });
    const result = await validateDreamingV2Document(run, "field_guide", task, raw);
    expect(result.validation).toMatchObject({ kind: "rejected", reason: "invalid_schema" });
    if (result.validation.kind !== "rejected") throw new Error("Expected invalid schema");
    expect(result.validation.diagnostic.length).toBeLessThanOrEqual(2_048);
    expect(result.validation.diagnostic).toContain("$.sourceIds: use distinct approved session IDs");
    expect(result.validation.diagnostic).toContain('allowed=["new-2","new-6","new-7"]');
    expect(result.validation.diagnostic).toContain("$.promotedKeys: use approved hypothesis keys");
    expect(result.validation.diagnostic).not.toContain("x".repeat(200));
  });
  it("skips a huge diagnostic detail rather than hiding later field errors", async () => {
    const { formatDreamingV2Diagnostic } = await import("./v2Diagnostics");
    const diagnostic = formatDreamingV2Diagnostic("pl", [], ["x".repeat(2_500), "$.promotedKeys: use approved keys"]);
    expect(diagnostic).toContain("$.promotedKeys");
    expect(diagnostic).toContain("Pominięto dalsze szczegóły walidacji");
    expect(diagnostic.length).toBeLessThanOrEqual(2_048);
  });
  it("accepts a faithful repair with the exact passages and authorized metadata", async () => {
    const response = { decision: "UPDATE", fieldGuide: `Old guide\n${promotions.map(p => p.promotion.text).join("\n")}`,
      changeSummary: "Updated", sourceIds: contract.eligibleSourceIds, promotedKeys: promotions.map(p => p.key) };
    const verdict = await validateDreamingV2Document(run, "field_guide", task, JSON.stringify(response));
    expect(verdict.validation.kind).toBe("accepted");
  });
  it("does not ask for compression on schema failures but does so on capacity failures", () => {
    const make = (reason: "capacity" | "invalid_schema") => buildDreamingV2Messages(snapshot, "field_guide", 1,
      { review, acceptedPlan: approvedPlan, previous: { reason, diagnostic: "Rejected", raw: "{}" } })
      .map(msg => msg.content).join("\n");
    expect(make("invalid_schema")).toContain("Nie skracaj poprawnej treści");
    expect(make("invalid_schema")).not.toContain("Liczniki tokenów modelu");
    expect(make("capacity")).toContain("Liczniki tokenów modelu i Harness mogą się różnić");
  });
  it("makes the first reconsideration prompt enumerate assessment and destination values", () => {
    const result = buildDreamingV2Messages(snapshot, "reconsideration", 0, { review, acceptedReflection: "{}" });
    expect(result[1].content).toContain("assessment:new|unchanged|strengthened|weakened|mixed|insufficient_evidence");
    expect(result[1].content).toContain("destination:field_guide|viewer_notes");
  });
  it("adds FIX5 evidence guidance only to snapshots that freeze evidenceMergeVersion 1", () => {
    const fix5 = structuredClone(snapshot);
    fix5.preparation.resources.promptContractVersion = 3;
    fix5.preparation.resources.executionProtocol = 1;
    fix5.preparation.resources.evidenceMergeVersion = 1;
    const current = buildDreamingV2Messages(fix5, "reflection", 0, { review }).map(message => message.content).join("\n");
    const historical = buildDreamingV2Messages({ ...fix5, preparation: { ...fix5.preparation,
      resources: { ...fix5.preparation.resources, evidenceMergeVersion: undefined } } }, "reflection", 0, { review })
      .map(message => message.content).join("\n");
    expect(current).toContain("W jednej hipotezie użyj każdego eventId tylko raz");
    expect(historical).not.toContain("W jednej hipotezie użyj każdego eventId tylko raz");
  });
});

describe("Dreaming V2 joint FIX B, Custom OpenAI / Venice", () => {
  it("allows an unknown context and an unknown output limit without claiming they are verified", () => {
    const result = assessCustomDreamingCapacity(capabilities({}), 25_000, 16_384);
    expect(result).toMatchObject({ allowed: true, confirmed: false, knownContext: undefined, knownOutput: undefined });
  });
  it("blocks only a known impossible actual request, not a missing capability field", () => {
    const known = capabilities({ contextTokens: 32_000, maxOutputTokens: 16_384, inputModalities: ["text"], outputModalities: ["text"] });
    expect(assessCustomDreamingCapacity(known, 24_000, 16_384).allowed).toBe(false);
    expect(assessCustomDreamingCapacity({ ...known, contextTokens: 131_072 }, 24_000, 16_384).allowed).toBe(true);
    expect(assessCustomDreamingCapacity({ ...known, inputModalities: ["image"] }, 1_000, 1_000).allowed).toBe(false);
  });
  it("caps Custom output at a known maximum or a cautious unknown maximum, leaving OpenRouter intact", () => {
    const custom = structuredClone(snapshot);
    custom.preparation.route.provider = "custom_openai";
    custom.preparation.resources.customCapacityPolicyVersion = 1;
    custom.preparation.route.capabilities = capabilities({ maxOutputTokens: 4_096 });
    expect(dreamingV2Output(custom, "review", 0)).toBe(4_096);
    custom.preparation.route.capabilities = capabilities({});
    expect(dreamingV2Output(custom, "review", 0)).toBe(16_384);
    delete custom.preparation.resources.customCapacityPolicyVersion;
    expect(dreamingV2Output(custom, "review", 0)).toBe(32_768); // Frozen old Custom snapshots stay unchanged.
    custom.preparation.route.provider = "openrouter";
    expect(dreamingV2Output(custom, "review", 0)).toBe(32_768);
  });
});
