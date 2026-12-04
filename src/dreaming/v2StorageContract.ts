import { sha256Text } from "../application/sha256";
import { estimateProviderInputTokens } from "../providers/inputTokenEstimate";
import type { DreamingPreparation, DreamingPathBudget } from "./preparationContract";
import {
  assertDreamingOutcome, assertDreamingSnapshot, assertDreamingText, mayRetryDreamingAttempt,
  type DreamingAttempt, type DreamingAttemptOutcome, type DreamingResponseValidation, type DreamingResponseReceipt, type DreamingOperation, type DreamingRun, type DreamingScope, type DreamingSnapshot,
} from "./run";

export const DREAMING_V2_LIMITS = { slots: 16, active: 32, catalogTokens: 8192, candidates: 8, terminalIndex: 16,
  reflectionTokens: 4096, reconsiderationTokens: 8192, outputTokens: [32768, 49152] } as const;

export type DreamingV2Operation = DreamingOperation | "reflection" | "reconsideration";
export type DreamingV2Attempt = Omit<DreamingAttempt, "operation" | "outcome"> & {
  operation: DreamingV2Operation;
  outcome: Exclude<DreamingAttemptOutcome, { kind: "response_received" | "finished" }> | {
    kind: "response_received";
    receipt: DreamingResponseReceipt & { rawSha256: string };
    validation?: DreamingResponseValidation & { acceptedSha256?: string };
  } | null;
};

export interface HypothesisScope extends DreamingScope {
  modelRoute: string;
  language: "pl" | "en";
}

export interface HypothesisRevision {
  id: string;
  revision: number;
  relatedHypothesisId?: string;
  title: string;
  statement: string;
  scopeOfClaim: string;
  nextCheck: string;
  reason: string;
  lifecycle: "open" | "rejected" | "archived" | "promoted";
  assessment: "new" | "unchanged" | "strengthened" | "weakened" | "mixed" | "insufficient_evidence";
}

export interface HypothesisEvidence {
  hypothesisId: string;
  sessionId: string;
  eventId: string;
  sourceSha256: string;
  stance: "support" | "contradict" | "ambiguous";
  reason: string;
}

export interface HypothesisCatalog {
  revision: number;
  sha256: string;
  active: HypothesisRevision[];
  terminal: Array<Pick<HypothesisRevision, "id" | "revision" | "title" | "lifecycle">>;
}

export interface HypothesisSettlement {
  receiptSha256: string;
  planSha256: string;
  revisions: HypothesisRevision[];
  evidence: HypothesisEvidence[];
}

export interface DreamingV2PathBudget extends Omit<DreamingPathBudget, "operation"> {
  operation: DreamingV2Operation;
  phasePath?: string;
  requestBytes?: number;
  replayUnits?: number;
  refusal?: "capacity" | "transport";
}

export interface DreamingV2Snapshot extends Omit<DreamingSnapshot, "version" | "preparation"> {
  version: 2;
  preparation: Omit<DreamingPreparation, "version" | "resources"> & {
    version: 2;
    reflectionProtocol: 2;
    reconsiderationProtocol: 2;
    resources: Omit<DreamingPreparation["resources"], "reviewProtocol" | "budgets"> & {
      reviewProtocol: 1;
      preparationProtocol?: 1;
      budgets: DreamingV2PathBudget[];
    };
  };
  hypotheses: HypothesisCatalog;
}

export interface DreamingV2Run extends Omit<DreamingRun, "snapshot" | "attempts"> {
  snapshot: DreamingV2Snapshot;
  attempts: DreamingV2Attempt[];
  settlementSha256?: string;
}

export function isDreamingHash(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function unicode(value: string) {
  if (/[\uD800-\uDFFF]/u.test(value)) throw new Error("Unpaired surrogate in Dreaming V2 JSON.");
  return JSON.stringify(value);
}

/** Emit sorted keys directly. JSON.stringify would reorder integer-index keys. */
export function canonicalDreamingJson(value: unknown): string {
  if (value === null || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "string") return unicode(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${Array.from(value, canonicalDreamingJson).join(",")}]`;
  if (typeof value === "object" && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map(key => `${unicode(key)}:${canonicalDreamingJson(object[key])}`).join(",")}}`;
  }
  throw new Error("Invalid Dreaming V2 JSON value.");
}

