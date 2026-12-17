import { parseProviderResponseEvidence } from "../providers/responseEvidence";
import { decideNotebook, emptyNotebook } from "../dreaming/notebook";
import { capacityRetry } from "../dreaming/documentCompression";
import { dreamingReviewProgress } from "../dreaming/review";
import { planDreamingSettlement, type DreamingMemoryStage, type DreamingMemoryStore, type DreamingSettlementMode } from "./dreamingSettlement";
import { sha256Text } from "../application/sha256";
import {
  assertDreamingAttemptKey, assertDreamingMemoryConflict, assertDreamingReceipt, assertDreamingOutcome, assertDreamingSnapshot, mayRetryDreamingAttempt, sameDreamingTurn,
  type DreamingAttemptKey, type DreamingAttemptOutcome, type DreamingLease, type DreamingRun,
  type DreamingScope, type DreamingSnapshot, type DreamingResponseReceipt, type DreamingResponseValidation,
  type DreamingMemoryConflict,
} from "../dreaming/run";
import type { DreamingRunStore } from "./contracts/dreamingRepository";

const LEASE_MS = 30_000;

export class DreamingRuns {
  constructor(private readonly store: DreamingRunStore, private readonly clock = Date.now, private readonly memory?: DreamingMemoryStore) {}

  async notebook(scope: DreamingScope) {
    return await this.store.notebook?.(scope) ?? emptyNotebook();
  }

  async resizeNotebook(scope: DreamingScope, capacity: 512 | 1024, revision: number) {
    if (![512, 1024].includes(capacity) || !Number.isSafeInteger(revision) || revision < 0
      || !await this.store.resizeNotebook?.(scope, capacity, revision)) {
      throw new Error("Cannot change notebook capacity. Reload the current Viewer.");
    }
    return this.notebook(scope);
  }

  async settleNotebook(scope: DreamingScope, id: string, lease: DreamingLease, preflightFailed = false) {
    const current = await this.notebook(scope);
    const settle = (observed: typeof current) => this.owned(scope, id, lease, (run, now) => {
      const progress = dreamingReviewProgress(run);
      const base = run.snapshot.preparation?.notebook;
      const decision = preflightFailed && base && progress.correction && !progress.unvalidated
        ? decideNotebook(base, progress.correction) : progress.decision;
      if (!base || !decision || run.notebookResult) throw new Error("Missing pending notebook decision.");
      if (base.revision !== observed.revision || base.capacity !== observed.capacity) {
        run.notebookResult = { ...decision, status: "conflict", document: observed };
      } else {
        if (decision.status === "saved") decision.document.updatedAt = new Date(now).toISOString();
        run.notebookResult = decision;
      }
    });
    try {
      await settle(current);
    } catch (error) {
      // A concurrent publication between read and commit failed the atomic revision check.
      const latest = await this.notebook(scope);
      if (latest.revision === current.revision) throw error;
      await settle(latest);
    }
  }

  async list(scope: DreamingScope): Promise<DreamingRun[]> {
    const runs: DreamingRun[] = [];
    for (const id of await this.store.listIds(scope)) {
      const run = await this.get(scope, id);
      if (run) runs.push(run);
    }
    return runs;
  }

