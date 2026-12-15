import { promotedHypothesis, readDreamingDocumentTask, validateDreamingV2Document, type DreamingV2MemoryStage } from "../dreaming/v2Consolidation";
import { expectedV2Memory, ownV2MemoryHistory, type DreamingV2MemoryResult, type DreamingV2MemoryWrite } from "./dreamingV2Memory";
import { matchesDreamingEvidenceHistory, projectDreamingEvidence } from "../dreaming/v2EvidenceHistory";
import { sha256Text } from "../application/sha256";
import { assertDreamingAttemptTransition, mayRetryDreamingAttempt, sameDreamingTurn, type DreamingLease } from "../dreaming/run";
import {
  applyHypothesisRevisions, assertDreamingV2Ledger, assertDreamingV2Snapshot, assertHypothesisEvidence, canonicalDreamingJson, dreamingSettlementDigestPayload,
  hypothesisScope, isDreamingHash, makeHypothesisCatalog, readCanonicalDreamingJson,
  type DreamingV2Run, type HypothesisScope, type HypothesisSettlement,
} from "../dreaming/v2StorageContract";

export interface DreamingV2SettlementRow {
  runId: string;
  stage?: DreamingV2MemoryStage;
  payload: string;
  sha256: string;
  baseRevision: number;
  baseSha256: string;
  resultRevision: number;
  resultSha256: string;
  createdAt: string;
}

export interface DreamingV2Store {
  listIds(scope: HypothesisScope): Promise<string[]>;
  authorize(scope: HypothesisScope): Promise<boolean>;
  get(scope: HypothesisScope, id: string): Promise<DreamingV2Run | null>;
  history(scope: HypothesisScope): Promise<DreamingV2SettlementRow[]>;
  insert(run: DreamingV2Run): Promise<boolean>;
  replace(run: DreamingV2Run, previous: DreamingV2Run): Promise<boolean>;
  settle(run: DreamingV2Run, row: DreamingV2SettlementRow): Promise<boolean>;
  settleMemory(run: DreamingV2Run, write: DreamingV2MemoryWrite): Promise<DreamingV2MemoryResult>;
}

export async function replayHypothesisHistory(rows: DreamingV2SettlementRow[]) {
  let catalog = await makeHypothesisCatalog(0, [], []);
  const knownIds = new Set<string>();
  const runIds = new Set<string>();
  const revisions = new Map([[catalog.revision, catalog.sha256]]);
  for (const row of rows) {
    const plan = readCanonicalDreamingJson<HypothesisSettlement>(row.payload);
    const rowKey = canonicalDreamingJson([row.runId, row.stage ?? null]);
    if (runIds.has(rowKey) || !isDreamingHash(plan.receiptSha256)
      || !Array.isArray(plan.evidence) || !Array.isArray(plan.revisions) || ![4, 5].includes(Object.keys(plan).length)
      || (plan.binding !== undefined && (Object.keys(plan).length !== 5 || plan.binding.planVersion !== 2 || plan.binding.validatorVersion !== 2
        || !isDreamingHash(plan.binding.analysisCanonicalSha256) || !isDreamingHash(plan.binding.decisionPlanSha256)))
      || plan.planSha256 !== await sha256Text(canonicalDreamingJson(dreamingSettlementDigestPayload(plan)))
      || await sha256Text(row.payload) !== row.sha256
      || row.baseRevision !== catalog.revision || row.baseSha256 !== catalog.sha256) {
      throw new Error("Invalid Dreaming hypothesis history.");
    }
    runIds.add(rowKey);
    if (row.stage && (plan.evidence.length || !plan.revisions.length || !runIds.has(canonicalDreamingJson([row.runId, null])))) throw new Error("Unbound Dreaming promotion history.");
    for (const item of plan.revisions) {
      if (item.revision === 1 && knownIds.has(item.id)) throw new Error("Dreaming hypothesis ID was reused.");
      knownIds.add(item.id);
    }
    catalog = await applyHypothesisRevisions(catalog, plan.revisions, !!row.stage);
    if (row.resultRevision !== catalog.revision || row.resultSha256 !== catalog.sha256) {
      throw new Error("Invalid Dreaming hypothesis settlement hash.");
    }
    revisions.set(catalog.revision, catalog.sha256);
  }
  return { catalog, knownIds, revisions };
}

