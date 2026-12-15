import { assertDispatchDiagnostic, type DispatchDiagnostic } from "./v2Diagnostic";
import type { DreamingV2MemoryResult } from "../storage/dreamingV2Memory";
import type { DreamingEvidenceContext } from "./v2EvidenceHistory";
import { DreamingCapacityError, DREAMING_V2_DIAGNOSTIC_UNITS } from "./v2Diagnostics";
import { decodeDreamingV2MemoryJson, decodeDreamingV2Json, decodeDreamingV2AnalysisJson, decodeDreamingV2ReviewJson, decodeDreamingV2FragmentDocumentJson, type DreamingV2JsonOperation } from "./v2Json";
import { verifyDreamingV2AliasMap, type DreamingV2AliasMap } from "./v2Aliases";
import { sha256Text } from "../application/sha256";
import { estimateProviderInputTokens } from "../providers/inputTokenEstimate";
import type { DreamingPreparation, DreamingPathBudget } from "./preparationContract";
import {
  assertDreamingOutcome, assertDreamingSnapshot, assertDreamingText, mayRetryDreamingAttempt,
  type DreamingAttempt, type DreamingAttemptOutcome, type DreamingResponseValidation, type DreamingResponseReceipt, type DreamingOperation, type DreamingRun, type DreamingScope, type DreamingSnapshot,
} from "./run";

export const DREAMING_V2_LIMITS = { slots: 16, active: 32, catalogTokens: 8192, durableCatalogTokens: 65536, candidates: 8, terminalIndex: 16,
  reflectionTokens: 4096, reconsiderationTokens: 8192, outputTokens: [32768, 49152] } as const;

export const DREAMING_V2_LEGACY_RESULT_LIMITS = { reviewTokens: 2048, reflectionTokens: 4096, reconsiderationTokens: 8192 } as const;
export const DREAMING_V2_TARGET_RESULT_LIMITS = { reviewTokens: 4096, reflectionTokens: 8192, reconsiderationTokens: 12288 } as const;

export const DREAMING_V2_EXECUTION_PROTOCOL = 1;
export const DREAMING_V2_REFLECTION_PROTOCOL = 3;
export const DREAMING_V2_RECONSIDERATION_PROTOCOL = 3;
export const DREAMING_V2_CONSOLIDATION_PROTOCOL = 3;
export const DREAMING_V2_PROMPT_CONTRACT_VERSION = 4;
export const DREAMING_V2_VALIDATOR_VERSION = 3;
export const DREAMING_V2_DECISION_PLAN_VERSION = 2;
export const DREAMING_V2_FRAGMENT_MAP_VERSION = 2;
export const DREAMING_V2_EXPORT_FORMAT_VERSION = 4;
export { DREAMING_V2_DIAGNOSTIC_UNITS } from "./v2Diagnostics";

export interface DreamingV2BudgetProfile {
  version: 1;
  estimatorVersion: "conservative-char-v1";
  reviewTokens: number;
  reflectionTokens: number;
  reconsiderationTokens: number;
  viewTokens: number;
  calibrated: boolean;
}

export interface DreamingV2HypothesisView {
  version: 1;
  detailedIds: string[];
  omittedIds: string[];
  viewTokens: number;
  limitTokens: number;
}

export interface DreamingV2Normalization {
  version: 1;
  operations: DreamingV2JsonOperation[];
  rawSha256: string;
  canonicalSha256: string;
}

export type DreamingV2Validation =
  | {
    kind: "accepted";
    acceptedSha256: string;
    normalization?: DreamingV2Normalization;
    repair?: { firstRawSha256: string; refs: number[] };
    omittedCandidates?: Array<{ key: string; reason: string }>;
  }
  | (Extract<DreamingResponseValidation, { kind: "rejected" }> & { diagnostic?: string });

