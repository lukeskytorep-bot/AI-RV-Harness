import { matchesDreamingEvidenceHistory, projectDreamingEvidence } from "../dreaming/v2EvidenceHistory";
import { sha256Text } from "../application/sha256";
import { assertDreamingAttemptTransition, mayRetryDreamingAttempt, sameDreamingTurn, type DreamingLease } from "../dreaming/run";
import {
  applyHypothesisRevisions, assertDreamingV2Ledger, assertDreamingV2Snapshot, assertHypothesisEvidence, canonicalDreamingJson,
  hypothesisScope, isDreamingHash, makeHypothesisCatalog, readCanonicalDreamingJson,
  type DreamingV2Run, type HypothesisScope, type HypothesisSettlement,
} from "../dreaming/v2StorageContract";
import type { DreamingGuideEvidence } from "../dreaming/preparationContract";

export interface DreamingV2SettlementRow {
  runId: string;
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
  insert(run: DreamingV2Run, evidence?: DreamingGuideEvidence): Promise<boolean>;
  replace(run: DreamingV2Run, previous: DreamingV2Run): Promise<boolean>;
  settle(run: DreamingV2Run, row: DreamingV2SettlementRow): Promise<boolean>;
}

export async function replayHypothesisHistory(rows: DreamingV2SettlementRow[]) {
  let catalog = await makeHypothesisCatalog(0, [], []);
  const knownIds = new Set<string>();
  const runIds = new Set<string>();
  const revisions = new Map([[catalog.revision, catalog.sha256]]);
  for (const row of rows) {
    const plan = readCanonicalDreamingJson<HypothesisSettlement>(row.payload);
    if (runIds.has(row.runId) || !isDreamingHash(plan.receiptSha256)
      || !Array.isArray(plan.evidence) || !Array.isArray(plan.revisions) || Object.keys(plan).length !== 4
      || plan.planSha256 !== await sha256Text(canonicalDreamingJson({ evidence: plan.evidence, revisions: plan.revisions }))
      || await sha256Text(row.payload) !== row.sha256
      || row.baseRevision !== catalog.revision || row.baseSha256 !== catalog.sha256) {
      throw new Error("Invalid Dreaming hypothesis history.");
    }
    runIds.add(row.runId);
    for (const item of plan.revisions) {
      if (item.revision === 1 && knownIds.has(item.id)) throw new Error("Dreaming hypothesis ID was reused.");
      knownIds.add(item.id);
    }
    catalog = await applyHypothesisRevisions(catalog, plan.revisions);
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
    const runs = await Promise.all((await this.store.listIds(scope)).map(id => this.get(scope, id)));
    return runs.filter(run => run !== null);
  }

  async get(scope: HypothesisScope, id: string) {
    if (!await this.store.authorize(scope)) return null;
    const run = await this.store.get(scope, id);
    if (!run) return null;
    await this.history(scope);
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
    await assertDreamingV2Ledger(run.attempts, run.ownerEpoch, run.snapshot.preparation.resources.executionProtocol);
    return run;
  }

  async create(scope: HypothesisScope, id: string, snapshot: DreamingV2Run["snapshot"], evidence?: DreamingGuideEvidence) {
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
    if (!await this.store.insert(run, evidence)) throw new Error("Dreaming V2 run could not be saved.");
    return run;
  }

  async claim(scope: HypothesisScope, id: string, owner: string): Promise<DreamingLease> {
    const previous = await this.get(scope, id);
    if (!owner || !previous || previous.phase === "cancelled" || previous.memoryConflict || previous.preflightRefusal || previous.expiresAt > this.clock()) {
      throw new Error("Dreaming V2 run is unavailable.");
    }
    const { rows, catalog } = await this.history(scope);
    if (rows.some(row => row.runId === id) || !matchesDreamingEvidenceHistory(previous.snapshot.hypothesisEvidence, rows)
      || catalog.revision !== previous.snapshot.hypotheses.revision || catalog.sha256 !== previous.snapshot.hypotheses.sha256) {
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
    await assertDreamingV2Ledger(attempts, lease.epoch, previous.snapshot.preparation.resources.executionProtocol);
    assertDreamingAttemptTransition(previous.attempts, attempts);
    for (const [index, before] of previous.attempts.entries()) {
      const after = attempts[index];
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
      if (!matchesDreamingEvidenceHistory(previous.snapshot.hypothesisEvidence, rows)
        || catalog.sha256 !== previous.snapshot.hypotheses.sha256 || catalog.revision !== previous.snapshot.hypotheses.revision
        || added.ownerEpoch !== lease.epoch
        || (added.operation === "review" && previous.attempts.some(attempt => attempt.operation !== "review"))
        || (added.operation === "reflection" && (!accepted("review")
          || previous.attempts.some(attempt => attempt.operation === "reconsideration")))
        || (added.operation === "reconsideration" && !accepted("reflection"))
        || added.operation === "field_guide" || added.operation === "viewer_notes"
        || (added.slot === 1 && !previous.attempts.some(attempt => sameDreamingTurn(attempt, added) && mayRetryDreamingAttempt(attempt.outcome)))
        || rows.some(row => row.runId === id)) {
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
      || plan.planSha256 !== await sha256Text(canonicalDreamingJson({ evidence: plan.evidence, revisions: plan.revisions }))
      || Object.keys(plan).length !== 4) throw new Error("Dreaming V2 settlement lacks an accepted plan.");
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