export function readCanonicalDreamingJson<T>(text: string): T {
  assertDreamingText(text);
  const decoded: unknown = JSON.parse(text);
  if (canonicalDreamingJson(decoded) !== text) throw new Error("Noncanonical Dreaming V2 JSON.");
  return decoded as T;
}

export function hypothesisScope(run: DreamingV2Run): HypothesisScope {
  return { ...run.scope, modelRoute: run.snapshot.modelRoute, language: run.snapshot.language };
}

function boundedText(value: unknown, maximum: number) {
  return typeof value === "string" && Boolean(value.trim()) && !/[\uD800-\uDFFF]/u.test(value) && Array.from(value).length <= maximum;
}

export function assertHypothesisRevision(item: HypothesisRevision) {
  if (!boundedText(item?.id, 200) || !Number.isSafeInteger(item.revision) || item.revision < 1
    || (item.relatedHypothesisId !== undefined && !boundedText(item.relatedHypothesisId, 200))
    || !boundedText(item.title, 120) || !boundedText(item.statement, 1000)
    || !boundedText(item.scopeOfClaim, 400) || !boundedText(item.nextCheck, 600) || !boundedText(item.reason, 800)
    || !["open", "rejected", "archived", "promoted"].includes(item.lifecycle)
    || !["new", "unchanged", "strengthened", "weakened", "mixed", "insufficient_evidence"].includes(item.assessment)
    || Object.keys(item).some(key => !["id", "revision", "relatedHypothesisId", "title", "statement", "scopeOfClaim",
      "nextCheck", "reason", "lifecycle", "assessment"].includes(key))) throw new Error("Invalid Dreaming hypothesis revision.");
}

export async function makeHypothesisCatalog(revision: number, active: HypothesisRevision[], terminal: HypothesisCatalog["terminal"]): Promise<HypothesisCatalog> {
  const payload = { active, terminal };
  const encoded = canonicalDreamingJson(payload);
  if (active.length > DREAMING_V2_LIMITS.active
    || terminal.length > DREAMING_V2_LIMITS.terminalIndex
    || estimateProviderInputTokens([{ role: "user", content: encoded }]).estimatedInputTokens > DREAMING_V2_LIMITS.catalogTokens) {
    throw new Error("Dreaming hypothesis catalog exceeds its capacity.");
  }
  return { revision, sha256: await sha256Text(encoded), ...payload };
}

export async function assertDreamingV2Snapshot(snapshot: DreamingV2Snapshot) {
  if (snapshot?.version !== 2 || snapshot.preparation?.version !== 2
    || snapshot.preparation.resources?.reviewProtocol !== 1 || snapshot.preparation.reflectionProtocol !== 2
    || snapshot.preparation.reconsiderationProtocol !== 2 || snapshot.preparation.resources.maxDispatches !== DREAMING_V2_LIMITS.slots
    || snapshot.preparation.resources.slotsPerOperation !== 2 || !snapshot.fieldGuideLanguage) {
    throw new Error("Invalid Dreaming V2 snapshot.");
  }
  const { preparation, hypotheses, ...sourceSnapshot } = snapshot;
  assertDreamingSnapshot({ ...sourceSnapshot, version: 1 });
  const { active, terminal, revision } = hypotheses;
  if (!Number.isSafeInteger(revision) || revision < 0 || !Array.isArray(active) || !Array.isArray(terminal)
    || (revision === 0 && (active.length || terminal.length))
    || active.some(item => item.lifecycle !== "open")
    || terminal.some(item => !boundedText(item.id, 200) || !boundedText(item.title, 120)
      || !Number.isSafeInteger(item.revision) || item.revision < 1 || !["archived", "rejected", "promoted"].includes(item.lifecycle))
    || new Set([...active, ...terminal].map(item => item.id)).size !== active.length + terminal.length) {
    throw new Error("Invalid frozen Dreaming hypothesis catalog.");
  }
  active.forEach(assertHypothesisRevision);
  const catalog = await makeHypothesisCatalog(revision, active, terminal);
  if (canonicalDreamingJson(catalog) !== canonicalDreamingJson(hypotheses)) throw new Error("Invalid Dreaming catalog hash.");
  if (preparation.memory.fieldGuide.versionId !== snapshot.fieldGuideVersionId
    || preparation.memory.viewerNotes.versionId !== snapshot.viewerNotesVersionId
    || preparation.memory.guideBases[snapshot.fieldGuideLanguage] !== snapshot.fieldGuideVersionId) {
    throw new Error("Invalid Dreaming V2 document binding.");
  }
  const documents = [preparation.memory.fieldGuide, preparation.memory.viewerNotes, preparation.lexicon];
  for (const { content, sha256 } of documents) {
    if (typeof content !== "string" || await sha256Text(content) !== sha256) throw new Error("Invalid prepared Dreaming document.");
  }
  for (const source of snapshot.sources) {
    if (await sha256Text(source.text) !== source.sha256) throw new Error("Invalid Dreaming source hash.");
  }
  assertDreamingText(canonicalDreamingJson(snapshot));
}