function assertLease(run: DreamingV2Run, lease: DreamingLease, now: number) {
  if (run.phase !== "running" || run.owner !== lease.owner || run.ownerEpoch !== lease.epoch || run.expiresAt <= now
    || run.memoryConflict) throw new Error("Dreaming V2 lease was lost or the run is conflicted.");
}

export class DreamingV2Repository {
  constructor(private readonly store: DreamingV2Store, private readonly clock = Date.now) {}

  async history(scope: HypothesisScope) {
    if (!await this.store.authorize(scope)) throw new Error("Dreaming V2 scope is unavailable.");
    const rows = await this.store.history(scope);
    const { catalog } = await replayHypothesisHistory(rows);
    return { rows, catalog };
  }

  async list(scope: HypothesisScope) {
    await this.history(scope);
    const runs = await Promise.all((await this.store.listIds(scope)).map(async id => {
      const run = await this.store.get(scope, id);
      return run && await this.validateRun(scope, id, run);
    }));
    return runs.filter(run => run !== null);
  }

  async get(scope: HypothesisScope, id: string) {
    if (!await this.store.authorize(scope)) return null;
    const run = await this.store.get(scope, id);
    if (!run) return null;
    await this.history(scope);
    return this.validateRun(scope, id, run);
  }

  private async validateRun(scope: HypothesisScope, id: string, run: DreamingV2Run) {
    if (run.id !== id || canonicalDreamingJson(hypothesisScope(run)) !== canonicalDreamingJson(scope)
      || !Number.isSafeInteger(run.revision) || run.revision < 0
      || !Number.isSafeInteger(run.ownerEpoch) || run.ownerEpoch < 0
      || !Number.isSafeInteger(run.expiresAt) || run.expiresAt < 0
      || !["paused", "running", "cancelled"].includes(run.phase)
      || (run.phase === "running" ? typeof run.owner !== "string" || !run.owner || !run.expiresAt
        : run.owner !== null || run.expiresAt !== 0)
      || await sha256Text(canonicalDreamingJson(run.snapshot)) !== run.snapshotSha256) {
      throw new Error("Invalid Dreaming V2 run integrity.");
    }
    await assertDreamingV2Snapshot(run.snapshot);
    if (run.preflightRefusal !== undefined
      && !["complete_reply_exceeds_budget", "payload_exceeds_budget"].includes(run.preflightRefusal)) {
      throw new Error("Invalid Dreaming V2 preflight refusal.");
    }
    await assertDreamingV2Ledger(run.attempts, run.ownerEpoch, run.snapshot);
    return run;
  }

  async create(scope: HypothesisScope, id: string, snapshot: DreamingV2Run["snapshot"]) {
    snapshot = structuredClone(snapshot);
    await assertDreamingV2Snapshot(snapshot);
    const { catalog, rows } = await this.history(scope);
    if (!id || snapshot.modelRoute !== scope.modelRoute || snapshot.language !== scope.language
      || canonicalDreamingJson(snapshot.hypotheses) !== canonicalDreamingJson(catalog)
      || (snapshot.hypothesisEvidence && canonicalDreamingJson(snapshot.hypothesisEvidence)
        !== canonicalDreamingJson(projectDreamingEvidence(catalog, rows, snapshot.sources)))) {
      throw new Error("Dreaming V2 scope or catalog changed.");
    }
    const run: DreamingV2Run = {
      id, scope: { profileId: scope.profileId, viewerId: scope.viewerId }, snapshot,
      snapshotSha256: await sha256Text(canonicalDreamingJson(snapshot)),
      createdAt: new Date(this.clock()).toISOString(), revision: 0,
      ownerEpoch: 0, owner: null, expiresAt: 0, phase: "paused", attempts: [],
    };
    if (!await this.store.insert(run)) throw new Error("Dreaming V2 run could not be saved.");
    return run;
  }

