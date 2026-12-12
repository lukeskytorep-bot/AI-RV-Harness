import type {
  SingleDreamingRecord,
  SingleDreamingScope,
  SingleDreaming053Store,
} from "../storage/repository";

/** FG-4B4: leased operation driver, NOT the legacy Dreaming UI or a replacement
 * for native SQLite owner/epoch/expiry enforcement. All revision-changing
 * operations (including the heartbeat) are serialized within this driver.
 * Separate processes are fenced exclusively by the native dispatcher. */
export type LeasedDreamingContext = {
  signal: AbortSignal;
  checkpoint(attempts: unknown[]): Promise<SingleDreamingRecord>;
  settleMemory(stage: "field_guide" | "viewer_notes", plan: Record<string, unknown>,
    publishedVersionId: string | null): Promise<{ status: string; versionId: string | null }>;
  current(): SingleDreamingRecord;
};

export type LeasedDreamingStore = Pick<SingleDreaming053Store,
  "renew" | "checkpoint" | "settleMemory" | "pause">;

export type LeasedDreamingOptions = {
  store: LeasedDreamingStore;
  scope: SingleDreamingScope;
  run: SingleDreamingRecord;
  owner: string;
  /** Use a period materially shorter than the 30-second native lease. */
  heartbeatMs?: number;
  stopSignal?: AbortSignal;
};

/** Validate before an ownership claim, not after a lease has been acquired. */
export function assertDreamingHeartbeatMs(heartbeatMs: number | undefined): void {
  const period = heartbeatMs ?? 8_000;
  if (!Number.isFinite(period) || period < 1 || period >= 15_000)
    throw Error("Invalid Dreaming heartbeat interval.");
}

export class DreamingSettlementConflict extends Error {
  constructor() {
    super("Dreaming settlement conflict: publication must stop and require manual review.");
    this.name = "DreamingSettlementConflict";
  }
}

export class DreamingLeaseLost extends Error {
  constructor(message = "Dreaming ownership was lost; publication stopped.") {
    super(message);
    this.name = "DreamingLeaseLost";
  }
}

/** Runs a single provider/workflow segment. The callback MUST use this context
 * for every checkpoint and settlement, and pass `signal` to cancellable provider
 * calls. The returned run is paused (not cancelled); later Resume must claim a
 * NEW epoch. No operations are retried after a lease/CAS failure. */