export async function assertDreamingV2Ledger(attempts: DreamingV2Attempt[], epoch: number) {
  if (!Array.isArray(attempts) || attempts.length > DREAMING_V2_LIMITS.slots) throw new Error("Dreaming slot limit exceeded.");
  const keys = new Map<string, DreamingV2Attempt>();
  for (const [index, attempt] of attempts.entries()) {
    const { operation, turn, slot, ownerEpoch, outcome } = attempt;
    const key = `${operation}:${turn}:${slot}`;
    const first = keys.get(`${operation}:${turn}:0`);
    if (!["review", "reflection", "reconsideration", "field_guide", "viewer_notes"].includes(operation)
      || ![0, 1].includes(slot) || !Number.isInteger(turn) || turn < 0 || turn >= (operation === "review" ? 4 : 1)
      || keys.has(key) || (slot === 1 && (!first || !mayRetryDreamingAttempt(first.outcome)))
      || !Number.isSafeInteger(ownerEpoch) || ownerEpoch < 1 || ownerEpoch > epoch || !isDreamingHash(attempt.contractSha256)
      || (outcome !== null && !["failed", "dispatch_unknown", "resolved_unknown", "response_received"].includes(outcome?.kind))
      || (index < attempts.length - 1 && (!outcome || outcome.kind === "dispatch_unknown"
        || (outcome.kind === "response_received" && !outcome.validation)))) {
      throw new Error("Invalid Dreaming V2 attempt ledger.");
    }
    assertDreamingOutcome(outcome);
    if (outcome?.kind === "response_received") {
      if (/[\uD800-\uDFFF]/u.test(outcome.receipt.text) || outcome.receipt.contractSha256 !== attempt.contractSha256 || await sha256Text(outcome.receipt.text) !== outcome.receipt.rawSha256
        || (outcome.validation?.kind === "accepted" ? !isDreamingHash(outcome.validation.acceptedSha256) : outcome.validation?.acceptedSha256 !== undefined)) {
        throw new Error("Invalid Dreaming V2 receipt binding.");
      }
    }
    keys.set(key, attempt);
  }
}

export function assertHypothesisEvidence(item: HypothesisEvidence, run: DreamingV2Run, ids: Set<string>) {
  if (!ids.has(item?.hypothesisId) || !boundedText(item.reason, 400)
    || !["support", "contradict", "ambiguous"].includes(item.stance)
    || !run.snapshot.sources.some(source => source.sessionId === item.sessionId && source.eventId === item.eventId
      && source.sha256 === item.sourceSha256)
    || !boundedText(item.sessionId, 200) || !boundedText(item.eventId, 200)
    || Object.keys(item).length !== 6) throw new Error("Invalid Dreaming hypothesis evidence.");
}
