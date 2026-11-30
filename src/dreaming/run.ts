export interface DreamingSource {
  sessionId: string;
  eventId: string;
  text: string;
}

export interface DreamingSnapshot {
  version: 1;
  language: "pl" | "en";
  modelRoute: string;
  sources: DreamingSource[];
  fieldGuideVersionId: string | null;
  viewerNotesVersionId: string | null;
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

export type DreamingAttemptOutcome =
  | { kind: "finished"; text: string }
  | { kind: "failed"; reason: "output_limit" | "invalid_output" | "provider_failure" }
  | { kind: "dispatch_unknown" }
  | { kind: "resolved_unknown" };

export interface DreamingAttempt extends DreamingAttemptKey {
  ownerEpoch: number;
  outcome: DreamingAttemptOutcome | null;
}

export interface DreamingRun {
  id: string;
  scope: DreamingScope;
  snapshot: DreamingSnapshot;
  snapshotSha256: string;
  createdAt: string;
  revision: number;
  ownerEpoch: number;
  owner: string | null;
  expiresAt: number;
  phase: "running" | "paused" | "cancelled";
  attempts: DreamingAttempt[];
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

export function sameDreamingTurn(left: DreamingAttemptKey, right: DreamingAttemptKey): boolean {
  return left.operation === right.operation && left.turn === right.turn;
}