  async get(scope: DreamingScope, runId: string): Promise<DreamingRun | null> {
    const run = await this.store.get(scope, runId);
    if (!run) return null;
    assertDreamingSnapshot(run.snapshot);
    if (!Number.isSafeInteger(run.revision) || run.revision < 0
      || !Number.isSafeInteger(run.ownerEpoch) || run.ownerEpoch < 0
      || !Number.isSafeInteger(run.expiresAt) || run.expiresAt < 0
      || !["paused", "running", "cancelled"].includes(run.phase)
      || (run.phase === "running" ? !run.owner || run.expiresAt === 0 : run.owner !== null || run.expiresAt !== 0)
      || !Array.isArray(run.attempts) || run.attempts.length > (run.snapshot.preparation?.resources?.finalCompression ? 15 : run.snapshot.preparation?.notebook ? 13 : 12)) {
      throw new Error("Invalid Dreaming progress.");
    }
    const preceding = new Map<string, DreamingAttemptOutcome | null>();
    for (const attempt of run.attempts) {
      assertDreamingAttemptKey(attempt);
      if (attempt.operation === "hypotheses_repair" && !run.snapshot.preparation?.notebook) throw new Error("Unexpected notebook correction.");
      assertDreamingOutcome(attempt.outcome);
      const key = `${attempt.operation}:${attempt.turn}:${attempt.slot}`;
      const previous = preceding.get(`${attempt.operation}:${attempt.turn}:0`);
      if (attempt.slot === 2 && !capacityRetry(run, preceding.get(`${attempt.operation}:0:1`))) throw new Error("Unauthorized third attempt.");
      if (preceding.has(key) || !Number.isSafeInteger(attempt.ownerEpoch) || attempt.ownerEpoch < 1
        || attempt.ownerEpoch > run.ownerEpoch
        || (attempt.contractSha256 !== undefined && !/^[a-f0-9]{64}$/.test(attempt.contractSha256))
        || (attempt.outcome?.kind === "response_received" && attempt.outcome.receipt.contractSha256 !== attempt.contractSha256)
        || (attempt.guideDependency !== undefined && (attempt.operation !== "viewer_notes"
          || !attempt.guideDependency || (attempt.guideDependency.versionId !== null && typeof attempt.guideDependency.versionId !== "string")))
        || (attempt.slot === 1 && (previous === undefined || !mayRetryDreamingAttempt(previous)))) {
        throw new Error("Invalid Dreaming attempt ledger.");
      }
      preceding.set(key, attempt.outcome);
    }
    if (run.attempts.slice(0, -1).some(attempt => !attempt.outcome
      || attempt.outcome.kind === "dispatch_unknown"
      || (attempt.outcome.kind === "response_received" && !attempt.outcome.validation))) {
      throw new Error("Unresolved Dreaming attempt precedes another reservation.");
    }
    if (run.memoryConflict !== undefined) assertDreamingMemoryConflict(run.memoryConflict);
    if (await sha256Text(JSON.stringify(run.snapshot)) !== run.snapshotSha256) {
      throw new Error("Dreaming snapshot integrity check failed.");
    }
    return run;
  }

  async create(scope: DreamingScope, id: string, snapshot: DreamingSnapshot): Promise<DreamingRun> {
    if (!id || !scope.profileId || !scope.viewerId) throw new Error("Dreaming run and Viewer IDs are required.");
    scope = { profileId: scope.profileId, viewerId: scope.viewerId };
    // Project fields explicitly so runtime extras cannot become part of the frozen input.
    snapshot = {
      version: snapshot.version,
      language: snapshot.language,
      modelRoute: snapshot.modelRoute,
      sources: snapshot.sources.map(({ sessionId, eventId, text, sha256 }) =>
        ({ sessionId, eventId, text, ...(sha256 ? { sha256 } : {}) })),
      fieldGuideVersionId: snapshot.fieldGuideVersionId,
      viewerNotesVersionId: snapshot.viewerNotesVersionId,
      ...(snapshot.preparation ? { preparation: structuredClone(snapshot.preparation) } : {}),
    };
    assertDreamingSnapshot(snapshot);
    if (snapshot.preparation) {
      const frozen = snapshot.preparation;
      const documents = [frozen.memory.fieldGuide, frozen.memory.viewerNotes, frozen.lexicon];
      const hashed = [...documents.map(document => ({ text: document.content, sha256: document.sha256 })), ...snapshot.sources];
      if (frozen.route.credentialFingerprint.length === 0
        || frozen.memory.fieldGuide.versionId !== snapshot.fieldGuideVersionId
        || frozen.memory.viewerNotes.versionId !== snapshot.viewerNotesVersionId
        || !(await Promise.all(hashed.map(async item => await sha256Text(item.text) === item.sha256))).every(Boolean)) {
        throw new Error("Dreaming prepared input failed its integrity check.");
      }
    }
    const run: DreamingRun = {
      id, scope, snapshot, snapshotSha256: await sha256Text(JSON.stringify(snapshot)),
      createdAt: new Date(this.clock()).toISOString(), revision: 0, ownerEpoch: 0,
      owner: null, expiresAt: 0, phase: "paused", attempts: [],
    };
    if (!await this.store.insert(run)) throw new Error("Dreaming run already exists or its sources are unavailable.");
    return run;
  }

