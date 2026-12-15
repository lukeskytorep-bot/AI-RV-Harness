import { describe, expect, it } from "vitest";
import { estimateFieldGuideTokens, estimateViewerNoteTokens, memoryCompressionTarget } from "../aiCenter/memoryValidation";
import { sha256Text } from "../application/sha256";
import { estimateProviderInputTokens } from "../providers/inputTokenEstimate";
import { buildDreamingV2AliasMap, resolveDreamingAlias, verifyDreamingV2AliasMap } from "./v2Aliases";
import { readDreamingDocumentTask, validateDreamingV2Document } from "./v2Consolidation";
import { buildDreamingHypothesisView, projectDreamingEvidence } from "./v2EvidenceHistory";
import { buildDreamingFragmentMap } from "./v2Fragments";
import { buildDreamingV2Messages } from "./v2Messages";
import { validateDreamingV2Reply } from "./v2Replies";
import { assertDreamingReviewPlan, nextDreamingReviewTurn, parseDreamingReviewReply } from "./review";
import {
  assertDreamingV2Snapshot, canonicalDreamingJson, DREAMING_V2_CONSOLIDATION_PROTOCOL,
  DREAMING_V2_DECISION_PLAN_VERSION, DREAMING_V2_EXECUTION_PROTOCOL, DREAMING_V2_EXPORT_FORMAT_VERSION,
  DREAMING_V2_FRAGMENT_MAP_VERSION, DREAMING_V2_LIMITS, DREAMING_V2_PROMPT_CONTRACT_VERSION,
  DREAMING_V2_RECONSIDERATION_PROTOCOL, DREAMING_V2_REFLECTION_PROTOCOL, DREAMING_V2_VALIDATOR_VERSION,
  makeHypothesisCatalog, type DreamingV2Run, type HypothesisRevision,
} from "./v2StorageContract";

async function makeFix7DocRun(input: {
  language?: "pl" | "en";
  stage?: "field_guide" | "viewer_notes";
  content: string;
  capacityTokens: 512 | 1024 | 2048 | 4096 | 8192;
  otherContent?: string;
  otherCapacity?: 512 | 1024 | 2048 | 4096 | 8192;
}) {
  const stage = input.stage ?? "viewer_notes";
  const fgContent = stage === "field_guide" ? input.content : (input.otherContent ?? "• FG punkt 1: stały opis.");
  const vnContent = stage === "viewer_notes" ? input.content : (input.otherContent ?? "• VN punkt 1: stała notatka.");
  const fgCap = stage === "field_guide" ? input.capacityTokens : (input.otherCapacity ?? 512);
  const vnCap = stage === "viewer_notes" ? input.capacityTokens : (input.otherCapacity ?? 512);
  const [fgFrags, vnFrags, fgHash, vnHash, srcHash] = await Promise.all([
    buildDreamingFragmentMap(fgContent, "FG", 2),
    buildDreamingFragmentMap(vnContent, "VN", 2),
    sha256Text(fgContent),
    sha256Text(vnContent),
    sha256Text("Post-reveal observation."),
  ]);
  const sources = [{ sessionId: "session_s1", eventId: "event_e1", text: "Post-reveal observation.", sha256: srcHash }];
  const aliasMap = await buildDreamingV2AliasMap(sources, [], []);
  const run = {
    id: "run-fix7",
    snapshot: {
      version: 2,
      language: input.language ?? "pl",
      modelRoute: "route-1",
      sources,
      hypotheses: await makeHypothesisCatalog(0, [], []),
      preparation: {
        version: 2,
        reflectionProtocol: DREAMING_V2_REFLECTION_PROTOCOL,
        reconsiderationProtocol: DREAMING_V2_RECONSIDERATION_PROTOCOL,
        lexicon: { mode: "full", id: "lex", version: "1", sha256: srcHash, content: "lex" },
        memory: {
          fieldGuide: { versionId: "fg-1", content: fgContent, sha256: fgHash, capacityTokens: fgCap },
          viewerNotes: { versionId: "vn-1", content: vnContent, sha256: vnHash, capacityTokens: vnCap },
        },
        resources: {
          reviewProtocol: 1, preparationProtocol: 1, executionProtocol: DREAMING_V2_EXECUTION_PROTOCOL,
          consolidationProtocol: DREAMING_V2_CONSOLIDATION_PROTOCOL,
          promptContractVersion: DREAMING_V2_PROMPT_CONTRACT_VERSION,
          validatorVersion: DREAMING_V2_VALIDATOR_VERSION,
          decisionPlanVersion: DREAMING_V2_DECISION_PLAN_VERSION,
          fragmentMapVersion: DREAMING_V2_FRAGMENT_MAP_VERSION,
          fragmentMaps: {
            field_guide: fgFrags.map(({ text: _t, ...f }) => f),
            viewer_notes: vnFrags.map(({ text: _t, ...f }) => f),
          },
          normalizerVersion: 1, evidenceMergeVersion: 1, exportFormatVersion: DREAMING_V2_EXPORT_FORMAT_VERSION,
          aliasMapVersion: 1, aliasMap,
          lexiconIndexVersion: 1, fullSessionRead: false, maxReviewTurns: 4, timeoutMs: 60_000,
          controllerInstruction: "Dreaming V2.",
          maxReviewResultTokens: 4096, maxDispatches: 16, slotsPerOperation: 2,
          sourceBatches: [["session_s1"]], budgets: [],
        },
      },
    },
    attempts: [],
  } as unknown as DreamingV2Run;
  return { run, fgFrags, vnFrags };
}

function makeBulletList(prefix: string, count: number, targetCharsPerItem: number) {
  return Array.from({ length: count }, (_, idx) => {
    const head = `• ${prefix} ${idx + 1}: `;
    const pad = "obserwacja percepcyjna w warunkach testowych ".repeat(10);
    return head + pad.slice(0, Math.max(10, targetCharsPerItem - head.length)).trimEnd() + ".";
  }).join("\n");
}