  async claim(scope: HypothesisScope, id: string, owner: string, expectedRevision?: number): Promise<DreamingLease> {
    const previous = await this.get(scope, id);
    if (!owner || !previous || (expectedRevision !== undefined && previous.revision !== expectedRevision) || previous.phase === "cancelled" || previous.memoryConflict || previous.preflightRefusal || previous.expiresAt > this.clock()) {
      throw new Error("Dreaming V2 run is unavailable.");
    }
    const { rows, catalog } = await this.history(scope);
    const settled = rows.some(row => row.runId === id && !row.stage);
    const canConsolidate = [1, 2, 3].includes(previous.snapshot.preparation.resources.consolidationProtocol ?? 0)
      && previous.memoryV2?.viewer_notes === undefined && previous.memoryV2?.field_guide?.status !== "conflict";
    if (settled ? !canConsolidate : (!matchesDreamingEvidenceHistory(previous.snapshot.hypothesisEvidence, rows)
      || catalog.revision !== previous.snapshot.hypotheses.revision || catalog.sha256 !== previous.snapshot.hypotheses.sha256)) {
      throw new Error("Dreaming V2 run is settled or its catalog changed.");
    }
    const run = { ...previous, owner, phase: "running" as const, ownerEpoch: previous.ownerEpoch + 1,
      expiresAt: this.clock() + 30_000, revision: previous.revision + 1 };
    if (!await this.store.replace(run, previous)) throw new Error("Dreaming V2 run changed.");
    return { owner, epoch: run.ownerEpoch };
  }

  async saveAttempts(scope: HypothesisScope, id: string, lease: DreamingLease, expectedRevision: number, attempts: DreamingV2Run["attempts"]) {
    attempts = structuredClone(attempts);
    const previous = await this.get(scope, id);
    if (!previous || previous.revision !== expectedRevision) throw new Error("Dreaming V2 run changed.");
    assertLease(previous, lease, this.clock());
    await assertDreamingV2Ledger(attempts, lease.epoch, previous.snapshot);
    assertDreamingAttemptTransition(previous.attempts, attempts);
    for (const [index, before] of previous.attempts.entries()) {
      const after = attempts[index];
      if (before.outcome && canonicalDreamingJson(before.outcome.diagnostic ?? null) !== canonicalDreamingJson(after.outcome?.diagnostic ?? null)) {
        throw new Error("Dreaming V2 diagnostic changed.");
      }
      if (before.outcome === null && after.outcome?.kind === "response_received"
        && (after.outcome.validation || before.ownerEpoch !== lease.epoch)) {
        throw new Error("Dreaming V2 receipt is immutable or owned by another epoch.");
      }
      if (before.outcome?.kind !== "resolved_unknown" && after.outcome?.kind === "resolved_unknown") {
        const decision = after.outcome.decision;
        if (!decision || decision.epoch !== lease.epoch || (before.outcome === null
          ? decision.prior !== "reserved" || before.ownerEpoch === lease.epoch : decision.prior !== "dispatch_unknown")) {
          throw new Error("Dreaming V2 unknown dispatch needs explicit resolution.");
        }
      }
    }
    if (previous.preflightRefusal) throw new Error("Dreaming V2 payload was refused.");
    if (attempts.length > previous.attempts.length) {
      const added = attempts.at(-1)!;
      const accepted = (operation: "review" | "reflection") => previous.attempts.some(attempt => attempt.operation === operation
        && attempt.outcome?.kind === "response_received" && attempt.outcome.validation?.kind === "accepted");
      const { rows, catalog } = await this.history(scope);
      const documents = added.operation === "field_guide" || added.operation === "viewer_notes";
      const fieldGuide = previous.memoryV2?.field_guide;
      const isAvailable = documents
        ? [1, 2, 3].includes(previous.snapshot.preparation.resources.consolidationProtocol ?? 0)
          && ownV2MemoryHistory(previous, rows) && !previous.memoryV2?.[added.operation as DreamingV2MemoryStage]
          && (added.operation === "field_guide" || (!!fieldGuide && fieldGuide.status !== "conflict"
            && added.guideDependency?.versionId === fieldGuide.versionId
            && added.guideDependency.sha256 === fieldGuide.documentSha256))
        : matchesDreamingEvidenceHistory(previous.snapshot.hypothesisEvidence, rows)
          && catalog.sha256 === previous.snapshot.hypotheses.sha256 && catalog.revision === previous.snapshot.hypotheses.revision
          && !rows.some(row => row.runId === id);
      if (!isAvailable || added.ownerEpoch !== lease.epoch
        || (added.operation === "review" && previous.attempts.some(attempt => attempt.operation !== "review"))
        || (added.operation === "reflection" && (!accepted("review")
          || previous.attempts.some(attempt => attempt.operation === "reconsideration")))
        || (added.operation === "reconsideration" && !accepted("reflection"))
        || (added.slot === 1 && !previous.attempts.some(attempt => sameDreamingTurn(attempt, added) && mayRetryDreamingAttempt(attempt.outcome)))) {
        throw new Error("Dreaming V2 reservation is outside the current phase.");
      }
    }
    if (!await this.store.replace({ ...previous, attempts, revision: expectedRevision + 1 }, previous)) {
      throw new Error("Dreaming V2 run changed.");
    }
  }

