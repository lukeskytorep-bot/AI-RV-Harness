import { parseProviderResponseEvidence, type ProviderResponseEvidence } from "../providers/responseEvidence";
import type { DreamingPreparation } from "./preparationContract";

export interface DreamingSource {
  sessionId: string;
  eventId: string;
  text: string;
  sha256?: string;
}

export interface DreamingSnapshot {
  version: 1;
  language: "pl" | "en";
  modelRoute: string;
  sources: DreamingSource[];
  fieldGuideLanguage?: "pl" | "en";
  fieldGuideVersionId: string | null;
  viewerNotesVersionId: string | null;
  preparation?: DreamingPreparation;
}

export interface DreamingScope {
  profileId: string;
  viewerId: string;
}

export type DreamingOperation = "review" | "field_guide" | "viewer_notes";

export interface DreamingAttemptKey {
  operation: DreamingOperation;
  turn: number;
  slot: 0 | 1;
}

export interface DreamingResponseReceipt {
  text: string;
  contractSha256: string;
  responseId?: string;
  inputTokens?: number;
  outputTokens?: number;
  evidence?: ProviderResponseEvidence;
}

export type DreamingResponseValidation =
  | { kind: "accepted" }
  | { kind: "rejected"; reason: "capacity" | "invalid_json" | "invalid_schema" };

export type DreamingAttemptOutcome =
  | { kind: "finished"; text: string }
  | { kind: "response_received"; receipt: DreamingResponseReceipt; validation?: DreamingResponseValidation }
  | { kind: "failed"; reason: "output_limit" | "invalid_output" | "provider_failure"; evidence?: ProviderResponseEvidence }
  | { kind: "dispatch_unknown" }
  | { kind: "resolved_unknown"; decision?: { reason: string; at: string; epoch: number; prior: "reserved" | "dispatch_unknown" } };

export interface DreamingAttempt extends DreamingAttemptKey {
  ownerEpoch: number;
  contractSha256?: string;
  guideDependency?: { versionId: string | null };
  outcome: DreamingAttemptOutcome | null;
}

export interface DreamingSettlementResult {
  status: "updated" | "no_change" | "preserved" | "conflict";
  versionId: string | null;
}

export interface DreamingMemoryConflict {
  stage: "field_guide" | "viewer_notes";
  detectedAt: string;
  changes: Array<{
    field: "guideId" | "notesId" | "guideCapacity" | "notesCapacity";
    expected: string | number | null;
    observed: string | number | null;
  }>;
}

export interface DreamingRun {
  id: string;
  scope: DreamingScope;
  snapshot: DreamingSnapshot;
  snapshotSha256: string;
  /** Contract-2 compatibility may project the snapshot for the mature engine.
   * This optional hash remains the verified immutable SHA actually persisted
   * in dreaming_runs and used by Field Guide/Viewer Notes provenance. */
  persistedSnapshotSha256?: string;
  createdAt: string;
  revision: number;
  ownerEpoch: number;
  owner: string | null;
  expiresAt: number;
  phase: "running" | "paused" | "cancelled";
  attempts: DreamingAttempt[];
  memoryConflict?: DreamingMemoryConflict;
  memorySettlements?: Partial<Record<"field_guide" | "viewer_notes", DreamingSettlementResult>>;
}

export function assertDreamingMemoryConflict(conflict: DreamingMemoryConflict): void {
  const allowed = conflict?.stage === "field_guide" ? ["guideId", "guideCapacity"]
    : conflict?.stage === "viewer_notes" ? ["guideId", "notesId", "notesCapacity"] : [];
  if (!allowed.length || !Number.isFinite(Date.parse(conflict.detectedAt))
    || !Array.isArray(conflict.changes) || !conflict.changes.length
    || new Set(conflict.changes.map(change => change?.field)).size !== conflict.changes.length
    || conflict.changes.some(change => !allowed.includes(change?.field) || change.expected === change.observed
      || [change.expected, change.observed].some(value => change.field.endsWith("Id")
        ? value !== null && (typeof value !== "string" || !value)
        : typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0))) {
    throw new Error("Invalid Dreaming memory conflict.");
  }
}

export interface DreamingLease {
  owner: string;
  epoch: number;
}

export const DREAMING_MAX_REVIEW_TURNS = 4;
const MAX_PAYLOAD_BYTES = 2_000_000;

export function assertDreamingText(value: string) {
  if (typeof value !== "string" || !value.trim() || new TextEncoder().encode(value).length > MAX_PAYLOAD_BYTES) {
    throw new Error("Missing or oversized Dreaming evidence.");
  }
}