export type DreamingV2Operation = DreamingOperation | "reflection" | "reconsideration";
export type DreamingV2Attempt = Omit<DreamingAttempt, "operation" | "outcome" | "guideDependency"> & {
  operation: DreamingV2Operation;
  guideDependency?: { versionId: string | null; sha256: string };
  outcome: (Exclude<DreamingAttemptOutcome, { kind: "response_received" | "finished" }> | {
    kind: "response_received";
    receipt: DreamingResponseReceipt & { rawSha256: string };
    validation?: DreamingV2Validation;
  }) & { diagnostic?: DispatchDiagnostic } | null;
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
  reasonSource?: "model_decision" | "hypothesis_basis" | "system_action";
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
  binding?: {
    analysisCanonicalSha256: string;
    decisionPlanSha256: string;
    planVersion: 2;
    validatorVersion: 2;
  };
}

export function dreamingSettlementDigestPayload(plan: Pick<HypothesisSettlement, "evidence" | "revisions" | "binding">) {
  return plan.binding ? { evidence: plan.evidence, revisions: plan.revisions, binding: plan.binding }
    : { evidence: plan.evidence, revisions: plan.revisions };
}

export interface DreamingV2PathBudget extends Omit<DreamingPathBudget, "operation"> {
  operation: DreamingV2Operation;
  phasePath?: string;
  requestBytes?: number;
  replayUnits?: number;
  refusal?: "capacity" | "transport";
  /** Frozen version of the Custom OpenAI capacity policy. Absent for legacy runs. */
  capacityPolicy?: "custom_advisory_v1";
}

export interface DreamingV2Snapshot extends Omit<DreamingSnapshot, "version" | "preparation"> {
  version: 2;
  preparation: Omit<DreamingPreparation, "version" | "resources"> & {
    version: 2;
    reflectionProtocol: 2 | 3;
    reconsiderationProtocol: 2 | 3;
    resources: Omit<DreamingPreparation["resources"], "reviewProtocol" | "budgets"> & {
      reviewProtocol: 1;
      preparationProtocol?: 1;
      executionProtocol?: 1;
      consolidationProtocol?: 1 | 2 | 3;
      /** Prompt contract; absent in historical frozen snapshots. */
      promptContractVersion?: 2 | 3 | 4;
      /** Frozen validation and materialization contracts for new runs. */
      validatorVersion?: 1 | 2 | 3;
      decisionPlanVersion?: 1 | 2;
      fragmentMapVersion?: 1 | 2;
      fragmentMaps?: {
        field_guide: Array<{ id: string; start: number; end: number; sha256: string; kind: "heading" | "list_item" | "paragraph" | "code"; oversized?: boolean }>;
        viewer_notes: Array<{ id: string; start: number; end: number; sha256: string; kind: "heading" | "list_item" | "paragraph" | "code"; oversized?: boolean }>;
      };
      normalizerVersion?: 1;
      /** FIX5 evidence grouping; absent preserves the historical normalization path exactly. */
      evidenceMergeVersion?: 1;
      exportFormatVersion?: 2 | 3 | 4;
      /** New Custom provider output ceiling; absent in historical frozen snapshots. */
      customCapacityPolicyVersion?: 1;
      /** FIX7-F frozen short alias map for sessions, events and hypotheses. */
      aliasMapVersion?: 1;
      aliasMap?: DreamingV2AliasMap;
      /** FIX7-I frozen calibrated result budgets for this run. */
      budgetProfile?: DreamingV2BudgetProfile;
      /** FIX7-H frozen prompt view of the hypothesis catalog. */
      hypothesisView?: DreamingV2HypothesisView;
      budgets: DreamingV2PathBudget[];
    };
  };
  hypotheses: HypothesisCatalog;
  hypothesisEvidence?: DreamingEvidenceContext;
}

export function dreamingV2ResultLimits(snapshot: Pick<DreamingV2Snapshot, "preparation">) {
  const profile = snapshot?.preparation?.resources?.budgetProfile;
  if (profile) {
    return {
      reviewTokens: profile.reviewTokens,
      reflectionTokens: profile.reflectionTokens,
      reconsiderationTokens: profile.reconsiderationTokens,
    };
  }
  return DREAMING_V2_LEGACY_RESULT_LIMITS;
}