  async updateLease(scope: HypothesisScope, id: string, lease: DreamingLease, action: "renew" | "stop",
    refusal?: DreamingV2Run["preflightRefusal"]) {
    const previous = await this.get(scope, id);
    if (!previous) throw new Error("Dreaming V2 run is unavailable.");
    const now = this.clock();
    assertLease(previous, lease, now);
    const run: DreamingV2Run = action === "renew"
      ? { ...previous, expiresAt: Math.max(previous.expiresAt, now + 30_000), revision: previous.revision + 1 }
      : { ...previous, phase: "paused", owner: null, expiresAt: 0, revision: previous.revision + 1,
        ...(refusal ? { preflightRefusal: refusal } : {}) };
    if (!await this.store.replace(run, previous)) throw new Error("Dreaming V2 run changed.");
  }

  async cancel(scope: HypothesisScope, id: string, expectedRevision: number) {
    const run = await this.get(scope, id);
    if (!run || run.revision !== expectedRevision || run.phase === "cancelled" || run.expiresAt > this.clock()
      || run.memoryV2?.viewer_notes && ["updated", "no_change", "skipped"].includes(run.memoryV2.viewer_notes.status)
        && run.memoryV2.field_guide?.status !== "preserved") {
      throw new Error("Dreaming V2 run is no longer available for cancellation.");
    }
    const next = { ...run, phase: "cancelled" as const, owner: null, expiresAt: 0, revision: run.revision + 1 };
    if (!await this.store.replace(next, run)) throw new Error("Dreaming V2 run changed.");
  }