export function assertDreamingSnapshot(snapshot: DreamingSnapshot) {
  if (snapshot.version !== 1 || !["pl", "en"].includes(snapshot.language) || !snapshot.modelRoute
    || (snapshot.fieldGuideLanguage !== undefined && !["pl", "en"].includes(snapshot.fieldGuideLanguage))
    || !Array.isArray(snapshot.sources) || snapshot.sources.length === 0 || !snapshot.sources.every(source => source.sessionId && source.eventId)
    || new Set(snapshot.sources.map(source => source.sessionId)).size > 30
    || new Set(snapshot.sources.map(source => source.eventId)).size !== snapshot.sources.length) {
    throw new Error("Invalid Dreaming snapshot.");
  }
  assertDreamingText(JSON.stringify(snapshot));
  snapshot.sources.forEach(source => assertDreamingText(source.text));
}

export function assertDreamingAttemptKey(key: DreamingAttemptKey) {
  if (!["review", "field_guide", "viewer_notes"].includes(key.operation) || ![0, 1].includes(key.slot)
    || !Number.isInteger(key.turn) || key.turn < 0
    || key.turn >= (key.operation === "review" ? DREAMING_MAX_REVIEW_TURNS : 1)) {
    throw new Error("Dreaming generation allowance exceeded.");
  }
}

export function sameDreamingTurn(left: { operation: string; turn: number }, right: { operation: string; turn: number }): boolean {
  return left.operation === right.operation && left.turn === right.turn;
}

export function mayRetryDreamingAttempt(outcome: DreamingAttemptOutcome | null): boolean {
  return outcome?.kind === "failed" || outcome?.kind === "resolved_unknown"
    || (outcome?.kind === "response_received" && outcome.validation?.kind === "rejected");
}

export function assertDreamingReceipt(receipt: DreamingResponseReceipt): void {
  assertDreamingText(receipt.text);
  if (!/^[a-f0-9]{64}$/.test(receipt.contractSha256)
    || (receipt.evidence !== undefined && !parseProviderResponseEvidence(receipt.evidence))
    || (receipt.responseId !== undefined && (typeof receipt.responseId !== "string" || receipt.responseId.length > 512))
    || [receipt.inputTokens, receipt.outputTokens].some(tokens => tokens !== undefined && (!Number.isSafeInteger(tokens) || tokens < 0))) {
    throw new Error("Invalid Dreaming response receipt.");
  }
}

export function assertDreamingOutcome(outcome: DreamingAttemptOutcome | null): void {
  if (outcome === null) return;
  switch (outcome?.kind) {
    case "finished":
      assertDreamingText(outcome.text);
      return;
    case "response_received":
      assertDreamingReceipt(outcome.receipt);
      if (outcome.validation === undefined || outcome.validation?.kind === "accepted"
        || (outcome.validation?.kind === "rejected" && ["capacity", "invalid_json", "invalid_schema"].includes(outcome.validation.reason))) return;
      break;
    case "failed":
      if (["output_limit", "invalid_output", "provider_failure"].includes(outcome.reason)
      && (outcome.evidence === undefined || parseProviderResponseEvidence(outcome.evidence))) return;
      break;
    case "dispatch_unknown":
      return;
    case "resolved_unknown":
      if (outcome.decision === undefined || (typeof outcome.decision?.reason === "string" && outcome.decision.reason.trim()
        && ["reserved", "dispatch_unknown"].includes(outcome.decision.prior)
        && outcome.decision.reason.length <= 2048 && Number.isFinite(Date.parse(outcome.decision.at))
        && Number.isSafeInteger(outcome.decision.epoch) && outcome.decision.epoch > 0)) return;
  }
  throw new Error("Invalid Dreaming attempt outcome.");
}

type DreamingStoredAttempt = Omit<DreamingAttempt, "operation"> & { operation: string };

export function assertDreamingAttemptTransition(previous: DreamingStoredAttempt[], next: DreamingStoredAttempt[]): void {
  if (next.length < previous.length || next.length > previous.length + 1
    || (next.length > previous.length && next.at(-1)?.outcome !== null)) {
    throw new Error("Dreaming reservations are append-only.");
  }
  for (const [index, before] of previous.entries()) {
    const after = next[index];
    if (!sameDreamingTurn(before, after) || before.slot !== after.slot || before.ownerEpoch !== after.ownerEpoch
      || before.contractSha256 !== after.contractSha256
      || JSON.stringify(before.guideDependency) !== JSON.stringify(after.guideDependency)) {
      throw new Error("Dreaming attempt identity cannot change.");
    }
    if (JSON.stringify(before.outcome) === JSON.stringify(after.outcome)) continue;
    if (before.outcome === null && after.outcome !== null) continue;
    if (before.outcome?.kind === "dispatch_unknown" && after.outcome?.kind === "resolved_unknown") continue;
    if (before.outcome?.kind === "response_received" && !before.outcome.validation
      && after.outcome?.kind === "response_received" && after.outcome.validation
      && JSON.stringify(before.outcome.receipt) === JSON.stringify(after.outcome.receipt)) continue;
    throw new Error("Dreaming attempt outcome cannot be replaced.");
  }
}
