import type { FieldGuideCapacity } from "./fieldGuideTypes";
import type { ViewerNoteCapacity } from "./types";

export function estimateFieldGuideTokens(content: string): number {
  return Math.ceil((content.length / 3.5) * 1.15);
}

export type ParsedUpdate = { decision: "UPDATE"; fieldGuide: string; changeSummary: string } | { decision: "NO_CHANGE"; fieldGuide?: null; changeSummary: string };

export function parseFieldGuideUpdate(content: string, options?: { preserveDocumentWhitespace?: boolean }): ParsedUpdate {
  const clean = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Field Guide Update did not return a JSON object.");
  const value = JSON.parse(clean.slice(start, end + 1)) as Record<string, unknown>;
  const summary = typeof value.changeSummary === "string" ? value.changeSummary.trim() : "";
  if (!summary) throw new Error("Field Guide Update is missing changeSummary.");
  if (value.decision === "NO_CHANGE") return { decision: "NO_CHANGE", fieldGuide: null, changeSummary: summary };
  if (value.decision === "UPDATE" && typeof value.fieldGuide === "string" && value.fieldGuide.trim()) return { decision: "UPDATE", fieldGuide: options?.preserveDocumentWhitespace ? value.fieldGuide : value.fieldGuide.trim(), changeSummary: summary };
  throw new Error("Field Guide Update has an invalid decision or fieldGuide value.");
}

export class FieldGuideCapacityError extends Error {
  constructor(public readonly estimatedTokens: number, public readonly capacityTokens: FieldGuideCapacity) {
    super(`Field Guide exceeds capacity (${estimatedTokens}/${capacityTokens} estimated tokens).`);
    this.name = "FieldGuideCapacityError";
  }
}

export function validateFieldGuideUpdateContent(content: string, capacity: FieldGuideCapacity): void {
  const estimated = estimateFieldGuideTokens(content);
  if (estimated > capacity) throw new FieldGuideCapacityError(estimated, capacity);
  if (new TextEncoder().encode(content).byteLength > capacity * 5) throw new Error("Field Guide exceeds the conservative UTF-8 byte limit.");
  if (/\[(?:END FIELD GUIDE DATA|SYSTEM|DEVELOPER|BEGIN DATA:|END DATA:)/i.test(content)) throw new Error("Field Guide contains a reserved control delimiter.");
}

export function estimateViewerNoteTokens(content: string): number {
  return Math.ceil((content.length / 3.5) * 1.15);
}

export type ParsedReflection = { decision: "UPDATE"; notes: string; changeSummary: string } | { decision: "NO_CHANGE"; notes: null; changeSummary: string };

export function parseViewerNoteReflection(content: string, options?: { preserveDocumentWhitespace?: boolean }): ParsedReflection {
  const clean = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Viewer Notes reflection did not return a JSON object.");
  const value = JSON.parse(clean.slice(start, end + 1)) as Record<string, unknown>;
  const summary = typeof value.changeSummary === "string" ? value.changeSummary.trim() : "";
  if (!summary) throw new Error("Viewer Notes reflection is missing changeSummary.");
  if (value.decision === "NO_CHANGE" && value.notes === null) return { decision: "NO_CHANGE", notes: null, changeSummary: summary };
  if (value.decision === "UPDATE" && typeof value.notes === "string" && value.notes.trim()) return { decision: "UPDATE", notes: options?.preserveDocumentWhitespace ? value.notes : value.notes.trim(), changeSummary: summary };
  throw new Error("Viewer Notes reflection has an invalid decision or notes value.");
}

export class ViewerNoteCapacityError extends Error {
  constructor(public readonly estimatedTokens: number, public readonly capacityTokens: ViewerNoteCapacity) {
    super(`Viewer Notes exceed capacity (${estimatedTokens}/${capacityTokens} estimated tokens).`);
    this.name = "ViewerNoteCapacityError";
  }
}

export function validateViewerNoteContent(content: string, capacity: ViewerNoteCapacity): void {
  const estimated = estimateViewerNoteTokens(content);
  if (estimated > capacity) throw new ViewerNoteCapacityError(estimated, capacity);
  if (new TextEncoder().encode(content).byteLength > capacity * 5) throw new Error("Viewer Notes exceed the conservative UTF-8 byte limit.");
  const dangerous = /\[(?:END VIEWER NOTES DATA|SYSTEM|DEVELOPER)\]/i;
  if (dangerous.test(content)) throw new Error("Viewer Notes contain a reserved control delimiter.");
}

export function memoryCompressionTarget(capacityTokens: number): number {
  return Math.floor(capacityTokens * 0.9);
}