  private async change(scope: DreamingScope, id: string, update: (run: DreamingRun, time: number) => void) {
    const run = await this.get(scope, id);
    if (!run) throw new Error("Dreaming run not found.");
    const revision = run.revision;
    update(run, this.clock());
    run.revision++;
    if (!await this.store.replace(run, revision)) throw new Error("Dreaming run changed. Reload its persisted state.");
    return run;
  }

  async claim(scope: DreamingScope, id: string, owner: string): Promise<DreamingLease> {
    if (!owner) throw new Error("Dreaming owner is required.");
    const run = await this.change(scope, id, (run, now) => {
      if (run.phase === "cancelled" || run.memoryConflict || run.expiresAt > now) throw new Error("Dreaming run is unavailable.");
      run.owner = owner;
      run.ownerEpoch++;
      run.phase = "running";
      run.expiresAt = now + LEASE_MS;
    });
    return { owner, epoch: run.ownerEpoch };
  }

  private owned(scope: DreamingScope, id: string, lease: DreamingLease, update: (run: DreamingRun, now: number) => void) {
    return this.change(scope, id, (run, now) => {
      if (run.phase !== "running" || run.owner !== lease.owner
        || run.ownerEpoch !== lease.epoch || run.expiresAt <= now) throw new Error("Dreaming lease was lost.");
      update(run, now);
    });
  }

  async getMemorySettlement(scope: DreamingScope, id: string, stage: DreamingMemoryStage) {
    if (!this.memory) throw new Error("Dreaming memory settlement is unavailable.");
    return this.memory.result(scope, id, stage);
  }

  async checkMemoryBeforeDispatch(scope: DreamingScope, id: string, lease: DreamingLease, stage: DreamingMemoryStage): Promise<boolean> {
    if (!this.memory) throw new Error("Dreaming memory settlement is unavailable.");
    const run = await this.get(scope, id);
    if (!run?.snapshot.preparation || dreamingReviewProgress(run).state !== "done") {
      throw new Error("Dreaming memory needs an accepted review.");
    }
    if (run.memoryConflict) return false;
    const guide = stage === "viewer_notes" ? await this.memory.result(scope, id, "field_guide") : null;
    if (stage === "viewer_notes" && (!guide || guide.status === "conflict")) {
      throw new Error("Viewer Notes require the settled Field Guide.");
    }
    const frozen = run.snapshot.preparation.memory;
    const expected = {
      guideId: guide ? guide.versionId : frozen.fieldGuide.versionId,
      guideCapacity: frozen.fieldGuide.capacityTokens,
      notesId: frozen.viewerNotes.versionId,
      notesCapacity: frozen.viewerNotes.capacityTokens,
    };
    const observed = await this.memory.bases(run);
    const keys = stage === "field_guide" ? ["guideId", "guideCapacity"] as const : ["guideId", "notesId", "notesCapacity"] as const;
    const changes: DreamingMemoryConflict["changes"] = keys.filter(field => expected[field] !== observed[field])
      .map(field => ({ field, expected: expected[field], observed: observed[field] }));
    if (!changes.length) return true;
    await this.owned(scope, id, lease, (current, now) => {
      if (current.revision !== run.revision) throw new Error("Dreaming run changed. Reload its persisted state.");
      current.memoryConflict ??= { stage, detectedAt: new Date(now).toISOString(), changes };
    });
    return false;
  }