  async approveUnknown(scope: HypothesisScope, id: string, expectedRevision: number, reason: string,
    expectedAttemptIndex?: number) {
    const current = await this.get(scope, id);
    const attempt = current?.attempts.at(-1);
    const explanation = reason.trim();
    if (!current || current.revision !== expectedRevision || attempt?.slot !== 0
      || (expectedAttemptIndex !== undefined && current.attempts.length - 1 !== expectedAttemptIndex)
      || (attempt.outcome !== null && attempt.outcome.kind !== "dispatch_unknown")
      || !explanation || explanation.length > 2048) throw new Error("Dreaming V2 retry is no longer available.");
    const lease = await this.claim(scope, id, crypto.randomUUID(), expectedRevision);
    try {
      const owned = await this.get(scope, id);
      if (!owned || owned.revision !== expectedRevision + 1) throw new Error("Dreaming V2 run changed.");
      await this.saveAttempts(scope, id, lease, owned.revision, [
        ...owned.attempts.slice(0, -1),
        { ...attempt, outcome: { kind: "resolved_unknown", ...(attempt.outcome?.diagnostic ? { diagnostic: attempt.outcome.diagnostic } : {}), decision: {
          reason: explanation, at: new Date(this.clock()).toISOString(), epoch: lease.epoch,
          prior: attempt.outcome === null ? "reserved" : "dispatch_unknown",
        } } },
      ]);
    } finally {
      await this.updateLease(scope, id, lease, "stop");
    }
  }

