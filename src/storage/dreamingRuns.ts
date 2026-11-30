import { sha256Text } from "../application/sha256";
import {
  assertDreamingAttemptKey, assertDreamingSnapshot, assertDreamingText, sameDreamingTurn,
  type DreamingAttemptKey, type DreamingAttemptOutcome, type DreamingLease, type DreamingRun,
  type DreamingScope, type DreamingSnapshot,
} from "../dreaming/run";
import type { DreamingRunStore } from "./contracts/dreamingRepository";

const LEASE_MS = 30_000;

export class DreamingRuns {
  constructor(private readonly store: DreamingRunStore, private readonly clock = Date.now) {}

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
      || !Array.isArray(run.attempts) || run.attempts.length > 12) {
      throw new Error("Invalid Dreaming progress.");
    }
    const keys = new Set<string>();
    for (const attempt of run.attempts) {
      assertDreamingAttemptKey(attempt);
      const key = `${attempt.operation}:${attempt.turn}:${attempt.slot}`;
      if (keys.has(key) || !Number.isSafeInteger(attempt.ownerEpoch) || attempt.ownerEpoch < 1
        || attempt.ownerEpoch > run.ownerEpoch || (attempt.outcome !== null
          && !["finished", "failed", "dispatch_unknown", "resolved_unknown"].includes(attempt.outcome?.kind))) {
        throw new Error("Invalid Dreaming attempt ledger.");
      }
      keys.add(key);
    }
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
      sources: snapshot.sources.map(({ sessionId, eventId, text }) => ({ sessionId, eventId, text })),
      fieldGuideVersionId: snapshot.fieldGuideVersionId,
      viewerNotesVersionId: snapshot.viewerNotesVersionId,
    };
    assertDreamingSnapshot(snapshot);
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
      if (run.phase === "cancelled" || run.expiresAt > now) throw new Error("Dreaming run is unavailable.");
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

  async cancel(scope: DreamingScope, id: string): Promise<void> {
    await this.change(scope, id, (run, now) => {
      if (run.expiresAt > now) throw new Error("Stop the Dreaming run before cancelling.");
      run.owner = null;
      run.expiresAt = 0;
      run.phase = "cancelled";
    });
  }

  async reserve(scope: DreamingScope, id: string, lease: DreamingLease, key: DreamingAttemptKey): Promise<void> {
    assertDreamingAttemptKey(key);
    await this.owned(scope, id, lease, run => {
      if (run.attempts.some(attempt => !attempt.outcome || attempt.outcome.kind === "dispatch_unknown")) {
        throw new Error("Resolve the uncertain Dreaming attempt before dispatch.");
      }
      const attempts = run.attempts.filter(attempt => sameDreamingTurn(attempt, key));
      if (key.slot !== attempts.length || attempts.some(attempt => attempt.slot === key.slot || attempt.outcome?.kind === "finished")) {
        throw new Error("Dreaming attempt was already reserved or is out of order.");
      }
      run.attempts.push({ operation: key.operation, turn: key.turn, slot: key.slot, ownerEpoch: lease.epoch, outcome: null });
    });
  }

  async record(scope: DreamingScope, id: string, lease: DreamingLease, key: DreamingAttemptKey,
    outcome: Exclude<DreamingAttemptOutcome, { kind: "resolved_unknown" }>): Promise<void> {
    await this.owned(scope, id, lease, run => {
      const attempt = run.attempts.find(attempt => sameDreamingTurn(attempt, key) && attempt.slot === key.slot);
      if (!attempt || attempt.outcome || attempt.ownerEpoch !== lease.epoch) throw new Error("Dreaming result does not match an active reservation.");
      if (outcome.kind === "finished") {
        assertDreamingText(outcome.text);
        attempt.outcome = { kind: outcome.kind, text: outcome.text };
      } else if (outcome.kind === "failed" && ["output_limit", "invalid_output", "provider_failure"].includes(outcome.reason)) {
        attempt.outcome = { kind: outcome.kind, reason: outcome.reason };
      } else if (outcome.kind === "dispatch_unknown") {
        attempt.outcome = { kind: outcome.kind };
      } else {
        throw new Error("Unsupported Dreaming attempt outcome.");
      }
    });
  }

  async resolveUnknown(scope: DreamingScope, id: string, lease: DreamingLease, key: DreamingAttemptKey): Promise<void> {
    await this.owned(scope, id, lease, run => {
      const attempt = run.attempts.find(attempt => sameDreamingTurn(attempt, key) && attempt.slot === key.slot);
      if (!attempt || (attempt.outcome ? attempt.outcome.kind !== "dispatch_unknown" : attempt.ownerEpoch === lease.epoch)) {
        throw new Error("Dreaming attempt is not awaiting resolution.");
      }
      attempt.outcome = { kind: "resolved_unknown" };
    });
  }
}