  async settleMemory(scope: DreamingScope, id: string, lease: DreamingLease, stage: DreamingMemoryStage, mode: DreamingSettlementMode = "apply") {
    if (!this.memory) throw new Error("Dreaming memory settlement is unavailable.");
    const existing = await this.memory.result(scope, id, stage);
    if (existing) return existing;
    const run = await this.get(scope, id);
    if (!run || run.phase !== "running" || run.owner !== lease.owner
      || run.ownerEpoch !== lease.epoch || run.expiresAt <= this.clock()) {
      throw new Error("Dreaming lease was lost.");
    }
    if (run.memoryConflict) throw new Error("Dreaming memory dispatch was blocked by a conflict.");
    const plan = await planDreamingSettlement(this.memory, run, stage, mode);
    try {
      return await this.memory.settle(run, plan);
    } catch (error) {
      // A transport error can be reported after commit.
      const committed = await this.memory.result(scope, id, stage);
      if (committed) return committed;
      throw error;
    }
  }

  async renew(scope: DreamingScope, id: string, lease: DreamingLease): Promise<void> {
    await this.owned(scope, id, lease, (run, now) => { run.expiresAt = now + LEASE_MS; });
  }

  async stop(scope: DreamingScope, id: string, lease: DreamingLease): Promise<void> {
    await this.owned(scope, id, lease, run => {
      run.owner = null;
      run.expiresAt = 0;
      run.phase = "paused";
    });
  }

  async cancel(scope: DreamingScope, id: string, expectedRevision?: number): Promise<void> {
    await this.change(scope, id, (run, now) => {
      if (expectedRevision !== undefined && run.revision !== expectedRevision) throw new Error("Dreaming run changed. Reload its persisted state.");
      if (run.expiresAt > now) throw new Error("Stop the Dreaming run before cancelling.");
      run.owner = null;
      run.expiresAt = 0;
      run.phase = "cancelled";
    });
  }

  async reserve(scope: DreamingScope, id: string, lease: DreamingLease, key: DreamingAttemptKey, contractSha256: string): Promise<void> {
    assertDreamingAttemptKey(key);
    if (typeof contractSha256 !== "string" || !/^[a-f0-9]{64}$/.test(contractSha256)) throw new Error("Invalid Dreaming request contract hash.");
    if (key.operation !== "review" && key.operation !== "hypotheses_repair" && this.memory && await this.memory.result(scope, id, key.operation)) {
      throw new Error("Dreaming memory stage is already settled.");
    }
    const guide = key.operation === "viewer_notes" && this.memory ? await this.memory.result(scope, id, "field_guide") : null;
    if (key.operation === "viewer_notes" && this.memory && (!guide || guide.status === "conflict")) {
      throw new Error("Viewer Notes require the settled Field Guide.");
    }
    await this.owned(scope, id, lease, run => {
      if (run.memoryConflict) throw new Error("Dreaming memory dispatch was blocked by a conflict.");
      if (run.attempts.some(attempt => !attempt.outcome || attempt.outcome.kind === "dispatch_unknown"
        || (attempt.outcome.kind === "response_received" && !attempt.outcome.validation))) {
        throw new Error("Resolve the uncertain Dreaming attempt before dispatch.");
      }
      if (key.operation !== "review" && key.operation !== "hypotheses_repair" && run.memorySettlements?.[key.operation]) {
        throw new Error("Dreaming memory stage is already settled.");
      }
      if (run.snapshot.preparation?.resources?.reviewProtocol === 1) {
        const review = dreamingReviewProgress(run);
        if (key.operation === "hypotheses_repair" ? review.state !== "ready" || review.correction === undefined || review.unvalidated
          : key.operation === "review" ? review.result || review.state !== "ready" || review.unvalidated
          || key.turn !== review.turn || key.slot !== review.slot : review.state !== "done") {
          throw new Error("Dreaming reservation is outside the frozen review sequence.");
        }
      }
      const attempts = run.attempts.filter(attempt => sameDreamingTurn(attempt, key));
      if (key.slot === 2 && !capacityRetry(run, attempts[1]?.outcome)) throw new Error("Third attempt requires a capacity error.");
      if (key.slot !== attempts.length || attempts.some(attempt => !mayRetryDreamingAttempt(attempt.outcome))) {
        throw new Error("Dreaming attempt was already reserved or is out of order.");
      }
      run.attempts.push({ operation: key.operation, turn: key.turn, slot: key.slot, ownerEpoch: lease.epoch, contractSha256, ...(guide ? { guideDependency: { versionId: guide.versionId } } : {}), outcome: null });
    });
  }

