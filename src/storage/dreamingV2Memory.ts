import type { DreamingV2DeferredChange, DreamingV2MemoryStage, DreamingV2PromotionIntent } from "../dreaming/v2Consolidation";
import { dreamingEvidenceHistoryHead } from "../dreaming/v2EvidenceHistory";
import type { DreamingV2Run } from "../dreaming/v2StorageContract";
import type { DreamingV2SettlementRow } from "./dreamingV2";

export interface DreamingV2MemoryResult {
  status: "updated" | "no_change" | "preserved" | "skipped" | "conflict";
  versionId: string | null;
  documentSha256: string;
  promotedKeys: string[];
  blockedPromotionKeys: string[];
  journalSha256: string | null;
  deferred?: DreamingV2DeferredChange[];
  alreadyPresent?: DreamingV2DeferredChange[];
}

export interface DreamingV2MemoryWrite {
  stage: DreamingV2MemoryStage;
  mode: "apply" | "preserve_exhausted" | "skip" | "conflict";
  expectedGuideId: string | null;
  expectedGuideHash: string;
  expectedNotesId: string | null;
  expectedNotesHash: string;
  capacity: number;
  content: string | null;
  canonicalDocument: string | null;
  contentSha256: string | null;
  estimatedTokens: number;
  changeSummary: string;
  sourceIds: string[];
  contractSha256: string | null;
  responseSha256: string | null;
  acceptedSha256: string | null;
  slot: 0 | 1;
  analysisCanonical: string;
  promotions: DreamingV2PromotionIntent[];
  blockedPromotionKeys: string[];
  deferred: DreamingV2DeferredChange[];
  alreadyPresent: DreamingV2DeferredChange[];
  journal: DreamingV2SettlementRow | null;
}

export function expectedV2Memory(run: DreamingV2Run) {
  const guideResult = run.memoryV2?.field_guide;
  const memory = run.snapshot.preparation.memory;
  return {
    expectedGuideId: guideResult ? guideResult.versionId : memory.fieldGuide.versionId,
    expectedGuideHash: guideResult?.documentSha256 ?? memory.fieldGuide.sha256,
    expectedNotesId: memory.viewerNotes.versionId,
    expectedNotesHash: memory.viewerNotes.sha256,
  };
}

export function ownV2MemoryHistory(run: DreamingV2Run, rows: DreamingV2SettlementRow[]) {
  const own = rows.findIndex(row => row.runId === run.id && !row.stage);
  if (own < 0 || !rows.slice(own).every(row => row.runId === run.id)) return false;
  const frozen = run.snapshot.hypothesisEvidence?.history;
  const head = dreamingEvidenceHistoryHead(rows.slice(0, own));
  return !frozen || (head.count === frozen.count && head.lastRunId === frozen.lastRunId && head.lastSha256 === frozen.lastSha256);
}
