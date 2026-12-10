import { sha256Text } from "../application/sha256";
import { estimateFieldGuideTokens, parseFieldGuideUpdate, validateFieldGuideUpdateContent,
  estimateViewerNoteTokens, parseViewerNoteReflection, validateViewerNoteContent } from "../aiCenter/memoryValidation";
import type { DreamingRun, DreamingScope, DreamingSettlementResult } from "../dreaming/run";
import { assertDreamingMemoryDocument } from "../dreaming/memoryReplyGuard";
import { decodeDreamingJson } from "../dreaming/responseJson";

export type DreamingMemoryStage = "field_guide" | "viewer_notes";
export type DreamingSettlementMode = "apply" | "preserve_exhausted";

export type { DreamingSettlementResult } from "../dreaming/run";

export interface DreamingMemoryBases {
  guideId: string | null;
  notesId: string | null;
  guideCapacity: 512 | 1024 | 2048 | 4096 | 8192;
  notesCapacity: 512 | 1024 | 2048 | 4096 | 8192;
}

export interface DreamingSettlementPlan {
  stage: DreamingMemoryStage;
  expectedGuideId: string | null;
  expectedNotesId: string | null;
  capacity: number;
  content: string | null;
  contentSha256: string | null;
  estimatedTokens: number;
  changeSummary: string;
  contractSha256: string;
  responseSha256: string | null;
  mode: DreamingSettlementMode;
  slot: 0 | 1;
}

export interface DreamingMemoryStore {
  result(scope: DreamingScope, id: string, stage: DreamingMemoryStage): Promise<DreamingSettlementResult | null>;
  bases(run: DreamingRun): Promise<DreamingMemoryBases>;
  settle(run: DreamingRun, plan: DreamingSettlementPlan): Promise<DreamingSettlementResult>;
}

export function dreamingGuideLanguage(run: DreamingRun): "pl" | "en" {
  return run.snapshot.fieldGuideLanguage ?? run.snapshot.language;
}

export async function planDreamingSettlement(
  store: DreamingMemoryStore, run: DreamingRun, stage: DreamingMemoryStage, mode: DreamingSettlementMode,
): Promise<DreamingSettlementPlan> {
  const attempt = run.attempts.filter(attempt => attempt.operation === stage && attempt.turn === 0).at(-1);
  const outcome = attempt?.outcome;
  const receipt = outcome?.kind === "response_received" ? outcome.receipt : null;
  if (!attempt?.contractSha256 || (mode === "apply"
    ? outcome?.kind !== "response_received" || outcome.validation?.kind !== "accepted"
    : attempt.slot !== 1 || !(outcome?.kind === "failed" || (outcome?.kind === "response_received" && outcome.validation?.kind === "rejected")))) {
    throw new Error("Dreaming memory requires an accepted response or a confirmed exhausted repair.");
  }
  const guideResult = stage === "viewer_notes" ? await store.result(run.scope, run.id, "field_guide") : null;
  if (stage === "viewer_notes" && (!guideResult || guideResult.status === "conflict" || !attempt.guideDependency
    || attempt.guideDependency.versionId !== guideResult.versionId)) {
    throw new Error("Viewer Notes require the settled Field Guide.");
  }
  const expectedGuideId = guideResult ? guideResult.versionId : run.snapshot.fieldGuideVersionId;
  const expectedNotesId = run.snapshot.viewerNotesVersionId;
  const bases = await store.bases(run);
  const frozen = run.snapshot.preparation?.memory;
  const guideCapacity = frozen?.fieldGuide.capacityTokens ?? bases.guideCapacity;
  const notesCapacity = frozen?.viewerNotes.capacityTokens ?? bases.notesCapacity;
  const capacity = stage === "field_guide" ? guideCapacity : notesCapacity;

  if (mode === "preserve_exhausted") {
    return {
      stage, expectedGuideId, expectedNotesId, capacity, mode, content: null, contentSha256: null, estimatedTokens: 0,
      changeSummary: "Preserved after an exhausted repair.", contractSha256: attempt.contractSha256,
      responseSha256: receipt ? await sha256Text(receipt.text) : null, slot: attempt.slot,
    };
  }
  if (!receipt) throw new Error("Dreaming memory response is missing.");

  const { json, value } = decodeDreamingJson(receipt.text);
  assertDreamingMemoryDocument(run, stage, value, run.snapshot.sources.map(source => source.sessionId));
  let content: string | null;
  let estimatedTokens: number;
  let changeSummary: string;
  if (stage === "field_guide") {
    const proposal = parseFieldGuideUpdate(json, { preserveDocumentWhitespace: true });
    content = proposal.decision === "UPDATE" ? proposal.fieldGuide : null;
    changeSummary = proposal.changeSummary;
    if (content !== null) validateFieldGuideUpdateContent(content, guideCapacity);
    estimatedTokens = content === null ? 0 : estimateFieldGuideTokens(content);
  } else {
    const proposal = parseViewerNoteReflection(json, { preserveDocumentWhitespace: true });
    content = proposal.decision === "UPDATE" ? proposal.notes ?? null : null;
    changeSummary = proposal.changeSummary;
    if (content !== null) validateViewerNoteContent(content, notesCapacity);
    estimatedTokens = content === null ? 0 : estimateViewerNoteTokens(content);
  }

  return {
    stage, expectedGuideId, expectedNotesId, capacity, content, mode,
    contentSha256: content === null ? null : await sha256Text(content),
    changeSummary, estimatedTokens, contractSha256: receipt.contractSha256,
    responseSha256: await sha256Text(receipt.text), slot: attempt.slot,
  };
}