  async record(scope: DreamingScope, id: string, lease: DreamingLease, key: DreamingAttemptKey,
    outcome: Exclude<DreamingAttemptOutcome, { kind: "resolved_unknown" | "response_received" | "finished" }>): Promise<void> {
    await this.owned(scope, id, lease, run => {
      const attempt = run.attempts.find(attempt => sameDreamingTurn(attempt, key) && attempt.slot === key.slot);
      if (!attempt || attempt.outcome || attempt.ownerEpoch !== lease.epoch) throw new Error("Dreaming result does not match an active reservation.");
      if (outcome.kind === "failed" && ["output_limit", "invalid_output", "provider_failure"].includes(outcome.reason)) {
        assertDreamingOutcome(outcome);
        const evidence = parseProviderResponseEvidence(outcome.evidence);
        attempt.outcome = { kind: outcome.kind, reason: outcome.reason, ...(evidence ? { evidence } : {}) };
      } else if (outcome.kind === "dispatch_unknown") {
        attempt.outcome = { kind: outcome.kind };
      } else {
        throw new Error("Unsupported Dreaming attempt outcome.");
      }
    });
  }

  async recordResponse(scope: DreamingScope, id: string, lease: DreamingLease, key: DreamingAttemptKey,
    response: DreamingResponseReceipt): Promise<void> {
    await this.owned(scope, id, lease, run => {
      const attempt = run.attempts.find(attempt => sameDreamingTurn(attempt, key) && attempt.slot === key.slot);
      if (!attempt || attempt.outcome || attempt.ownerEpoch !== lease.epoch) {
        throw new Error("Dreaming response does not match an active reservation.");
      }
      assertDreamingReceipt(response);
      const { text, contractSha256, responseId, inputTokens, outputTokens } = response;
      const evidence = parseProviderResponseEvidence(response.evidence);
      if (contractSha256 !== attempt.contractSha256) throw new Error("Dreaming response contract does not match the reservation.");
      const outcome = { kind: "response_received" as const, receipt: { text, contractSha256, responseId, inputTokens, outputTokens, ...(evidence ? { evidence } : {}) } };
      assertDreamingOutcome(outcome);
      attempt.outcome = outcome;
    });
  }

  async validateResponse(scope: DreamingScope, id: string, lease: DreamingLease, key: DreamingAttemptKey,
    decision: DreamingResponseValidation): Promise<void> {
    await this.owned(scope, id, lease, run => {
      const attempt = run.attempts.find(attempt => sameDreamingTurn(attempt, key) && attempt.slot === key.slot);
      if (attempt?.outcome?.kind !== "response_received" || attempt.outcome.validation) {
        throw new Error("No Dreaming response awaits validation.");
      }
      const validation = decision.kind === "rejected"
        ? { kind: decision.kind, reason: decision.reason } : { kind: decision.kind };
      const outcome = { ...attempt.outcome, validation };
      assertDreamingOutcome(outcome);
      attempt.outcome = outcome;
    });
  }

  async resolveUnknown(scope: DreamingScope, id: string, lease: DreamingLease, key: DreamingAttemptKey, reason: string): Promise<void> {
    await this.owned(scope, id, lease, (run, now) => {
      const attempt = run.attempts.find(attempt => sameDreamingTurn(attempt, key) && attempt.slot === key.slot);
      if (!attempt || (attempt.outcome ? attempt.outcome.kind !== "dispatch_unknown" : attempt.ownerEpoch === lease.epoch)) {
        throw new Error("Dreaming attempt is not awaiting resolution.");
      }
      const outcome = { kind: "resolved_unknown" as const, decision: { reason, at: new Date(now).toISOString(), epoch: lease.epoch, prior: attempt.outcome ? "dispatch_unknown" as const : "reserved" as const } };
      assertDreamingOutcome(outcome);
      attempt.outcome = outcome;
    });
  }
}