export interface DreamingV2Run extends Omit<DreamingRun, "snapshot" | "attempts"> {
  snapshot: DreamingV2Snapshot;
  attempts: DreamingV2Attempt[];
  settlementSha256?: string;
  memoryV2?: Partial<Record<"field_guide" | "viewer_notes", DreamingV2MemoryResult>>;
  preflightRefusal?: "complete_reply_exceeds_budget" | "payload_exceeds_budget";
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
    || (item.reasonSource !== undefined && !["model_decision", "hypothesis_basis", "system_action"].includes(item.reasonSource))
    || !["open", "rejected", "archived", "promoted"].includes(item.lifecycle)
    || !["new", "unchanged", "strengthened", "weakened", "mixed", "insufficient_evidence"].includes(item.assessment)
    || Object.keys(item).some(key => !["id", "revision", "relatedHypothesisId", "title", "statement", "scopeOfClaim",
      "nextCheck", "reason", "reasonSource", "lifecycle", "assessment"].includes(key))) throw new Error("Invalid Dreaming hypothesis revision.");
}

export async function makeHypothesisCatalog(
  revision: number,
  active: HypothesisRevision[],
  terminal: HypothesisCatalog["terminal"],
  options?: { maxCatalogTokens?: number },
): Promise<HypothesisCatalog> {
  const payload = { active, terminal };
  const encoded = canonicalDreamingJson(payload);
  const tokens = estimateProviderInputTokens([{ role: "user", content: encoded }]).estimatedInputTokens;
  const tokenLimit = options?.maxCatalogTokens ?? DREAMING_V2_LIMITS.durableCatalogTokens;
  if (active.length > DREAMING_V2_LIMITS.active || terminal.length > DREAMING_V2_LIMITS.terminalIndex
    || tokens > tokenLimit) {
    throw new DreamingCapacityError([
      { name: "active", measured: active.length, limit: DREAMING_V2_LIMITS.active },
      { name: "catalog", measured: tokens, limit: tokenLimit },
      ...(terminal.length > DREAMING_V2_LIMITS.terminalIndex
        ? [{ name: "terminal" as const, measured: terminal.length, limit: DREAMING_V2_LIMITS.terminalIndex }] : []),
    ]);
  }
  return { revision, sha256: await sha256Text(encoded), ...payload };
}

export async function applyHypothesisRevisions(
  catalog: HypothesisCatalog,
  items: HypothesisRevision[],
  promotionOnly = false,
  options?: { maxCatalogTokens?: number },
) {
  const active = new Map(catalog.active.map(item => [item.id, item]));
  const terminal = [...catalog.terminal];
  const known = new Set([...active.keys(), ...terminal.map(item => item.id)]);
  const ids = new Set<string>();
  let created = 0;
  for (const item of items) {
    assertHypothesisRevision(item);
    const previous = active.get(item.id);
    if (ids.has(item.id) || (promotionOnly
      ? !previous || item.lifecycle !== "promoted" || canonicalDreamingJson({ ...previous, revision: item.revision, lifecycle: "promoted" }) !== canonicalDreamingJson(item)
      : item.lifecycle === "promoted") || (known.has(item.id) && !previous)
      || item.revision !== (previous?.revision ?? 0) + 1
      || (previous ? previous.relatedHypothesisId !== item.relatedHypothesisId
        : item.relatedHypothesisId !== undefined && !known.has(item.relatedHypothesisId))) {
      throw new Error("Invalid Dreaming hypothesis transition.");
    }
    ids.add(item.id);
    if (!previous) created++;
    if (created > DREAMING_V2_LIMITS.candidates) throw new Error("Too many new Dreaming hypotheses.");
    if (item.lifecycle === "open") active.set(item.id, item);
    else {
      active.delete(item.id);
      terminal.unshift({ id: item.id, revision: item.revision, title: item.title, lifecycle: item.lifecycle });
    }
  }
  return makeHypothesisCatalog(catalog.revision + (items.length ? 1 : 0), [...active.values()],
    terminal.slice(0, DREAMING_V2_LIMITS.terminalIndex), options);
}