describe("FIX7-A: stable fragment splitting (v2)", () => {
  it("splits 12-bullet FG and 9-bullet VN Unicode bullet lists into individual fragments (vs 1 block in v1)", async () => {
    const fg = makeBulletList("FG punkt", 12, 124);
    const vn = makeBulletList("VN punkt", 9, 166);
    expect(estimateFieldGuideTokens(fg)).toBeGreaterThanOrEqual(480);
    expect(estimateFieldGuideTokens(fg)).toBeLessThanOrEqual(505);
    expect(estimateViewerNoteTokens(vn)).toBeGreaterThanOrEqual(480);
    expect(estimateViewerNoteTokens(vn)).toBeLessThanOrEqual(505);

    // Legacy v1 collapsed the entire • list into 1 paragraph.
    expect((await buildDreamingFragmentMap(fg, "FG", 1)).length).toBe(1);
    expect((await buildDreamingFragmentMap(vn, "VN", 1)).length).toBe(1);

    // FIX7 v2 splits cleanly into 12 and 9 list_item fragments.
    const fgV2 = await buildDreamingFragmentMap(fg, "FG", 2);
    const vnV2 = await buildDreamingFragmentMap(vn, "VN", 2);
    expect(fgV2.length).toBe(12);
    expect(vnV2.length).toBe(9);
    expect(fgV2.every(f => f.kind === "list_item" && fg.slice(f.start, f.end) === f.text)).toBe(true);
    expect(vnV2.every(f => f.kind === "list_item" && vn.slice(f.start, f.end) === f.text)).toBe(true);
  });

  it("handles Unicode bullets, ordered markers, continuations, tilde fences, CRLF, Polish diacritics and emoji", async () => {
    const doc = [
      "# Nagłówek żółć",
      "• pierwszy punkt",
      "  kontynuacja pierwszego",
      "● drugi punkt 🌟",
      "▪ trzeci punkt",
      "◦ czwarty punkt",
      "1. piąty punkt",
      "2) szósty punkt",
      "~~~txt",
      "• nie lista w kodzie",
      "~~~",
    ].join("\r\n");
    const frags = await buildDreamingFragmentMap(doc, "FG", 2);
    expect(frags.map(f => f.kind)).toEqual([
      "heading", "list_item", "list_item", "list_item", "list_item", "list_item", "list_item", "code",
    ]);
    expect(frags[1].text).toBe("• pierwszy punkt\r\n  kontynuacja pierwszego");
    expect(frags[2].text).toContain("🌟");
    for (const f of frags) expect(doc.slice(f.start, f.end)).toBe(f.text);
  });

  it("splits long paragraphs on safe sentence boundaries without breaking links/code, and marks indivisible >1200 blocks oversized", async () => {
    const sentences = Array.from({ length: 18 }, (_, i) => `Zdanie ${i + 1} zawiera [link nr ${i + 1}](https://example.com/a/${i + 1}) oraz \`kod_${i + 1}\` i opis.`).join(" ");
    const frags = await buildDreamingFragmentMap(sentences, "FG", 2);
    expect(frags.length).toBeGreaterThan(1);
    for (const f of frags) {
      expect(Array.from(f.text).length).toBeLessThanOrEqual(1200);
      expect(sentences.slice(f.start, f.end)).toBe(f.text);
      // No broken markdown link or inline code
      expect((f.text.match(/`/g) ?? []).length % 2).toBe(0);
    }

    const indivisible = "x".repeat(1350);
    const over = await buildDreamingFragmentMap(indivisible, "FG", 2);
    expect(over).toHaveLength(1);
    expect(over[0].oversized).toBe(true);
  });
});

describe("FIX7-B: local maintenance extraction from full-document reply", () => {
  it("extracts exact local change when surroundings are byte-identical and keeps raw receipt untouched", async () => {
    const fg = makeBulletList("FG punkt", 12, 124);
    const { run, fgFrags } = await makeFix7DocRun({ stage: "field_guide", content: fg, capacityTokens: 512 });
    const target = fgFrags[2];
    const updatedItem = "• FG punkt 3: zaktualizowana infrastruktura techniczna z potwierdzoną granicą.";
    const fullReturned = fg.slice(0, target.start) + updatedItem + fg.slice(target.end);
    const plan = JSON.stringify({
      decisions: [],
      maintenance: [{ destination: "field_guide", fragmentId: target.id, intent: "Update infrastructure item", sourceIds: ["session_s1"] }],
    });
    const { task } = await readDreamingDocumentTask(run, "field_guide", plan);
    const raw = JSON.stringify({
      version: 3, summary: "Updated FG-003.",
      operations: [{ op: "replaceMaintenance", id: "M-FG-1", fragmentId: target.id, text: fullReturned }],
    });
    const res = await validateDreamingV2Document(run, "field_guide", task, raw, undefined, undefined, 0);
    expect(res.validation.kind).toBe("accepted");
    if (res.validation.kind === "accepted" && "value" in res) {
      expect(res.validation.normalization?.operations).toContain("local_maintenance_extract");
      expect(res.value.document).toBe(fullReturned);
      expect(res.value.estimatedTokens).toBeLessThanOrEqual(512);
    }
  });

  it("rejects extraction when even one character outside the target fragment is altered, and rejects foreign operations", async () => {
    const fg = makeBulletList("FG punkt", 12, 124);
    const { run, fgFrags } = await makeFix7DocRun({ stage: "field_guide", content: fg, capacityTokens: 512 });
    const target = fgFrags[2];
    const tamperedFull = fg.slice(0, target.start).replace("FG punkt 1", "FG punkt X")
      + "• FG punkt 3: zmiana." + fg.slice(target.end);
    const plan = JSON.stringify({
      decisions: [],
      maintenance: [{ destination: "field_guide", fragmentId: target.id, intent: "Update", sourceIds: ["session_s1"] }],
    });
    const { task } = await readDreamingDocumentTask(run, "field_guide", plan);
    const tamperedRaw = JSON.stringify({
      version: 3, summary: "Tampered",
      operations: [{ op: "replaceMaintenance", id: "M-FG-1", fragmentId: target.id, text: tamperedFull }],
    });
    const tamperedRes = await validateDreamingV2Document(run, "field_guide", task, tamperedRaw, undefined, undefined, 0);
    expect(tamperedRes.validation.kind).toBe("rejected");

    // Dec 14 FG scenario: valid maintenance + foreign VN operation + unapproved promotion
    const foreignRaw = JSON.stringify({
      version: 3, summary: "Mixed foreign ops",
      operations: [
        { op: "replaceMaintenance", id: "M-FG-1", fragmentId: target.id, text: "• FG punkt 3: poprawna zmiana." },
        { op: "deferMaintenance", id: "M-VN-1", cause: "capacity" },
        { op: "defer", key: "new-99", cause: "capacity" },
      ],
    });
    const foreignRes = await validateDreamingV2Document(run, "field_guide", task, foreignRaw, undefined, undefined, 0);
    expect(foreignRes.validation.kind).toBe("rejected");
    if (foreignRes.validation.kind === "rejected") {
      expect(foreignRes.validation.diagnostic).toContain("M-FG-1");
      expect(foreignRes.validation.diagnostic).toContain("unknown maintenance ID");
    }
  });
});

describe("FIX7-C, D, E: reorganization, joint order-independent balance, capacity repair PL/EN & byte limit", () => {
  it("handles 2048 full memory +90 / -100 tokens identically regardless of operation order", async () => {
    const base = makeBulletList("FG wpis", 24, 256);
    expect(estimateFieldGuideTokens(base)).toBeGreaterThanOrEqual(2000);
    expect(estimateFieldGuideTokens(base)).toBeLessThanOrEqual(2048);
    const { run, fgFrags } = await makeFix7DocRun({ stage: "field_guide", content: base, capacityTokens: 2048 });
    const promoText = "• NOWA PROMOCJA: " + "wyraźna sygnatura percepcyjna potwierdzona w wielu sesjach ".repeat(4).trim() + ".";
    const plan = JSON.stringify({
      decisions: [{
        key: "new-1", action: "PROMOTE",
        candidate: { evidence: [{ eventId: "event_e1" }] },
        promotion: { destination: "field_guide", text: promoText, requiresGuideKeys: [] },
      }],
      maintenance: [],
    });
    const { task } = await readDreamingDocumentTask(run, "field_guide", plan);
    const condensed1 = "• FG wpis 1: skrócona esencja.";
    const condensed2 = "• FG wpis 2: skrócona esencja.";

    const orderA = JSON.stringify({
      version: 3, summary: "Insert then condense",
      operations: [
        { op: "insertPromotion", key: "new-1", after: fgFrags.at(-1)!.id },
        { op: "condenseFragment", fragmentId: fgFrags[0].id, text: condensed1 },
        { op: "condenseFragment", fragmentId: fgFrags[1].id, text: condensed2 },
      ],
    });
    const orderB = JSON.stringify({
      version: 3, summary: "Insert then condense",
      operations: [
        { op: "condenseFragment", fragmentId: fgFrags[1].id, text: condensed2 },
        { op: "condenseFragment", fragmentId: fgFrags[0].id, text: condensed1 },
        { op: "insertPromotion", key: "new-1", after: fgFrags.at(-1)!.id },
      ],
    });
    const resA = await validateDreamingV2Document(run, "field_guide", task, orderA, undefined, undefined, 0);
    const resB = await validateDreamingV2Document(run, "field_guide", task, orderB, undefined, undefined, 0);
    expect(resA.validation.kind).toBe("accepted");
    expect(resB.validation.kind).toBe("accepted");
    if (resA.validation.kind === "accepted" && resB.validation.kind === "accepted" && "value" in resA && "value" in resB) {
      expect(resA.value.document).toBe(resB.value.document);
      expect(resA.value.documentSha256).toBe(resB.value.documentSha256);
      expect(resA.value.estimatedTokens).toBe(resB.value.estimatedTokens);
      expect(resA.value.estimatedTokens).toBeLessThanOrEqual(2048);
    }
  });

  it("supports mergeFragments, rejects free delete/double-use/removed-anchor, and does not persist auxiliary-only edits", async () => {
    const base = makeBulletList("VN zasada", 9, 164);
    const { run, vnFrags } = await makeFix7DocRun({ stage: "viewer_notes", content: base, capacityTokens: 512 });
    const plan = JSON.stringify({
      decisions: [{
        key: "new-1", action: "PROMOTE",
        candidate: { evidence: [{ eventId: "event_e1" }] },
        promotion: { destination: "viewer_notes", text: "• Nowa procedura skali i granic.", requiresGuideKeys: [] },
      }],
      maintenance: [],
    });
    const { task } = await readDreamingDocumentTask(run, "viewer_notes", plan);

    // Valid merge + promotion
    const validMerge = JSON.stringify({
      version: 3, summary: "Merged duplicates to fit promotion",
      operations: [
        { op: "mergeFragments", targetFragmentId: vnFrags[0].id, removeFragmentIds: [vnFrags[1].id], text: "• VN zasady 1-2: scalona esencja." },
        { op: "insertPromotion", key: "new-1", after: vnFrags[0].id },
      ],
    });
    const ok = await validateDreamingV2Document(run, "viewer_notes", task, validMerge, undefined, undefined, 0);
    expect(ok.validation.kind).toBe("accepted");

    // Anchor pointing to removed fragment -> rejected
    const badAnchor = JSON.stringify({
      version: 3, summary: "Bad anchor",
      operations: [
        { op: "mergeFragments", targetFragmentId: vnFrags[0].id, removeFragmentIds: [vnFrags[1].id], text: "• VN 1-2." },
        { op: "insertPromotion", key: "new-1", after: vnFrags[1].id },
      ],
    });
    const badAnchorRes = await validateDreamingV2Document(run, "viewer_notes", task, badAnchor, undefined, undefined, 0);
    expect(badAnchorRes.validation.kind).toBe("rejected");

    // Auxiliary-only when promotion deferred on slot 1 -> base stays unchanged
    const auxOnly = JSON.stringify({
      version: 3, summary: "Deferred promo",
      operations: [
        { op: "defer", key: "new-1", cause: "model_deferred" },
        { op: "condenseFragment", fragmentId: vnFrags[2].id, text: "• Krótko." },
      ],
    });
    const auxOnlyRes = await validateDreamingV2Document(run, "viewer_notes", task, auxOnly, undefined, undefined, 1);
    expect(auxOnlyRes.validation.kind).toBe("accepted");
    if (auxOnlyRes.validation.kind === "accepted" && "value" in auxOnlyRes) {
      expect(auxOnlyRes.value.document).toBe(base);
    }
  });

  it("reproduces VN 495->542/512: rejects slot 0 with exact deficit and succeeds on slot 1 condensation (PL & EN)", async () => {
    const vn = makeBulletList("VN skala", 9, 166);
    const before = estimateViewerNoteTokens(vn);
    expect(before).toBeGreaterThanOrEqual(485);
    expect(before).toBeLessThanOrEqual(505);

    for (const language of ["pl", "en"] as const) {
      const { run, vnFrags } = await makeFix7DocRun({ language, stage: "viewer_notes", content: vn, capacityTokens: 512 });
      const plan = JSON.stringify({
        decisions: [],
        maintenance: [{ destination: "viewer_notes", fragmentId: vnFrags[0].id, intent: "Rozszerz punkt skali", sourceIds: ["session_s1"] }],
      });
      const { task } = await readDreamingDocumentTask(run, "viewer_notes", plan);
      const expanded = vnFrags[0].text + " Dodatkowe doprecyzowanie skali proporcji obiektów w relacji do tła i perspektywy obserwatora w trakcie fazy opisu.";
      const slot0Raw = JSON.stringify({
        version: 3, summary: "Expanded VN-001",
        operations: [{ op: "replaceMaintenance", id: "M-VN-1", fragmentId: vnFrags[0].id, text: expanded }],
      });
      const slot0Res = await validateDreamingV2Document(run, "viewer_notes", task, slot0Raw, undefined, undefined, 0);
      expect(slot0Res.validation.kind).toBe("rejected");
      if (slot0Res.validation.kind === "rejected") {
        expect(slot0Res.validation.reason).toBe("capacity");
        expect(slot0Res.validation.diagnostic).toContain(String(memoryCompressionTarget(512)));
        expect(slot0Res.validation.diagnostic).toContain("condenseFragment");

        // Verify slot 1 message includes concrete repair guidance
        const slot1Msgs = buildDreamingV2Messages(run.snapshot, "viewer_notes", 1, {
          review: { state: "done", turn: 1, slot: 0, batch: 0, summaries: [], reads: [], suppliedSessions: new Set(["session_s1"]) },
          acceptedPlan: plan,
          settledGuide: "",
          guideAppliedKeys: [],
          previous: { reason: "capacity", raw: slot0Raw, diagnostic: slot0Res.validation.diagnostic },
        });
        const joined = slot1Msgs.map(m => m.content).join("\n");
        expect(joined).toContain("condenseFragment");
        expect(joined).toContain(String(memoryCompressionTarget(512)));
      }

      // Explicit capacity deferral on slot 0 is also rejected (must attempt reorganization)
      const deferSlot0 = JSON.stringify({
        version: 3, summary: "Deferred",
        operations: [{ op: "deferMaintenance", id: "M-VN-1", cause: "capacity" }],
      });
      const deferRes = await validateDreamingV2Document(run, "viewer_notes", task, deferSlot0, undefined, undefined, 0);
      expect(deferRes.validation.kind).toBe("rejected");
      if (deferRes.validation.kind === "rejected") expect(deferRes.validation.reason).toBe("capacity");

      // Slot 1 succeeds by condensing other fragments while keeping the maintenance edit!
      const slot1Raw = JSON.stringify({
        version: 3, summary: "Expanded VN-001 and condensed VN-002..VN-003",
        operations: [
          { op: "replaceMaintenance", id: "M-VN-1", fragmentId: vnFrags[0].id, text: expanded },
          { op: "condenseFragment", fragmentId: vnFrags[1].id, text: "• VN skala 2: krótka wersja." },
          { op: "condenseFragment", fragmentId: vnFrags[2].id, text: "• VN skala 3: krótka wersja." },
        ],
      });
      const slot1Res = await validateDreamingV2Document(run, "viewer_notes", task, slot1Raw, slot0Raw, "capacity", 1);
      expect(slot1Res.validation.kind).toBe("accepted");
      if (slot1Res.validation.kind === "accepted" && "value" in slot1Res) {
        expect(slot1Res.value.estimatedTokens).toBeLessThanOrEqual(512);
        expect(slot1Res.value.document).toContain(expanded);
      }
    }
  });

  it("reports UTF-8 byte limit excess independently when multibyte characters exceed capacity * 5 bytes", async () => {
    // 1400 UTF-16 code units of 3-byte chars (e.g. '•' = 3 bytes UTF-8) => ~460 estimated tokens (<512) but 4200 bytes (>2560)!
    const line1 = "• " + "ąćęłńóśźż".repeat(10);
    const line2 = "• " + "—".repeat(950);
    const base = `${line1}\n${line2}`;
    const { run, vnFrags } = await makeFix7DocRun({ stage: "viewer_notes", content: base, capacityTokens: 512 });
    const plan = JSON.stringify({
      decisions: [],
      maintenance: [{ destination: "viewer_notes", fragmentId: vnFrags[0].id, intent: "Update", sourceIds: ["session_s1"] }],
    });
    const { task } = await readDreamingDocumentTask(run, "viewer_notes", plan);
    const raw = JSON.stringify({
      version: 3, summary: "Edit",
      operations: [{ op: "replaceMaintenance", id: "M-VN-1", fragmentId: vnFrags[0].id, text: "• zmieniony wpis z polskimi znakami ąćęłńóśźż" }],
    });
    const res = await validateDreamingV2Document(run, "viewer_notes", task, raw, undefined, undefined, 0);
    expect(res.validation.kind).toBe("rejected");
    if (res.validation.kind === "rejected") {
      expect(res.validation.reason).toBe("capacity");
      expect(res.validation.diagnostic).toContain("UTF-8");
      expect(res.validation.diagnostic).toContain("2560");
    }
  });
});

describe("FIX7-F: deterministic short aliases", () => {
  it("builds, verifies, and resolves S/E/H aliases including >99 and rejects cross-type aliases", async () => {
    const sources = Array.from({ length: 105 }, (_, i) => ({ sessionId: `session_${i + 1}`, eventId: `event_${i + 1}` }));
    const active = ["hyp-a", "hyp-b"];
    const terminal = ["hyp-t1"];
    const map = await buildDreamingV2AliasMap(sources, active, terminal);
    expect(map.sessions.S01).toBe("session_1");
    expect(map.sessions.S105).toBe("session_105");
    expect(map.events.E100).toBe("event_100");
    expect(map.hypotheses.H01).toBe("hyp-a");
    expect(map.hypotheses.H03).toBe("hyp-t1");
    expect(await verifyDreamingV2AliasMap(map, sources, active, terminal)).toBe(true);
    // Reordered sources fail verification against frozen map
    expect(await verifyDreamingV2AliasMap(map, [...sources].reverse(), active, terminal)).toBe(false);
    // Cross-type alias rejected
    expect(resolveDreamingAlias("S01", "event", map)).toBeUndefined();
    expect(resolveDreamingAlias("E01", "session", map)).toBeUndefined();
    expect(resolveDreamingAlias("E01", "event", map)).toEqual({ resolved: "event_1", wasAlias: true });
  });

  it("resolves short session aliases in review DONE replies", async () => {
    const { run } = await makeFix7DocRun({ content: "• A\n• B", capacityTokens: 512 });
    const ctx = nextDreamingReviewTurn(run, { batch: 0, turn: 0 });
    const reply = parseDreamingReviewReply(
      JSON.stringify({ version: 1, action: "DONE", summary: "OK", sourceIds: ["S01"] }),
      ctx, true, run.snapshot.preparation.resources.aliasMap,
    );
    expect(reply).toEqual({ version: 1, action: "DONE", summary: "OK", sourceIds: ["session_s1"] });
    expect(() => assertDreamingReviewPlan(run)).not.toThrow();
  });
});

describe("FIX7-G: single-hypothesis repair & consistent-subset fallback in Reflection", () => {
  it("merges repaired single candidate with frozen valid candidates and falls back to consistent subset if still broken", async () => {
    const { run } = await makeFix7DocRun({ content: "• A\n• B", capacityTokens: 512 });
    const makeCand = (key: string, eventId: string) => ({
      key, title: `Title ${key}`, statement: `Statement ${key}`, scopeOfClaim: "Scope", nextCheck: "Check",
      evidence: [{ eventId, stance: "support", reason: "Observed in E01." }],
    });
    const slot0Raw = JSON.stringify({
      version: 3, summary: "Initial reflection",
      candidates: [makeCand("new-1", "E01"), makeCand("new-2", "E01"), makeCand("new-3", "E99")],
    });
    const slot0Res = await validateDreamingV2Reply(run, "reflection", slot0Raw);
    expect(slot0Res.kind).toBe("rejected");

    // Simulate ledger with rejected slot 0 and received slot 1 fixing ONLY new-3
    const slot1Raw = JSON.stringify({
      version: 3, summary: "Repaired new-3 only",
      candidates: [makeCand("new-3", "E01")],
    });
    const runWithAttempts: DreamingV2Run = {
      ...run,
      attempts: [
        {
          operation: "reflection", turn: 0, slot: 0, ownerEpoch: 1, contractSha256: "a".repeat(64),
          outcome: {
            kind: "response_received",
            receipt: { text: slot0Raw, contractSha256: "a".repeat(64), rawSha256: await sha256Text(slot0Raw), evidence: { version: 1 as const, transportOutcome: "response_finished" as const, boundary: "body_read" as const, finishReason: "stop" } },
            validation: { kind: "rejected", reason: "invalid_schema", diagnostic: slot0Res.kind === "rejected" ? slot0Res.diagnostic : "" },
          },
        },
        {
          operation: "reflection", turn: 0, slot: 1, ownerEpoch: 1, contractSha256: "b".repeat(64),
          outcome: {
            kind: "response_received",
            receipt: { text: slot1Raw, contractSha256: "b".repeat(64), rawSha256: await sha256Text(slot1Raw), evidence: { version: 1 as const, transportOutcome: "response_finished" as const, boundary: "body_read" as const, finishReason: "stop" } },
          },
        },
      ],
    };
    const slot1Res = await validateDreamingV2Reply(runWithAttempts, "reflection", slot1Raw);
    expect(slot1Res.kind).toBe("accepted");
    if (slot1Res.kind === "accepted") {
      expect(slot1Res.reflection?.candidates.map(c => c.key)).toEqual(["new-1", "new-2", "new-3"]);
      expect(slot1Res.repair?.refs).toEqual([-1, -2, 0]);
    }

    // If slot 1 still fails on new-3, consistent subset (new-1, new-2) is passed forward with omittedCandidates!
    const stillBrokenRaw = JSON.stringify({
      version: 3, summary: "Still broken new-3",
      candidates: [makeCand("new-3", "E99")],
    });
    runWithAttempts.attempts[1].outcome = {
      kind: "response_received",
      receipt: { text: stillBrokenRaw, contractSha256: "b".repeat(64), rawSha256: await sha256Text(stillBrokenRaw), evidence: { version: 1 as const, transportOutcome: "response_finished" as const, boundary: "body_read" as const, finishReason: "stop" } },
    };
    const fallbackRes = await validateDreamingV2Reply(runWithAttempts, "reflection", stillBrokenRaw);
    expect(fallbackRes.kind).toBe("accepted");
    if (fallbackRes.kind === "accepted") {
      expect(fallbackRes.reflection?.candidates.map(c => c.key)).toEqual(["new-1", "new-2"]);
      expect(fallbackRes.omittedCandidates?.map(o => o.key)).toEqual(["new-3"]);
    }
  });
});

describe("FIX7-H & FIX7-I: growing hypothesis catalog view & separate result budgets", () => {
  it("stores a 24-hypothesis durable catalog exceeding 8192 tokens and trims prompt view to <= 8192 tokens", async () => {
    const active: HypothesisRevision[] = Array.from({ length: 24 }, (_, i) => ({
      id: `hyp-${String(i + 1).padStart(2, "0")}`,
      revision: 1 + (i % 3),
      title: `Hypothesis ${i + 1} detailed recurring perceptual pattern`,
      statement: `Long statement for hypothesis ${i + 1}: ` + "perceptual texture and geometry boundary ".repeat(20),
      scopeOfClaim: "Observed across repeated blind sessions with structural features and clear boundary transitions. ".repeat(3),
      nextCheck: "Check whether secondary impressions persist under varied target classes and lighting conditions. ".repeat(4),
      reason: "Initial synthesis from multiple post-reveal notes preserving exceptions and counterexamples. ".repeat(5),
      lifecycle: "open",
      assessment: "strengthened",
    }));
    const catalog = await makeHypothesisCatalog(1, active, []);
    const durableTokens = estimateProviderInputTokens([{ role: "user", content: JSON.stringify({ active: catalog.active, terminal: catalog.terminal }) }]).estimatedInputTokens;
    expect(durableTokens).toBeGreaterThan(DREAMING_V2_LIMITS.catalogTokens);

    const evidence = projectDreamingEvidence(catalog, [], []);
    const estimate = (payload: unknown) => estimateProviderInputTokens([{ role: "user", content: JSON.stringify(payload) }]).estimatedInputTokens;
    const view = buildDreamingHypothesisView(catalog, evidence, DREAMING_V2_LIMITS.catalogTokens, estimate);
    expect(view.fits).toBe(true);
    expect(view.viewTokens).toBeLessThanOrEqual(DREAMING_V2_LIMITS.catalogTokens);
    expect(view.detailedIds.length).toBeGreaterThan(0);
    expect(view.omittedIds.length).toBeGreaterThan(0);
    expect(view.detailedIds.length + view.omittedIds.length).toBe(24);
  });

  it("evaluates Reflection size against frozen budgetProfile (8192 vs 4096) independently of reasoning tokens", async () => {
    const { run } = await makeFix7DocRun({ content: "• A\n• B", capacityTokens: 512 });
    const bigCandidates = Array.from({ length: 8 }, (_, i) => ({
      key: `new-${i + 1}`,
      title: `Candidate ${i + 1} title`,
      statement: "S".repeat(950),
      scopeOfClaim: "C".repeat(380),
      nextCheck: "N".repeat(580),
      reason: "R".repeat(400),
      evidence: [{ eventId: "E01", stance: "support", reason: "E".repeat(380) }],
    }));
    const bigRaw = JSON.stringify({ version: 3, summary: "Large reflection", candidates: bigCandidates });
    const measured = estimateProviderInputTokens([{ role: "user", content: bigRaw }]).estimatedInputTokens;
    expect(measured).toBeGreaterThan(4096);
    expect(measured).toBeLessThanOrEqual(8192);

    // At 8192 budgetProfile -> passes
    run.snapshot.preparation.resources.budgetProfile = {
      version: 1, estimatorVersion: "conservative-char-v1",
      reviewTokens: 4096, reflectionTokens: 8192, reconsiderationTokens: 12288, viewTokens: 8192, calibrated: false,
    };
    const passRes = await validateDreamingV2Reply(run, "reflection", bigRaw);
    expect(passRes.kind).toBe("accepted");

    // At 4096 budgetProfile -> rejected with capacity excess
    run.snapshot.preparation.resources.budgetProfile = {
      version: 1, estimatorVersion: "conservative-char-v1",
      reviewTokens: 2048, reflectionTokens: 4096, reconsiderationTokens: 8192, viewTokens: 8192, calibrated: true,
    };
    const failRes = await validateDreamingV2Reply(run, "reflection", bigRaw);
    expect(failRes.kind).toBe("rejected");
    if (failRes.kind === "rejected") {
      expect(failRes.reason).toBe("capacity");
      expect(failRes.diagnostic).toContain("4096");
    }
  });
});

describe("FIX7.1 audit regressions", () => {
  it("merges adjacent trailing fragments in a 9-bullet Viewer Notes document without overlapping replacement errors (LF and CRLF)", async () => {
    for (const eol of ["\n", "\r\n"] as const) {
      const bullets = Array.from({ length: 9 }, (_, i) => `• Bullet ${i + 1}: repeated sensory observation details for Viewer Notes.`);
      const base = bullets.join(eol);
      const promoText = "• Bullet 10: newly promoted insight from session s1.";
      const { run } = await makeFix7DocRun({
        stage: "viewer_notes",
        content: base,
        capacityTokens: 512,
      });
      const plan = JSON.stringify({
        decisions: [{
          key: "new-1", action: "PROMOTE",
          candidate: { evidence: [{ eventId: "event_e1" }] },
          promotion: { destination: "viewer_notes", text: promoText, requiresGuideKeys: [] },
        }],
        maintenance: [],
      });
      const { task } = await readDreamingDocumentTask(run, "viewer_notes", plan);
      const reply = JSON.stringify({
        version: 3,
        summary: "Merge trailing bullets 7-9 and insert promotion",
        operations: [
          {
            op: "mergeFragments",
            targetFragmentId: "VN-007",
            removeFragmentIds: ["VN-008", "VN-009"],
            text: "• Bullets 7–9 merged concisely.",
          },
          { op: "insertPromotion", key: "new-1", after: "VN-007" },
        ],
      });
      const result = await validateDreamingV2Document(run, "viewer_notes", task, reply, undefined, undefined, 0);
      expect(result.validation.kind).toBe("accepted");
      if (result.validation.kind === "accepted" && "value" in result) {
        expect(result.value.promotedKeys).toEqual(["new-1"]);
        expect(result.value.document).toContain("• Bullets 7–9 merged concisely.");
        expect(result.value.document).toContain(promoText);
        expect(result.value.document).not.toContain("• Bullet 8:");
        expect(result.value.document).not.toContain("• Bullet 9:");
      }
    }
  });

  it("blocks out-of-scope replacement candidate new-4 in Reflection slot 1 and records omitted new-3", async () => {
    const { run } = await makeFix7DocRun({ content: "• A\n• B", capacityTokens: 512 });
    const makeCand = (key: string, eventId: string) => ({
      key, title: `Title ${key}`, statement: `Statement ${key}`, scopeOfClaim: "Scope", nextCheck: "Next",
      evidence: [{ eventId, stance: "support", reason: "Observed in reveal." }],
    });
    const slot0Raw = JSON.stringify({
      version: 3, summary: "First draft",
      candidates: [makeCand("new-1", "E01"), makeCand("new-2", "E01"), makeCand("new-3", "E99")],
    });
    const slot0Res = await validateDreamingV2Reply(run, "reflection", slot0Raw);
    expect(slot0Res.kind).toBe("rejected");

    // Slot 1 ignores new-3 and tries to smuggle in an out-of-scope new-4
    const slot1WrongScopeRaw = JSON.stringify({
      version: 3, summary: "Out-of-scope replacement",
      candidates: [makeCand("new-4", "E01")],
    });
    const runWithAttempts: DreamingV2Run = {
      ...run,
      attempts: [
        {
          operation: "reflection", turn: 0, slot: 0, ownerEpoch: 1, contractSha256: "a".repeat(64),
          outcome: {
            kind: "response_received",
            receipt: { text: slot0Raw, contractSha256: "a".repeat(64), rawSha256: await sha256Text(slot0Raw), evidence: { version: 1 as const, transportOutcome: "response_finished" as const, boundary: "body_read" as const, finishReason: "stop" } },
            validation: slot0Res,
          },
        },
        {
          operation: "reflection", turn: 0, slot: 1, ownerEpoch: 1, contractSha256: "b".repeat(64),
          outcome: {
            kind: "response_received",
            receipt: { text: slot1WrongScopeRaw, contractSha256: "b".repeat(64), rawSha256: await sha256Text(slot1WrongScopeRaw), evidence: { version: 1 as const, transportOutcome: "response_finished" as const, boundary: "body_read" as const, finishReason: "stop" } },
          },
        },
      ],
    };
    const res = await validateDreamingV2Reply(runWithAttempts, "reflection", slot1WrongScopeRaw);
    expect(res.kind).toBe("accepted");
    if (res.kind === "accepted") {
      expect(res.reflection?.candidates.map(c => c.key)).toEqual(["new-1", "new-2"]);
      expect(res.omittedCandidates?.map(o => o.key)).toContain("new-3");
      expect(res.omittedCandidates?.map(o => o.key)).toContain("new-4");
    }

    // Slot 1 omits new-3 cleanly without introducing any new key -> new-3 still recorded in omittedCandidates
    const slot1OmitRaw = JSON.stringify({ version: 3, summary: "Drop new-3", candidates: [] });
    runWithAttempts.attempts[1].outcome = {
      kind: "response_received",
      receipt: { text: slot1OmitRaw, contractSha256: "b".repeat(64), rawSha256: await sha256Text(slot1OmitRaw), evidence: { version: 1 as const, transportOutcome: "response_finished" as const, boundary: "body_read" as const, finishReason: "stop" } },
    };
    const omitRes = await validateDreamingV2Reply(runWithAttempts, "reflection", slot1OmitRaw);
    expect(omitRes.kind).toBe("accepted");
    if (omitRes.kind === "accepted") {
      expect(omitRes.reflection?.candidates.map(c => c.key)).toEqual(["new-1", "new-2"]);
      expect(omitRes.omittedCandidates?.map(o => o.key)).toEqual(["new-3"]);
    }
  });

  it("includes hypothesis aliases in both full (untrimmed) and trimmed Reflection and Reconsideration prompts", async () => {
    const active: HypothesisRevision[] = [
      {
        id: "hyp-alpha", revision: 1, title: "Alpha", statement: "Statement alpha",
        scopeOfClaim: "Scope", nextCheck: "Next", reason: "Reason", lifecycle: "open", assessment: "new",
      },
      {
        id: "hyp-beta", revision: 1, title: "Beta", statement: "Statement beta",
        scopeOfClaim: "Scope", nextCheck: "Next", reason: "Reason", lifecycle: "open", assessment: "new",
      },
    ];
    const terminal = [{ id: "hyp-old", revision: 2, title: "Old", lifecycle: "archived" as const }];
    const { run } = await makeFix7DocRun({ language: "en", content: "• A\n• B", capacityTokens: 512 });
    const catalog = await makeHypothesisCatalog(2, active, terminal);
    const evidence = projectDreamingEvidence(catalog, [], []);
    run.snapshot.hypotheses = catalog;
    run.snapshot.hypothesisEvidence = evidence;
    run.snapshot.preparation.resources.aliasMap = await buildDreamingV2AliasMap(
      run.snapshot.sources, active.map(i => i.id), terminal.map(i => i.id),
    );

    // 1. Untrimmed view (omittedIds empty)
    run.snapshot.preparation.resources.hypothesisView = {
      version: 1, detailedIds: ["hyp-alpha", "hyp-beta"], omittedIds: [], viewTokens: 300, limitTokens: 8192,
    };
    for (const op of ["reflection", "reconsideration"] as const) {
      const msgs = buildDreamingV2Messages(run.snapshot, op, 0, {
        review: { state: "done", turn: 1, slot: 0, batch: 0, summaries: [], reads: [], suppliedSessions: new Set(["s1"]), result: { summary: "ok", sourceIds: ["s1"] } },
        acceptedReflection: op === "reconsideration" ? JSON.stringify({ version: 3, summary: "r", candidates: [] }) : undefined,
      });
      const jsonMsg = msgs.find(m => m.content.startsWith("JSON DATA:\n"))!;
      const payload = JSON.parse(jsonMsg.content.slice("JSON DATA:\n".length));
      expect(payload.hypotheses.active.map((h: { alias?: string }) => h.alias)).toEqual(["H01", "H02"]);
      expect(payload.hypotheses.terminal.map((h: { alias?: string }) => h.alias)).toEqual(["H03"]);
      expect(payload.hypothesisEvidence.map((e: { hypothesisAlias?: string }) => e.hypothesisAlias)).toEqual(["H01", "H02"]);
    }

    // 2. Trimmed view (omittedIds non-empty)
    run.snapshot.preparation.resources.hypothesisView = {
      version: 1, detailedIds: ["hyp-alpha"], omittedIds: ["hyp-beta"], viewTokens: 200, limitTokens: 8192,
    };
    const trimmedMsgs = buildDreamingV2Messages(run.snapshot, "reflection", 0, {
      review: { state: "done", turn: 1, slot: 0, batch: 0, summaries: [], reads: [], suppliedSessions: new Set(["s1"]), result: { summary: "ok", sourceIds: ["s1"] } },
    });
    const trimmedPayload = JSON.parse(trimmedMsgs.find(m => m.content.startsWith("JSON DATA:\n"))!.content.slice("JSON DATA:\n".length));
    expect(trimmedPayload.hypotheses.activeIndex.map((h: { alias?: string }) => h.alias)).toEqual(["H01", "H02"]);
    expect(trimmedPayload.hypotheses.active.map((h: { alias?: string }) => h.alias)).toEqual(["H01"]);
    expect(trimmedPayload.hypotheses.terminal.map((h: { alias?: string }) => h.alias)).toEqual(["H03"]);
  });
});

describe("FIX8 scoped learning", () => {
  it.each(["pl", "en"] as const)("isolates settled guide and lexicon in %s", async language => {
    const { run } = await makeFix7DocRun({ language, content: "- Notes", otherContent: "OLD_GUIDE", capacityTokens: 512 });
    run.snapshot.preparation.resources.controllerInstruction = "[FIX8] Dreaming V2.";
    run.snapshot.preparation.lexicon.content = "FULL_LEXICON";
    const data = {
      review: { state: "done" as const, turn: 1, slot: 0 as const, batch: 0, summaries: [], reads: [], suppliedSessions: new Set(["s1"]), result: { summary: "ok", sourceIds: ["s1"] } },
      acceptedPlan: JSON.stringify({ decisions: [], maintenance: [], summary: "PRIVATE_PLAN" }),
      settledGuide: "FINAL_GUIDE", guideAppliedKeys: ["FG_PRIVATE"],
    };
    const messages = (stage: "viewer_notes" | "field_guide" | "reflection") =>
      buildDreamingV2Messages(run.snapshot, stage, 0, data).map(m => m.content).join("\n");
    run.snapshot.preparation.resources.controllerInstruction += '\n[FIX8-DATA]\n[{"text":"PENDING_ONLY"}]';
    expect(messages("reflection")).toContain("PENDING_ONLY");
    expect(messages("reflection")).not.toContain("[FIX8");
    expect(messages("viewer_notes")).not.toMatch(/PENDING_ONLY|\[FIX8/);
    expect(messages("viewer_notes")).toContain("FINAL_GUIDE");
    expect(messages("viewer_notes")).not.toMatch(/FULL_LEXICON|OLD_GUIDE|PRIVATE_PLAN|FG_PRIVATE/);
    expect(messages("reflection")).toContain("FULL_LEXICON");
    expect(messages("field_guide")).toContain("FULL_LEXICON");
  });

  it("keeps the first insertion and defers the second only after a failed capacity repair", async () => {
    const {run} = await makeFix7DocRun({content: makeBulletList("VN", 9, 150), capacityTokens: 512});
    run.snapshot.preparation.resources.controllerInstruction = "[FIX8] Dreaming V2.";
    const decisions = ["new-1", "new-2"].map(key => ({ key, action: "PROMOTE",
      promotion: { destination: "viewer_notes", text: key + "x".repeat(130), requiresGuideKeys: [] }}));
    const {task} = await readDreamingDocumentTask(run, "viewer_notes", JSON.stringify({decisions, maintenance: []}));
    const raw = JSON.stringify({version: 3, summary: "Add", operations: decisions.map(({key}) => ({op:"insertPromotion", key, after:"VN-001"}))});
    expect((await validateDreamingV2Document(run, "viewer_notes", task, raw)).validation.kind).toBe("rejected");
    const result = await validateDreamingV2Document(run, "viewer_notes", task, raw, raw, "capacity", 1);
    expect(result).toMatchObject({ validation: {kind:"accepted"}, value:{ promotedKeys:["new-1"], deferred:[{key:"new-2",cause:"capacity"}] } });
  });

  it("allows correcting a replacement that erased a protected line", async () => {
    const {run} = await makeFix7DocRun({stage:"field_guide", content:"- Keep\n- Other" + "z".repeat(800), capacityTokens:512});
    run.snapshot.preparation.resources.controllerInstruction = "[FIX8] Dreaming V2.";
    const {task} = await readDreamingDocumentTask(run,"field_guide", JSON.stringify({
      decisions:[{key:"new-1",action:"PROMOTE",promotion:{destination:"field_guide",text:"- Keep",requiresGuideKeys:[]}}],
      maintenance:[{destination:"field_guide",fragmentId:"FG-001",intent:"Revise",sourceIds:["session_s1"]}],
    }));
    const raw = (text:string) => JSON.stringify({version:3,summary:"Revise",operations:[
      {op:"insertPromotion",key:"new-1",after:"FG-001"},
      {op:"replaceMaintenance",id:"M-FG-1",fragmentId:"FG-001",text}]});
    const first = raw("- Changed");
    const oversized = await validateDreamingV2Document(run,"field_guide",task,raw("- " + "x".repeat(900)));
    expect(oversized.validation).toMatchObject({kind:"rejected", diagnostic:expect.stringContaining("new-1")});
    expect(oversized.validation).toMatchObject({diagnostic:expect.stringContaining("512")});
    expect((await validateDreamingV2Document(run,"field_guide",task,first)).validation).toMatchObject({kind:"rejected", diagnostic:expect.stringContaining("new-1")});
    const second = await validateDreamingV2Document(run,"field_guide",task,raw("- Keep\n  detail"),first,"invalid_schema",1);
    expect(second.validation.kind).toBe("accepted");
  });
});