export async function runSingleDreaming053Lease<T>(
  options: LeasedDreamingOptions,
  work: (context: LeasedDreamingContext) => Promise<T>,
): Promise<{ value: T; run: SingleDreamingRecord }> {
  // Freeze public input before the first await or scheduled callback.
  const store = options.store;
  const stopSignal = options.stopSignal;
  const scope = structuredClone(options.scope);
  const owner = options.owner;
  const original = structuredClone(options.run);
  assertDreamingHeartbeatMs(options.heartbeatMs);
  const heartbeatMs = options.heartbeatMs ?? 8_000;
  if (!scope.profileId || !scope.viewerId || !original.id || !owner
    || original.scope.profileId !== scope.profileId || original.scope.viewerId !== scope.viewerId
    || original.progress.phase !== "running" || original.progress.owner !== owner
    || !Number.isSafeInteger(original.progress.ownerEpoch) || original.progress.ownerEpoch <= 0
    || !Number.isSafeInteger(original.revision) || original.revision < 0
) {
    throw Error("Invalid or unowned Dreaming lease driver input.");
  }
  if (stopSignal?.aborted) {
    // Ownership was claimed immediately before STOP. Release it explicitly;
    // otherwise a run could remain busy for the full 30-second lease.
    try { await store.pause(scope, original.id, original.revision, owner, original.progress.ownerEpoch); }
    catch { throw new DreamingLeaseLost("Could not release a stopped Dreaming lease."); }
    throw stopSignal.reason ?? Error("Dreaming stopped.");
  }

  const abort = new AbortController();
  let current = original;
  let loss: unknown = null;
  let serial: Promise<void> = Promise.resolve();
  const epoch = original.progress.ownerEpoch;
  let stopRequested = false;
  const stop = () => { stopRequested = true; abort.abort(stopSignal?.reason ?? Error("Dreaming stopped.")); };
  stopSignal?.addEventListener("abort", stop, { once: true });

  // A rejected operation poisons the entire driver, but not the serialization
  // tail. This allows cleanup to wait for an in-flight native operation.
  const execute = <R>(task: () => Promise<R>): Promise<R> => {
    const running = serial.then(async () => {
      if (loss !== null) throw new DreamingLeaseLost();
      if (abort.signal.aborted) throw abort.signal.reason ?? Error("Dreaming stopped.");
      try { return await task(); }
      catch (error) {
        loss = error;
        if (!abort.signal.aborted) abort.abort(new DreamingLeaseLost());
        throw error;
      }
    });
    serial = running.then(() => undefined, () => undefined);
    return running;
  };

  const renew = (): Promise<void> => execute(async () => {
    current = await store.renew(scope, original.id, current.revision, owner, epoch);
    if (current.progress.owner !== owner || current.progress.ownerEpoch !== epoch || current.progress.phase !== "running")
      throw new DreamingLeaseLost();
  });
  const context: LeasedDreamingContext = {
    signal: abort.signal,
    current: () => structuredClone(current),
    checkpoint: (attempts) => {
      const fixedAttempts = structuredClone(attempts);
      return execute(async () => {
        current = await store.checkpoint(scope, original.id, current.revision, owner, epoch, fixedAttempts);
        return structuredClone(current);
      });
    },
    settleMemory: (stage, plan, publishedVersionId) => {
      const fixedStage = stage;
      const fixedPlan = structuredClone(plan);
      const fixedVersionId = publishedVersionId;
      return execute(async () => {
        const result = await store.settleMemory(scope, original.id, current.revision,
          owner, epoch, fixedStage, fixedPlan, fixedVersionId);
        if (result.status === "conflict") throw new DreamingSettlementConflict();
        if (!["updated", "no_change", "preserved"].includes(result.status))
          throw Error("Unknown Dreaming settlement status; publication stopped.");
        return result;
      });
    },
  };

  // Never rely on heartbeat to finish a provider call: abort is propagated
  // immediately, then every queued native operation is drained before pause.
  let notifyAbort: (() => void) | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    notifyAbort = () => reject(abort.signal.reason ?? Error("Dreaming stopped."));
    abort.signal.addEventListener("abort", notifyAbort, { once: true });
  });
  const timer = setInterval(() => {
    if (!abort.signal.aborted) {
      void renew().catch(() => { /* loss already captured and signalled */ });
    }
  }, heartbeatMs);

  let failure: unknown = null;
  let value: T | undefined;
  let completed = false;
  try {
    // Attach a rejection handler to prevent a late provider failure from
    // becoming unhandled after STOP wins the race.
    const provider = Promise.resolve().then(() => work(context));
    value = await Promise.race([provider, interrupted]);
    // A final native round-trip proves the lease did not silently expire
    // after the last scheduled heartbeat, before releasing the run.
    await renew();
    // STOP can arrive while the final native renewal is still in-flight.
    if (stopRequested || stopSignal?.aborted)
      throw stopSignal?.reason ?? Error("Dreaming stopped.");
    completed = true;
  } catch (error) {
    failure = error;
  } finally {
    clearInterval(timer);
    abort.signal.removeEventListener("abort", notifyAbort!);
    stopSignal?.removeEventListener("abort", stop);
    if (!abort.signal.aborted) abort.abort(Error("Dreaming segment finished."));
    await serial;
    if (loss === null && current.progress.phase === "running") {
      try {
        current = await store.pause(scope, original.id, current.revision, owner, epoch);
      } catch (error) {
        loss = error;
      }
    }
  }
  if (loss !== null) throw new DreamingLeaseLost();
  if (!completed) throw failure ?? Error("Dreaming work did not finish.");
  // Cleanup can itself await a native pause. STOP during that await wins too.
  // Do not roll back an already committed settlement; only the segment result
  // changes to STOP, and any subsequent work is forbidden.
  if (stopRequested || stopSignal?.aborted)
    throw stopSignal?.reason ?? Error("Dreaming stopped.");
  return { value: value as T, run: structuredClone(current) };
}