export function estimateDreamingHypothesisContext(snapshot: Pick<DreamingV2Snapshot, "hypotheses" | "hypothesisEvidence">) {
  return estimateProviderInputTokens([{ role: "user", content: JSON.stringify({
    hypotheses: snapshot.hypotheses, hypothesisEvidence: snapshot.hypothesisEvidence?.entries,
  }) }]).estimatedInputTokens;
}

export async function assertDreamingV2Snapshot(snapshot: DreamingV2Snapshot) {
  const resources = snapshot?.preparation?.resources;
  const reflectionProtocol = snapshot?.preparation?.reflectionProtocol;
  const reconsiderationProtocol = snapshot?.preparation?.reconsiderationProtocol;
  const isFix7 = resources?.promptContractVersion === DREAMING_V2_PROMPT_CONTRACT_VERSION
    || resources?.consolidationProtocol === DREAMING_V2_CONSOLIDATION_PROTOCOL;
  const isFix456 = !isFix7 && (resources?.promptContractVersion === 3 || resources?.consolidationProtocol === 2);
  if (snapshot?.version !== 2 || snapshot.preparation?.version !== 2
    || resources?.reviewProtocol !== 1 || ![2, DREAMING_V2_REFLECTION_PROTOCOL].includes(reflectionProtocol as number)
    || ![2, DREAMING_V2_RECONSIDERATION_PROTOCOL].includes(reconsiderationProtocol as number)
    || resources.maxDispatches !== DREAMING_V2_LIMITS.slots || resources.slotsPerOperation !== 2
    || (resources.consolidationProtocol !== undefined && (![1, 2, DREAMING_V2_CONSOLIDATION_PROTOCOL].includes(resources.consolidationProtocol)
      || resources.executionProtocol !== DREAMING_V2_EXECUTION_PROTOCOL))
    || (resources.executionProtocol !== undefined
      && (resources.executionProtocol !== DREAMING_V2_EXECUTION_PROTOCOL || resources.preparationProtocol !== 1))
    || (resources.evidenceMergeVersion !== undefined && (!(isFix456 || isFix7) || resources.evidenceMergeVersion !== 1))
    || (isFix456 && (reflectionProtocol !== DREAMING_V2_REFLECTION_PROTOCOL
      || reconsiderationProtocol !== DREAMING_V2_RECONSIDERATION_PROTOCOL
      || resources.consolidationProtocol !== 2
      || resources.promptContractVersion !== 3
      || resources.validatorVersion !== 2
      || resources.decisionPlanVersion !== DREAMING_V2_DECISION_PLAN_VERSION
      || resources.fragmentMapVersion !== 1 || !resources.fragmentMaps
      || resources.normalizerVersion !== 1 || resources.exportFormatVersion !== 3))
    || (isFix7 && (reflectionProtocol !== DREAMING_V2_REFLECTION_PROTOCOL
      || reconsiderationProtocol !== DREAMING_V2_RECONSIDERATION_PROTOCOL
      || resources.consolidationProtocol !== DREAMING_V2_CONSOLIDATION_PROTOCOL
      || resources.promptContractVersion !== DREAMING_V2_PROMPT_CONTRACT_VERSION
      || resources.validatorVersion !== DREAMING_V2_VALIDATOR_VERSION
      || resources.decisionPlanVersion !== DREAMING_V2_DECISION_PLAN_VERSION
      || resources.fragmentMapVersion !== DREAMING_V2_FRAGMENT_MAP_VERSION || !resources.fragmentMaps
      || resources.normalizerVersion !== 1 || resources.exportFormatVersion !== DREAMING_V2_EXPORT_FORMAT_VERSION))) {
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
  const catalog = await makeHypothesisCatalog(
    revision, active, terminal,
    isFix7 ? undefined : { maxCatalogTokens: DREAMING_V2_LIMITS.catalogTokens },
  );
  if (canonicalDreamingJson(catalog) !== canonicalDreamingJson(hypotheses)) throw new Error("Invalid Dreaming catalog hash.");
  const context = snapshot.hypothesisEvidence;
  if (context) {
    const { count, lastRunId, lastSha256 } = context.history;
    if (context.version !== 1 || !Number.isSafeInteger(count) || count < 0
      || (count === 0 ? lastRunId !== null || lastSha256 !== null : !lastRunId || !isDreamingHash(lastSha256))
      || context.entries.length !== active.length
      || context.entries.some((entry, index) => entry.hypothesisId !== active[index].id)) {
      throw new Error("Invalid frozen Dreaming evidence context.");
    }
    if (isFix7 && resources.hypothesisView) {
      const view = resources.hypothesisView;
      const activeIds = new Set(active.map(item => item.id));
      const allViewIds = [...view.detailedIds, ...view.omittedIds];
      if (view.version !== 1 || !Array.isArray(view.detailedIds) || !Array.isArray(view.omittedIds)
        || new Set(allViewIds).size !== activeIds.size || allViewIds.some(id => !activeIds.has(id))
        || !Number.isSafeInteger(view.viewTokens) || !Number.isSafeInteger(view.limitTokens)
        || view.limitTokens < 1 || view.limitTokens > DREAMING_V2_LIMITS.catalogTokens || view.viewTokens > view.limitTokens) {
        throw new Error("Invalid frozen Dreaming hypothesis view.");
      }
    } else {
      const tokens = estimateDreamingHypothesisContext(snapshot);
      if (tokens > DREAMING_V2_LIMITS.catalogTokens) {
        throw new DreamingCapacityError([{ name: "context", measured: tokens, limit: DREAMING_V2_LIMITS.catalogTokens }]);
      }
    }
  }
  if (isFix7 && resources.aliasMap) {
    if (resources.aliasMapVersion !== 1
      || !await verifyDreamingV2AliasMap(resources.aliasMap, snapshot.sources, active.map(i => i.id), terminal.map(i => i.id))) {
      throw new Error("Invalid frozen Dreaming alias map.");
    }
  }
  if (isFix7 && resources.budgetProfile) {
    const bp = resources.budgetProfile;
    if (bp.version !== 1 || bp.estimatorVersion !== "conservative-char-v1"
      || !Number.isSafeInteger(bp.reviewTokens) || bp.reviewTokens < 2048 || bp.reviewTokens > 4096
      || !Number.isSafeInteger(bp.reflectionTokens) || bp.reflectionTokens < 4096 || bp.reflectionTokens > 8192
      || !Number.isSafeInteger(bp.reconsiderationTokens) || bp.reconsiderationTokens < 8192 || bp.reconsiderationTokens > 12288
      || !Number.isSafeInteger(bp.viewTokens) || bp.viewTokens < 1 || bp.viewTokens > DREAMING_V2_LIMITS.catalogTokens
      || resources.maxReviewResultTokens !== bp.reviewTokens) {
      throw new Error("Invalid frozen Dreaming budget profile.");
    }
  }
  if (preparation.memory.fieldGuide.versionId !== snapshot.fieldGuideVersionId
    || preparation.memory.viewerNotes.versionId !== snapshot.viewerNotesVersionId) {
    throw new Error("Invalid Dreaming V2 document binding.");
  }
  if (resources.fragmentMaps) {
    for (const [stage, base] of [["field_guide", preparation.memory.fieldGuide.content], ["viewer_notes", preparation.memory.viewerNotes.content]] as const) {
      const fragments = resources.fragmentMaps[stage];
      let previousEnd = 0;
      for (const fragment of fragments) {
        if ((!/^FG-\d{3,}$/.test(fragment.id) && stage === "field_guide") || (!/^VN-\d{3,}$/.test(fragment.id) && stage === "viewer_notes")
          || !Number.isSafeInteger(fragment.start) || !Number.isSafeInteger(fragment.end) || fragment.start < previousEnd
          || fragment.end <= fragment.start || fragment.end > base.length || !isDreamingHash(fragment.sha256)
          || !["heading", "list_item", "paragraph", "code"].includes(fragment.kind)
          || await sha256Text(base.slice(fragment.start, fragment.end)) !== fragment.sha256) {
          throw new Error("Invalid frozen Dreaming fragment map.");
        }
        previousEnd = fragment.end;
      }
    }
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

export async function assertDreamingV2Ledger(attempts: DreamingV2Attempt[], epoch: number, snapshot: DreamingV2Snapshot) {
  const { executionProtocol, consolidationProtocol, aliasMap, promptContractVersion } = snapshot.preparation.resources;
  if (!Array.isArray(attempts) || attempts.length > DREAMING_V2_LIMITS.slots) throw new Error("Dreaming slot limit exceeded.");
  const keys = new Map<string, DreamingV2Attempt>();
  for (const [index, attempt] of attempts.entries()) {
    const { operation, turn, slot, ownerEpoch, outcome } = attempt;
    const key = `${operation}:${turn}:${slot}`;
    const first = keys.get(`${operation}:${turn}:0`);
    if (!["review", "reflection", "reconsideration", "field_guide", "viewer_notes"].includes(operation)
      || ![0, 1].includes(slot) || !Number.isInteger(turn) || turn < 0 || turn >= (operation === "review" ? 4 : 1)
      || (attempt.guideDependency !== undefined && (operation !== "viewer_notes"
        || !isDreamingHash(attempt.guideDependency.sha256)
        || (attempt.guideDependency.versionId !== null && typeof attempt.guideDependency.versionId !== "string")))
      || keys.has(key) || (slot === 1 && (!first || !mayRetryDreamingAttempt(first.outcome)))
      || !Number.isSafeInteger(ownerEpoch) || ownerEpoch < 1 || ownerEpoch > epoch || !isDreamingHash(attempt.contractSha256)
      || (outcome !== null && !["failed", "dispatch_unknown", "resolved_unknown", "response_received"].includes(outcome?.kind))
      || (index < attempts.length - 1 && (!outcome || outcome.kind === "dispatch_unknown"
        || (outcome.kind === "response_received" && !outcome.validation)))) {
      throw new Error("Invalid Dreaming V2 attempt ledger.");
    }
    assertDreamingOutcome(outcome);
    assertDispatchDiagnostic(attempt);
    if (outcome?.kind === "response_received") {
      if (/[\uD800-\uDFFF]/u.test(outcome.receipt.text) || outcome.receipt.contractSha256 !== attempt.contractSha256 || await sha256Text(outcome.receipt.text) !== outcome.receipt.rawSha256
        || (outcome.validation?.kind === "accepted" && !isDreamingHash(outcome.validation.acceptedSha256))) {
        throw new Error("Invalid Dreaming V2 receipt binding.");
      }
      const validation = outcome.validation;
      if (validation?.kind === "rejected" && validation.diagnostic !== undefined
        && !boundedText(validation.diagnostic, DREAMING_V2_DIAGNOSTIC_UNITS)) {
        throw new Error("Invalid Dreaming V2 diagnostic.");
      }
      if (validation?.kind === "accepted") {
        const { normalization } = validation;
        if (!normalization && executionProtocol) throw new Error("Missing Dreaming V2 normalization checkpoint.");
        if (normalization) {
          const isFragmentStage = (operation === "field_guide" || operation === "viewer_notes")
            && (consolidationProtocol === 2 || consolidationProtocol === 3);
          const decoded = operation === "field_guide" || operation === "viewer_notes"
            ? (isFragmentStage ? decodeDreamingV2FragmentDocumentJson(outcome.receipt.text, aliasMap) : decodeDreamingV2MemoryJson(outcome.receipt.text, operation))
            : operation === "reflection" || operation === "reconsideration"
              ? decodeDreamingV2AnalysisJson(outcome.receipt.text, operation, snapshot.sources,
                snapshot.preparation.resources.evidenceMergeVersion, aliasMap)
              : decodeDreamingV2ReviewJson(outcome.receipt.text, aliasMap);
          const hasLocalExtract = isFragmentStage && consolidationProtocol === 3
            && normalization.operations.includes("local_maintenance_extract");
          const canonicalSha256 = hasLocalExtract
            ? normalization.canonicalSha256
            : await sha256Text(canonicalDreamingJson(decoded.value));
          let expectedAccepted = canonicalSha256;
          if (validation.repair !== undefined) {
            const repair = validation.repair;
            const repairAllowed = (isFragmentStage) || (operation === "reflection" && promptContractVersion === 4);
            if (slot !== 1 || !repairAllowed
              || first?.outcome?.kind !== "response_received" || first.outcome.validation?.kind !== "rejected"
              || !repair || repair.firstRawSha256 !== first.outcome.receipt.rawSha256 || !Array.isArray(repair.refs)) {
              throw new Error("Invalid Dreaming V2 repair binding.");
            }
            if (isFragmentStage) {
              if (!Array.isArray(decoded.value.operations)) throw new Error("Invalid Dreaming V2 repair binding.");
              if (!hasLocalExtract) {
                const prior = decodeDreamingV2FragmentDocumentJson(first.outcome.receipt.text, aliasMap).value.operations;
                const current = decoded.value.operations;
                const used = new Set<number>();
                const operations = repair.refs.map(ref => {
                  const source = ref < 0 ? prior : current;
                  const position = ref < 0 ? -1 - ref : ref;
                  if (!Number.isSafeInteger(ref) || used.has(ref) || !Array.isArray(source) || position >= source.length) {
                    throw new Error("Invalid Dreaming V2 repair reference.");
                  }
                  used.add(ref);
                  return source[position];
                });
                if (current.some(item => !operations.some(entry => canonicalDreamingJson(entry) === canonicalDreamingJson(item)))) {
                  throw new Error("Incomplete Dreaming V2 repair.");
                }
                expectedAccepted = await sha256Text(canonicalDreamingJson({ ...decoded.value, operations }));
              } else {
                expectedAccepted = validation.acceptedSha256;
              }
            } else if (operation === "reflection") {
              if (!Array.isArray(decoded.value.candidates)) throw new Error("Invalid Dreaming V2 repair binding.");
              const prior = decodeDreamingV2AnalysisJson(first.outcome.receipt.text, "reflection", snapshot.sources,
                snapshot.preparation.resources.evidenceMergeVersion, aliasMap).value.candidates;
              const current = decoded.value.candidates;
              const used = new Set<number>();
              const candidates = repair.refs.map(ref => {
                const source = ref < 0 ? prior : current;
                const position = ref < 0 ? -1 - ref : ref;
                if (!Number.isSafeInteger(ref) || used.has(ref) || !Array.isArray(source) || position >= source.length) {
                  throw new Error("Invalid Dreaming V2 repair reference.");
                }
                used.add(ref);
                return source[position];
              });
              expectedAccepted = await sha256Text(canonicalDreamingJson({ ...decoded.value, candidates }));
            }
          } else if (operation === "reflection" && validation.omittedCandidates?.length && promptContractVersion === 4) {
            expectedAccepted = validation.acceptedSha256;
          }
          const expectedOps = hasLocalExtract ? [...decoded.operations, "local_maintenance_extract"] : decoded.operations;
          if (normalization.version !== (snapshot.preparation.resources.normalizerVersion ?? 1) || normalization.rawSha256 !== outcome.receipt.rawSha256
            || normalization.canonicalSha256 !== canonicalSha256
            || canonicalDreamingJson(normalization.operations) !== canonicalDreamingJson(expectedOps)
            || (operation !== "reconsideration" && validation.acceptedSha256 !== expectedAccepted)) {
            throw new Error("Invalid Dreaming V2 normalization checkpoint.");
          }
        }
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
