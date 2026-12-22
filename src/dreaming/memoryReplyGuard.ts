import { repairEnvelope } from "../aiCenter/documentDiagnostics";
import { sourceTable, expand } from "./sourceLabels";
import { validateFieldGuideUpdateContent, FieldGuideCapacityError, validateViewerNoteContent, ViewerNoteCapacityError } from "../aiCenter/memoryValidation";
import { decodeDreamingJson } from "./responseJson";
import type { DreamingRun } from "./run";
import type { DreamingMemoryStage } from "../storage/dreamingSettlement";

/** A narrow recovery hint, not an accepted alternate response schema. */
export function memoryRepairCandidate(run: DreamingRun, stage: DreamingMemoryStage, reviewed: readonly string[]) {
  const field = stage === "field_guide" ? "fieldGuide" : "notes";
  const first = run.attempts.find(attempt => attempt.operation === stage && attempt.turn === 0 && attempt.slot === 0);
  const outcome = first?.outcome;
  if (outcome?.kind !== "response_received" || outcome.validation?.kind !== "rejected" || outcome.validation.reason !== "invalid_schema") return undefined;
  try {
    const table = sourceTable(run);
    const value = expand(decodeDreamingJson(table ? repairEnvelope(outcome.receipt.text) : outcome.receipt.text).value, table);
    // Recognize the observed five-field reply, with a single-line description and a multiline document.
    // Never silently promote an arbitrary alias or relax the four-field response contract.
    if (Object.keys(value).length !== 5 || value.decision !== "UPDATE"
      || typeof value[field] !== "string" || !(value[field] as string).trim() || /[\r\n]/.test(value[field] as string)
      || typeof value.content !== "string" || !value.content.trim() || !/[\r\n]/.test(value.content)
      || value.content.length <= (value[field] as string).length
      || typeof value.changeSummary !== "string" || !value.changeSummary.trim() || value.changeSummary.length > 2048
      || !Array.isArray(value.sourceIds) || !value.sourceIds.length
      || value.sourceIds.some(id => typeof id !== "string" || !reviewed.includes(id))
      || new Set(value.sourceIds).size !== value.sourceIds.length) return undefined;
    const memory = run.snapshot.preparation?.memory;
    if (!memory) return undefined;
    let repair: "copy" | "capacity" | "schema" = "copy";
    let diagnostic: string | undefined;
    try {
      if (stage === "field_guide") validateFieldGuideUpdateContent(value.content, memory.fieldGuide.capacityTokens);
      else validateViewerNoteContent(value.content, memory.viewerNotes.capacityTokens);
    }
    catch (error) {
      diagnostic = error instanceof Error ? error.message : String(error);
      repair = (error instanceof ViewerNoteCapacityError || error instanceof FieldGuideCapacityError) ? "capacity" : "schema";
    }
    return { document: value.content, description: value[field] as string, changeSummary: value.changeSummary, sourceIds: value.sourceIds as string[], repair, diagnostic };
  } catch { return undefined; }
}

/** Check both before accepting a receipt and before activating a memory version. */
export function assertDreamingMemoryDocument(run: DreamingRun, stage: DreamingMemoryStage, value: Record<string, unknown>, reviewed: readonly string[]) {
  const field = stage === "field_guide" ? "fieldGuide" : "notes";
  const name = stage === "field_guide" ? "Field Guide" : "Viewer Notes";
  const candidate = memoryRepairCandidate(run, stage, reviewed);
  if (value.decision === "UPDATE" && typeof value[field] === "string") {
    const document = (value[field] as string).trim();
    const summary = typeof value.changeSummary === "string" ? value.changeSummary.trim() : "";
    if ((summary && document === summary) || (candidate && [candidate.description.trim(), candidate.changeSummary.trim()].includes(document))) {
      throw new Error(`${name}: ${field} must contain the complete document, not its change description.`);
    }
  }
  // Format-only repair must not discard a valid recoverable document or its citations.
  // Capacity repair remains a substantive choice and can shorten the document or select NO_CHANGE.
  if (candidate?.repair === "copy" && (value.decision !== "UPDATE" || value[field] !== candidate.document
    || !Array.isArray(value.sourceIds) || value.sourceIds.length !== candidate.sourceIds.length
    || candidate.sourceIds.some(id => !(value.sourceIds as unknown[]).includes(id)))) {
    throw new Error(`${name}: schema repair must retain the full original document and source citations.`);
  }
}
