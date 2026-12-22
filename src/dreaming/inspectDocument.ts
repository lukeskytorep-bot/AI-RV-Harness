import { diagnosticFields, documentIssues, repairEnvelope } from "../aiCenter/documentDiagnostics";
import { decodeDreamingJson } from "./responseJson";
import { assertDreamingMemoryDocument } from "./memoryReplyGuard";
import { expand, sourceTable } from "./sourceLabels";
import type { DreamingRun } from "./run";
import type { DreamingMemoryStage } from "../storage/dreamingSettlement";

export function requireEvidenceShape(stage: DreamingMemoryStage, value: Record<string, unknown>, reviewed: string[]) {
  const field = stage === "field_guide" ? "fieldGuide" : "notes";
  const expected = ["decision", field, "changeSummary", "sourceIds"];
  const keys = Object.keys(value);
  const missing = expected.filter(key => !Object.prototype.hasOwnProperty.call(value, key));
  const extra = keys.filter(key => !expected.includes(key));
  const problems: string[] = [];
  if (missing.length) problems.push(`Missing required fields: ${JSON.stringify(missing)}.`);
  if (extra.length) problems.push(`Unexpected fields: ${JSON.stringify(extra.slice(0, 12).map(key => key.slice(0, 100)))}.`);
  if (value.decision !== "UPDATE" && value.decision !== "NO_CHANGE") problems.push('decision must be "UPDATE" or "NO_CHANGE".');
  if (typeof value.changeSummary !== "string" || !value.changeSummary.trim() || value.changeSummary.length > 2048) {
    problems.push("changeSummary must be a non-empty string of at most 2048 characters.");
  }
  if (value.decision === "UPDATE" && (typeof value[field] !== "string" || !(value[field] as string).trim())) {
    problems.push(`${field} must be the full non-empty replacement document for UPDATE.`);
  }
  if (value.decision === "NO_CHANGE" && value[field] !== null) problems.push(`${field} must be null for NO_CHANGE.`);
  if (!Array.isArray(value.sourceIds)) problems.push("sourceIds must be an array.");
  else {
    const invalid = value.sourceIds.filter(id => typeof id !== "string" || !reviewed.includes(id));
    if (invalid.length) problems.push(`sourceIds contains ${invalid.length} invalid or unreviewed entries: ${JSON.stringify(invalid.slice(0, 6).map(id => typeof id === "string" ? id.slice(0, 100) : `[${typeof id}]`))}; use only IDs from acceptedReview.sourceIds.`);
    if (new Set(value.sourceIds).size !== value.sourceIds.length) problems.push("sourceIds contains duplicates.");
    if (value.decision === "UPDATE" && !value.sourceIds.length) problems.push("UPDATE requires at least one reviewed source ID.");
  }
  if (problems.length) throw new Error(problems.join(" "));
}

export function inspectDocument(run: DreamingRun, stage: DreamingMemoryStage, text: string, reviewed: string[]) {
  const field = stage === "field_guide" ? "fieldGuide" : "notes";
  const memory = run.snapshot.preparation!.memory;
  const limit = (field === "notes" ? memory.viewerNotes : memory.fieldGuide).capacityTokens;
  const issues: string[] = [];
  const normalized = repairEnvelope(text);
  let wire: Record<string, unknown>;
  let syntax = false;
  try { wire = decodeDreamingJson(normalized).value; }
  catch (error) {
    syntax = true;
    issues.push(String(error));
    wire = diagnosticFields(text);
  }
  const value = expand(wire, sourceTable(run));
  try { requireEvidenceShape(stage, value, reviewed); } catch (error) { issues.push(String(error)); }
  try { assertDreamingMemoryDocument(run, stage, value, reviewed); } catch (error) { issues.push(String(error)); }
  const misplaced = typeof value.content === "string" && value.content.length > String(value[field] ?? "").length;
  const body = misplaced ? value.content : value[field];
  const document = typeof body === "string" ? body : "";
  const check = documentIssues(field, document, limit);
  const mixed = issues.length > 0 || check.problems.some(item => item.includes("delimiter"));
  issues.push(...check.problems);
  const detail = [
    ...(normalized !== text ? [run.snapshot.language === "pl" ? "Poprawiono składnię JSON lokalnie." : "JSON punctuation repaired locally."] : []),
    ...issues,
  ].join(" ");
  return { document, value, wire, mixed, detail, syntax, oversized: check.oversized, failed: issues.length > 0 };
}