  async settleMemory(scope: HypothesisScope, id: string, lease: DreamingLease, stage: DreamingV2MemoryStage, analysisCanonical: string,
    mode: DreamingV2MemoryWrite["mode"]) {
    const run = await this.get(scope, id);
    if (!run || ![1, 2, 3].includes(run.snapshot.preparation.resources.consolidationProtocol ?? 0)) throw new Error("Dreaming V2 consolidation is unavailable.");
    const { rows, catalog } = await this.history(scope);
    const reflection = run.attempts.find(attempt => attempt.operation === "reconsideration"
      && attempt.outcome?.kind === "response_received" && attempt.outcome.validation?.kind === "accepted");
    const analysisRow = rows.find(row => row.runId === id && !row.stage);
    const expectedPlanSha256 = run.snapshot.preparation.resources.decisionPlanVersion === 2 && analysisRow
      ? readCanonicalDreamingJson<HypothesisSettlement>(analysisRow.payload).binding?.decisionPlanSha256
      : reflection?.outcome?.kind === "response_received" && reflection.outcome.validation?.kind === "accepted" ? reflection.outcome.validation.normalization?.canonicalSha256 : undefined;
    if (reflection?.outcome?.kind !== "response_received" || reflection.outcome.validation?.kind !== "accepted"
      || await sha256Text(analysisCanonical) !== expectedPlanSha256 || !analysisRow) {
      throw new Error("Dreaming document requires accepted analysis.");
    }
    const replay = run.memoryV2?.[stage];
    if (replay) return replay;
    assertLease(run, lease, this.clock());
    const guide = run.memoryV2?.field_guide;
    if (stage === "viewer_notes" && (!guide || guide.status === "conflict")) throw new Error("Viewer Notes require the settled Field Guide.");
    const { task, skippedPromotions } = await readDreamingDocumentTask(run, stage, analysisCanonical, guide?.promotedKeys);
    const required = task.promotions.length + task.maintenance.length > 0;
    const attempts = run.attempts.filter(attempt => attempt.operation === stage);
    const attempt = attempts.at(-1);
    const outcome = attempt?.outcome;
    if ((mode === "skip" && (required || attempts.length))
      || (mode === "preserve_exhausted" && (!required || attempt?.slot !== 1 || !outcome || !mayRetryDreamingAttempt(outcome)))
      || (mode === "apply" && (!required || outcome?.kind !== "response_received" || outcome.validation?.kind !== "accepted"))) {
      throw new Error("Dreaming document is outside its consolidation phase.");
    }
    const exhaustedCause = outcome?.kind === "response_received" && outcome.validation?.kind === "rejected" && outcome.validation.reason === "capacity"
      ? "capacity" as const : "invalidated" as const;
    const write: DreamingV2MemoryWrite = {
      stage, mode, ...expectedV2Memory(run), capacity: stage === "field_guide"
        ? run.snapshot.preparation.memory.fieldGuide.capacityTokens : run.snapshot.preparation.memory.viewerNotes.capacityTokens,
      content: null, canonicalDocument: null, contentSha256: null, estimatedTokens: 0, changeSummary: "", sourceIds: [],
      contractSha256: attempt?.contractSha256 ?? null, slot: attempt?.slot ?? 0,
      responseSha256: outcome?.kind === "response_received" ? outcome.receipt.rawSha256 : null,
      acceptedSha256: null, analysisCanonical, promotions: [], blockedPromotionKeys: skippedPromotions,
      deferred: [
        ...(task.preDeferred ?? []),
        ...skippedPromotions.map(key => ({ kind: "promotion" as const, key, cause: "dependency" as const, destination: stage,
          baseSha256: stage === "field_guide" ? expectedV2Memory(run).expectedGuideHash : expectedV2Memory(run).expectedNotesHash })),
        ...(mode === "preserve_exhausted" ? [
          ...task.promotions.map(item => ({ kind: "promotion" as const, key: item.key, cause: exhaustedCause, destination: stage,
            baseSha256: stage === "field_guide" ? expectedV2Memory(run).expectedGuideHash : expectedV2Memory(run).expectedNotesHash })),
          ...task.maintenance.map(item => ({ kind: "maintenance" as const, key: item.id, cause: exhaustedCause, destination: stage,
            baseSha256: stage === "field_guide" ? expectedV2Memory(run).expectedGuideHash : expectedV2Memory(run).expectedNotesHash })),
        ] : []),
      ], alreadyPresent: [], journal: null,
    };
    if (!ownV2MemoryHistory(run, rows)) write.mode = "conflict";
    if (write.mode === "apply" && outcome?.kind === "response_received" && outcome.validation?.kind === "accepted") {
      const first = attempts[0].outcome;
      const firstRejectedText = attempt?.slot === 1 && first?.kind === "response_received" && first.validation?.kind === "rejected"
        ? first.receipt.text : undefined;
      const firstRejectedReason = attempt?.slot === 1 && first?.kind === "response_received" && first.validation?.kind === "rejected"
        ? first.validation.reason : undefined;
      const checked = await validateDreamingV2Document(run, stage, task, outcome.receipt.text, firstRejectedText, firstRejectedReason, attempt?.slot);
      if (checked.validation.kind !== "accepted" || !("value" in checked)
        || checked.validation.acceptedSha256 !== outcome.validation.acceptedSha256) throw new Error("Invalid accepted Dreaming document.");
      const value = checked.value;
      Object.assign(write, { content: value.document, canonicalDocument: value.canonical, contentSha256: value.documentSha256, estimatedTokens: value.estimatedTokens,
        sourceIds: value.sourceIds, changeSummary: value.changeSummary, deferred: [...write.deferred, ...(value.deferred ?? [])], alreadyPresent: [...write.alreadyPresent, ...("alreadyPresent" in value ? value.alreadyPresent : [])], acceptedSha256: checked.validation.acceptedSha256 });
      const baseHash = stage === "field_guide" ? write.expectedGuideHash : write.expectedNotesHash;
      if (value.document !== null && value.documentSha256 !== baseHash && value.promotedKeys.length) {
        write.promotions = value.promotedKeys.map(key => task.promotions.find(item => item.key === key)!);
        const revisions = write.promotions.map(({ hypothesisId }) => {
          const active = catalog.active.find(item => item.id === hypothesisId);
          if (!active) throw new Error("Dreaming promotion no longer has an active hypothesis.");
          return promotedHypothesis(active);
        });
        const next = await applyHypothesisRevisions(catalog, revisions, true);
        const evidence: [] = [];
        const payload = canonicalDreamingJson({ evidence, revisions, receiptSha256: outcome.receipt.rawSha256,
          planSha256: await sha256Text(canonicalDreamingJson({ evidence, revisions })) });
        write.journal = { runId: id, stage, payload, sha256: await sha256Text(payload),
          baseRevision: catalog.revision, baseSha256: catalog.sha256, resultRevision: next.revision,
          resultSha256: next.sha256, createdAt: new Date(this.clock()).toISOString() };
      }
    }
    try { return await this.store.settleMemory(run, write); }
    catch (error) {
      const committed = (await this.get(scope, id))?.memoryV2?.[stage];
      if (committed) return committed;
      throw error;
    }
  }

