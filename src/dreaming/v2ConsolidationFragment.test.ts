import { describe, expect, it } from "vitest";
import { sha256Text } from "../application/sha256";
import { validateDreamingV2Document, type DreamingV2DocumentTask } from "./v2Consolidation";
import { buildDreamingFragmentMap } from "./v2Fragments";
import type { DreamingV2Run } from "./v2StorageContract";

async function fixture(base = "## Rule\n\nOld paragraph.\n", capacityTokens = 2048) {
  return { snapshot: { language: "en", preparation: {
    resources: { consolidationProtocol: 2, fragmentMaps: {
      field_guide: await buildDreamingFragmentMap(base, "FG"), viewer_notes: [],
    } },
    memory: { fieldGuide: { content: base, sha256: await sha256Text(base), capacityTokens },
      viewerNotes: { content: "", sha256: await sha256Text(""), capacityTokens: 1024 } },
  } } } as unknown as DreamingV2Run;
}

const task: DreamingV2DocumentTask = {
  promotions: [{ key: "new-1", hypothesisId: "h1", text: "Approved promotion.", requiresGuideKeys: [], sourceIds: ["s1"] }],
  maintenance: [], eligibleSourceIds: ["s1"],
};

describe("Dreaming V2 fragment consolidation", () => {
  it("materializes exact promotion text and provenance in Harness", async () => {
    const run = await fixture();
    const result = await validateDreamingV2Document(run, "field_guide", task, JSON.stringify({
      version: 2, summary: "Place after paragraph", operations: [{ op: "insertPromotion", key: "new-1", after: "FG-002" }],
    }));
    expect(result).toMatchObject({ validation: { kind: "accepted" }, value: {
      document: "## Rule\n\nOld paragraph.\nApproved promotion.\n", promotedKeys: ["new-1"], sourceIds: ["s1"], deferred: [],
    } });
  });

  it("rejects foreign fragment IDs instead of choosing a location", async () => {
    const result = await validateDreamingV2Document(await fixture(), "field_guide", task, JSON.stringify({
      version: 2, summary: "Bad location", operations: [{ op: "insertPromotion", key: "new-1", after: "FG-999" }],
    }));
    expect(result).toMatchObject({ validation: { kind: "rejected", reason: "invalid_schema" } });
  });

  it("defers an operation that exceeds capacity instead of truncating memory", async () => {
    const base = "Short.";
    const run = await fixture(base, 8);
    const large = { ...task, promotions: [{ ...task.promotions[0], text: "x".repeat(400) }] };
    const result = await validateDreamingV2Document(run, "field_guide", large, JSON.stringify({
      version: 2, summary: "Try", operations: [{ op: "insertPromotion", key: "new-1", after: "FG-001" }],
    }));
    expect(result).toMatchObject({ validation: { kind: "accepted" }, value: {
      document: base, promotedKeys: [], sourceIds: [], deferred: [{ kind: "promotion", key: "new-1", cause: "capacity" }],
    } });
  });

  it("changes only the approved maintenance fragment", async () => {
    const run = await fixture("## Rule\n\nOld paragraph.\n\nKeep this.\n");
    const maintenanceTask: DreamingV2DocumentTask = { promotions: [], eligibleSourceIds: ["s1"], maintenance: [{
      id: "M-FG-1", intent: "Clarify", fragmentId: "FG-002", sourceIds: ["s1"],
    }] };
    const result = await validateDreamingV2Document(run, "field_guide", maintenanceTask, JSON.stringify({
      version: 2, summary: "Clarify paragraph", operations: [{ op: "replaceMaintenance", id: "M-FG-1", fragmentId: "FG-002", text: "New paragraph." }],
    }));
    expect(result).toMatchObject({ validation: { kind: "accepted" }, value: {
      document: "## Rule\n\nNew paragraph.\n\nKeep this.\n", sourceIds: ["s1"], promotedKeys: [],
    } });
  });

  it("marks an identical promotion as already present without inventing a write", async () => {
    const base = "Approved promotion.";
    const result = await validateDreamingV2Document(await fixture(base), "field_guide", task, JSON.stringify({
      version: 2, summary: "Already there", operations: [{ op: "insertPromotion", key: "new-1", after: "FG-001" }],
    }));
    expect(result).toMatchObject({ validation: { kind: "accepted" }, value: {
      document: base, promotedKeys: [], sourceIds: [], deferred: [], alreadyPresent: [{ cause: "already_present" }],
    } });
  });
  it("keeps valid first-attempt operations fixed while repairing another task", async () => {
    const run = await fixture();
    const two: DreamingV2DocumentTask = { ...task, promotions: [
      task.promotions[0], { key: "new-2", hypothesisId: "h2", text: "Second promotion.", requiresGuideKeys: [], sourceIds: ["s1"] },
    ] };
    const first = JSON.stringify({ version: 2, summary: "First", operations: [
      { op: "insertPromotion", key: "new-1", after: "FG-002" },
      { op: "insertPromotion", key: "new-2", after: "FG-999" },
    ] });
    const repairedButRewritten = JSON.stringify({ version: 2, summary: "Repair", operations: [
      { op: "defer", key: "new-1", cause: "model_deferred" },
      { op: "insertPromotion", key: "new-2", after: "FG-002" },
    ] });
    const result = await validateDreamingV2Document(run, "field_guide", two, repairedButRewritten, first);
    expect(result).toMatchObject({ validation: { kind: "rejected", diagnostic: expect.stringContaining("accepted operation changed outside") } });
  });

  it("blocks maintenance from replacing the only fragment that represents the whole document", async () => {
    const base = "Keep this entire important rule. Never discard it.";
    const run = await fixture(base);
    const fragment = run.snapshot.preparation.resources.fragmentMaps!.field_guide[0];
    const maintenanceTask: DreamingV2DocumentTask = { promotions: [], eligibleSourceIds: ["s1"], maintenance: [{
      id: "M-FG-1", intent: "Clarify", fragmentId: fragment.id, sourceIds: ["s1"],
    }] };
    const result = await validateDreamingV2Document(run, "field_guide", maintenanceTask, JSON.stringify({
      version: 2, summary: "Unsafe replacement", operations: [{ op: "replaceMaintenance", id: "M-FG-1", fragmentId: fragment.id, text: "Test" }],
    }));
    expect(result).toMatchObject({ validation: { kind: "rejected", diagnostic: expect.stringContaining("complete frozen document") } });
  });

  it("does not write the same promotion text twice", async () => {
    const run = await fixture();
    const duplicateTask: DreamingV2DocumentTask = { ...task, promotions: [
      task.promotions[0], { ...task.promotions[0], key: "new-2", hypothesisId: "h2" },
    ] };
    const result = await validateDreamingV2Document(run, "field_guide", duplicateTask, JSON.stringify({
      version: 2, summary: "Deduplicate", operations: [
        { op: "insertPromotion", key: "new-1", after: "FG-002" },
        { op: "insertPromotion", key: "new-2", after: "FG-002" },
      ],
    }));
    expect(result).toMatchObject({ validation: { kind: "accepted" }, value: {
      promotedKeys: ["new-1"], deferred: [], alreadyPresent: [{ kind: "promotion", key: "new-2", cause: "already_present" }],
    } });
    if (result.validation.kind === "accepted" && "value" in result) {
      expect(result.value.document?.match(/Approved promotion\./g)).toHaveLength(1);
    }
  });

  it("rejects already_present unless the approved promotion text is actually present", async () => {
    const result = await validateDreamingV2Document(await fixture(), "field_guide", task, JSON.stringify({
      version: 2, summary: "False claim", operations: [{ op: "defer", key: "new-1", cause: "already_present" }],
    }));
    expect(result).toMatchObject({ validation: { kind: "rejected", diagnostic: expect.stringContaining("is not present") } });
  });

  it("keeps accepted operation order fixed during a repair", async () => {
    const run = await fixture();
    const three: DreamingV2DocumentTask = { ...task, promotions: [
      task.promotions[0],
      { key: "new-2", hypothesisId: "h2", text: "Second promotion.", requiresGuideKeys: [], sourceIds: ["s1"] },
      { key: "new-3", hypothesisId: "h3", text: "Third promotion.", requiresGuideKeys: [], sourceIds: ["s1"] },
    ] };
    const first = JSON.stringify({ version: 2, summary: "First", operations: [
      { op: "insertPromotion", key: "new-1", after: "FG-002" },
      { op: "insertPromotion", key: "new-2", after: "FG-002" },
      { op: "insertPromotion", key: "new-3", after: "FG-999" },
    ] });
    const reordered = JSON.stringify({ version: 2, summary: "Repair", operations: [
      { op: "insertPromotion", key: "new-2", after: "FG-002" },
      { op: "insertPromotion", key: "new-1", after: "FG-002" },
      { op: "defer", key: "new-3", cause: "model_deferred" },
    ] });
    const result = await validateDreamingV2Document(run, "field_guide", three, reordered, first);
    expect(result).toMatchObject({ validation: { kind: "rejected", diagnostic: expect.stringContaining("operation order changed") } });
  });

  it("blocks replacement of the only substantive paragraph when a heading is the only remaining fragment", async () => {
    const base = "## Rule\n\nOnly important rule.\n";
    const run = await fixture(base);
    const paragraph = run.snapshot.preparation.resources.fragmentMaps!.field_guide.find(fragment => fragment.kind !== "heading")!;
    const maintenanceTask: DreamingV2DocumentTask = { promotions: [], eligibleSourceIds: ["s1"], maintenance: [{
      id: "M-FG-1", intent: "Clarify", fragmentId: paragraph.id, sourceIds: ["s1"],
    }] };
    const result = await validateDreamingV2Document(run, "field_guide", maintenanceTask, JSON.stringify({
      version: 2, summary: "Unsafe replacement", operations: [{ op: "replaceMaintenance", id: "M-FG-1", fragmentId: paragraph.id, text: "Test" }],
    }));
    expect(result).toMatchObject({ validation: { kind: "rejected", diagnostic: expect.stringContaining("only substantive content") } });
  });

  it("does not treat approved promotion text inside a negated sentence as already present", async () => {
    const base = "Do not use Approved promotion. in this situation.";
    const result = await validateDreamingV2Document(await fixture(base), "field_guide", task, JSON.stringify({
      version: 2, summary: "False semantic match", operations: [{ op: "defer", key: "new-1", cause: "already_present" }],
    }));
    expect(result).toMatchObject({ validation: { kind: "rejected", diagnostic: expect.stringContaining("own stored text") } });
  });

  it("rechecks already_present after all operations and defers it if later maintenance removes the text", async () => {
    const base = "## Rule\n\nApproved promotion.\n\nAnother substantive rule.\n";
    const run = await fixture(base);
    const paragraph = run.snapshot.preparation.resources.fragmentMaps!.field_guide.find(fragment => fragment.kind !== "heading")!;
    const combined: DreamingV2DocumentTask = { ...task, maintenance: [{ id: "M-FG-1", intent: "Replace", fragmentId: paragraph.id, sourceIds: ["s1"] }] };
    const result = await validateDreamingV2Document(run, "field_guide", combined, JSON.stringify({
      version: 2, summary: "Final presence check", operations: [
        { op: "defer", key: "new-1", cause: "already_present" },
        { op: "replaceMaintenance", id: "M-FG-1", fragmentId: paragraph.id, text: "Different rule." },
      ],
    }));
    expect(result).toMatchObject({ validation: { kind: "accepted" }, value: {
      alreadyPresent: [], deferred: [{ kind: "promotion", key: "new-1", cause: "invalidated" }],
    } });
  });

  it("merges a partial repair with the accepted Field Guide operation", async () => {
    const run = await fixture();
    const two: DreamingV2DocumentTask = { ...task, promotions: [
      task.promotions[0], { key: "new-2", hypothesisId: "h2", text: "Second promotion.", requiresGuideKeys: [], sourceIds: ["s1"] },
    ] };
    const first = JSON.stringify({ version: 2, summary: "First", operations: [
      { op: "insertPromotion", key: "new-1", after: "FG-002" },
      { op: "insertPromotion", key: "new-2", after: "FG-999" },
    ] });
    const repair = JSON.stringify({ version: 2, summary: "Repair only broken operation", operations: [
      { op: "insertPromotion", key: "new-2", after: "FG-002" },
    ] });
    const result = await validateDreamingV2Document(run, "field_guide", two, repair, first);
    expect(result).toMatchObject({ validation: { kind: "accepted" }, value: {
      promotedKeys: ["new-1", "new-2"], deferred: [],
    } });
    if (result.validation.kind === "accepted" && "value" in result) {
      expect(result.value.document).toContain("Approved promotion.");
      expect(result.value.document).toContain("Second promotion.");
    }
  });

  it("merges a partial repair with the accepted Viewer Notes operation", async () => {
    const base = "## Notes\n\nOld note.\n";
    const run = await fixture();
    run.snapshot.preparation.memory.viewerNotes = { versionId: null, content: base, sha256: await sha256Text(base), capacityTokens: 1024 };
    run.snapshot.preparation.resources.fragmentMaps!.viewer_notes = await buildDreamingFragmentMap(base, "VN");
    const noteTask: DreamingV2DocumentTask = { promotions: [
      { key: "new-1", hypothesisId: "h1", text: "First note promotion.", requiresGuideKeys: [], sourceIds: ["s1"] },
      { key: "new-2", hypothesisId: "h2", text: "Second note promotion.", requiresGuideKeys: [], sourceIds: ["s1"] },
    ], maintenance: [], eligibleSourceIds: ["s1"] };
    const first = JSON.stringify({ version: 2, summary: "First", operations: [
      { op: "insertPromotion", key: "new-1", after: "VN-002" },
      { op: "insertPromotion", key: "new-2", after: "VN-999" },
    ] });
    const repair = JSON.stringify({ version: 2, summary: "Repair only broken operation", operations: [
      { op: "insertPromotion", key: "new-2", after: "VN-002" },
    ] });
    const result = await validateDreamingV2Document(run, "viewer_notes", noteTask, repair, first);
    expect(result).toMatchObject({ validation: { kind: "accepted" }, value: {
      promotedKeys: ["new-1", "new-2"], deferred: [],
    } });
    if (result.validation.kind === "accepted" && "value" in result) {
      expect(result.value.document).toContain("First note promotion.");
      expect(result.value.document).toContain("Second note promotion.");
    }
  });

});

describe("FIX4 repair input integrity", () => {
  it.each([
    [{ op: "insertPromotion", key: "new-1", after: "FG-002" }],
    [{ op: "bogus" }],
    [null],
    [{ op: "defer", key: "new-1", cause: "capacity" }],
  ])("rejects extra duplicate or malformed operation %j before merging", async extra => {
    const encode = (...operations: unknown[]) => JSON.stringify({ version: 2, summary: "Repair", operations });
    const insert = { op: "insertPromotion", key: "new-1", after: "FG-002" };
    const result = await validateDreamingV2Document(await fixture(), "field_guide", task,
      encode(insert, extra), encode({ ...insert, after: "FG-999" }));
    expect(result.validation.kind).toBe("rejected");
  });
});
