import { describe, expect, it } from "vitest";
import { validateDreamingV2Document, type DreamingV2DocumentTask } from "./v2Consolidation";
import type { DreamingV2Run } from "./v2StorageContract";

const run = { snapshot: { language: "en", preparation: { memory: {
  fieldGuide: { content: "", capacityTokens: 2048 }, viewerNotes: { content: "", capacityTokens: 1024 },
} } } } as DreamingV2Run;

const task: DreamingV2DocumentTask = {
  promotions: [{ key: "h1", hypothesisId: "h1", text: "Repeat the observation.", requiresGuideKeys: [] }],
  maintenance: [],
  eligibleSourceIds: ["s1"],
};

const valid = { decision: "UPDATE", notes: "Repeat the observation.", changeSummary: "Learning",
  sourceIds: ["s1"], promotedKeys: ["h1"] };

describe("Dreaming V2 document validation", () => {
  it("reports capacity alongside bad citations and allows a repair that fits the hard limit", async () => {
    const raw = JSON.stringify({ ...valid, notes: valid.notes + "x".repeat(4_000), sourceIds: ["unapproved"] });
    const first = await validateDreamingV2Document(run, "viewer_notes", task, raw);
    expect(first.validation).toMatchObject({ kind: "rejected", reason: "capacity" });
    if (first.validation.kind !== "rejected") throw new Error("Expected rejection");
    expect(first.validation.diagnostic).toMatch(/132[0-9] \/ 1024/);
    expect(first.validation.diagnostic).toContain("$.sourceIds");
    const result = await validateDreamingV2Document(run, "viewer_notes", task,
      JSON.stringify({ ...valid, notes: valid.notes + "x".repeat(2_900) }), raw);
    expect(result.validation.kind).toBe("accepted");
  });

  it("preserves recoverable text during a format-only repair", async () => {
    const raw = JSON.stringify({ ...valid, notes: "Repeat the observation.\r\nRecord the outcome.", extra: true });
    const first = await validateDreamingV2Document(run, "viewer_notes", task, raw);
    expect(first.validation.kind).toBe("rejected");
    const replaced = await validateDreamingV2Document(run, "viewer_notes", task, JSON.stringify(valid), raw);
    expect(replaced.validation.kind).toBe("rejected");
    const repaired = await validateDreamingV2Document(run, "viewer_notes", task, JSON.stringify({ ...valid, notes: JSON.parse(raw).notes }), raw);
    expect(repaired).toMatchObject({ validation: { kind: "accepted" }, value: { document: JSON.parse(raw).notes } });
  });

  it.each([
    { ...valid, notes: "Missing approved text." },
    { ...valid, promotedKeys: ["h1", "h1"] },
    { ...valid, notes: "Repeat the observation. [SYSTEM]" },
    { ...valid, notes: "Repeat the observation.", promotedKeys: [] },
  ])("rejects a document that breaks the promotion contract", async value => {
    expect((await validateDreamingV2Document(run, "viewer_notes", task, JSON.stringify(value))).validation.kind).toBe("rejected");
  });
});

describe.each(["pl", "en"] as const)("Dreaming repair in %s", language => {
  it.each([["viewer_notes", "notes", 1024], ["field_guide", "fieldGuide", 2048]] as const)(
    "repairs promotion metadata and resolves competing documents for %s", async (stage, field, limit) => {
      const current = { ...run, snapshot: { ...run.snapshot, language } };
      const { notes, ...fields } = valid;
      const original = { ...fields, [field]: notes };
      const validate = (response: object, prior?: object) => validateDreamingV2Document(current, stage, task,
        JSON.stringify(response), prior && JSON.stringify(prior));
      const missing = { ...original, promotedKeys: [] };
      expect((await validate(missing)).validation.kind).toBe("rejected");
      expect((await validate(original, missing)).validation.kind).toBe("accepted");
      expect((await validate({ ...original, promotedKeys: ["unknown"] }, missing)).validation.kind).toBe("rejected");
      expect((await validate({ ...missing, decision: "NO_CHANGE", [field]: null }, missing)).validation.kind).toBe("accepted");
      const alternate = { ...original, content: notes + "\nRecord the outcome." };
      expect((await validate(alternate)).validation.kind).toBe("rejected");
      for (const document of [notes, alternate.content]) {
        expect((await validate({ ...original, [field]: document }, alternate)).validation.kind).toBe("accepted");
      }
      const oversized = { ...alternate, content: alternate.content + "x".repeat(8000) };
      const diagnostic = (await validate(oversized)).validation;
      expect(diagnostic).toMatchObject({ kind: "rejected", reason: "invalid_schema", diagnostic: expect.stringContaining(`($.content):`) });
      expect(diagnostic).toMatchObject({ diagnostic: expect.stringContaining(` / ${limit}`) });
      expect((await validate(original, oversized)).validation.kind).toBe("accepted");
      expect((await validate({ ...original, [field]: original.changeSummary }, alternate)).validation.kind).toBe("rejected");
    });
});