  async settle(scope: HypothesisScope, id: string, lease: DreamingLease, expectedRevision: number, plan: HypothesisSettlement) {
    const payload = canonicalDreamingJson(plan);
    plan = readCanonicalDreamingJson<HypothesisSettlement>(payload);
    const run = await this.get(scope, id);
    if (!run) throw new Error("Dreaming V2 run is unavailable.");
    const history = await this.history(scope);
    const replay = history.rows.find(row => row.runId === id);
    if (replay) {
      if (replay.payload !== payload) throw new Error("Dreaming V2 settlement already exists with different contents.");
      return replay;
    }
    if (run.revision !== expectedRevision || !matchesDreamingEvidenceHistory(run.snapshot.hypothesisEvidence, history.rows)) {
      throw new Error("Dreaming V2 run or evidence history changed.");
    }
    assertLease(run, lease, this.clock());
    const accepted = run.attempts.at(-1);
    if (accepted?.operation !== "reconsideration" || accepted.outcome?.kind !== "response_received"
      || accepted.outcome.validation?.kind !== "accepted" || plan.receiptSha256 !== accepted.outcome.receipt.rawSha256
      || plan.planSha256 !== accepted.outcome.validation.acceptedSha256 || !Array.isArray(plan.revisions) || !Array.isArray(plan.evidence)
      || plan.planSha256 !== await sha256Text(canonicalDreamingJson(dreamingSettlementDigestPayload(plan)))
      || ![4, 5].includes(Object.keys(plan).length)
      || (plan.binding !== undefined && (Object.keys(plan).length !== 5 || plan.binding.planVersion !== 2 || plan.binding.validatorVersion !== 2
        || !isDreamingHash(plan.binding.analysisCanonicalSha256) || !isDreamingHash(plan.binding.decisionPlanSha256)))
      ) throw new Error("Dreaming V2 settlement lacks an accepted plan.");
    const { catalog, knownIds } = await replayHypothesisHistory(history.rows);
    if (canonicalDreamingJson(catalog) !== canonicalDreamingJson(run.snapshot.hypotheses)) throw new Error("Dreaming V2 catalog changed.");
    if (plan.revisions.some(item => item.revision === 1 && knownIds.has(item.id))) throw new Error("Dreaming hypothesis ID was reused.");
    const ids = new Set(plan.revisions.map(item => item.id));
    const citations = new Set<string>();
    for (const evidence of plan.evidence) {
      assertHypothesisEvidence(evidence, run, ids);
      const key = canonicalDreamingJson([evidence.hypothesisId, evidence.eventId]);
      if (citations.has(key)) throw new Error("Duplicate Dreaming hypothesis evidence.");
      citations.add(key);
    }
    const next = await applyHypothesisRevisions(catalog, plan.revisions);
    const row: DreamingV2SettlementRow = { runId: id, payload, sha256: await sha256Text(payload),
      baseRevision: catalog.revision, baseSha256: catalog.sha256, resultRevision: next.revision,
      resultSha256: next.sha256, createdAt: new Date(this.clock()).toISOString() };
    try {
      if (!await this.store.settle(run, row)) throw new Error("Dreaming V2 settlement conflicted.");
      return row;
    } catch (error) {
      const committed = (await this.history(scope)).rows.find(item => item.runId === id);
      if (committed?.payload === payload) return committed;
      throw error;
    }
  }
}
