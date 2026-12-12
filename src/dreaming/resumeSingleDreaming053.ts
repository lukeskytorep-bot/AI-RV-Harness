import type { AppRepository } from "../storage/repository";
import type { SingleDreamingScope } from "../storage/repository";
import { assertDreamingHeartbeatMs, runSingleDreaming053Lease, type LeasedDreamingContext } from "./runSingleDreaming053Lease";

/** FG-4B4 opt-in execution boundary for one already prepared contract-2 run.
 * Start is startSingleDreaming053 (insert paused). Resume claims a fresh native
 * epoch and keeps the SAME workflow-ownership interval across the provider
 * call, all checkpoint/settlement writes and lease release. Historical
 * 052 Resume, V2 hypothesis analysis and UI are NOT switched here. */
export async function resumeSingleDreaming053<T>(input: {
  repository: AppRepository;
  scope: SingleDreamingScope;
  runId: string;
  owner: string;
  heartbeatMs?: number;
  stopSignal?: AbortSignal;
  work: (context: LeasedDreamingContext) => Promise<T>;
}): Promise<{ value: T; runId: string }> {
  const scope = structuredClone(input.scope);
  const runId = input.runId;
  const owner = input.owner;
  const heartbeatMs = input.heartbeatMs;
  const work = input.work;
  const stopSignal = input.stopSignal;
  if (!scope.profileId || !scope.viewerId || !runId || !owner)
    throw Error("Missing owned contract-2 Dreaming context.");
  // P3-02: no native claim is allowed before validating driver options.
  assertDreamingHeartbeatMs(heartbeatMs);
  return input.repository.withWorkflowOwnership({
    profileId: scope.profileId,
    entity: {kind: "profile", id: scope.profileId, profileId: scope.profileId},
  }, async (owned, ownershipSignal) => {
    const writer = owned.singleDreaming053;
    if (!writer) throw Error("Native 053 Dreaming writer unavailable.");
    if (ownershipSignal.aborted || stopSignal?.aborted) throw Error("Dreaming ownership was stopped.");
    const existing = await writer.read(scope, runId);
    if (!existing || (existing.snapshot.version !== 1 && existing.snapshot.version !== 2)
      || existing.snapshot.fieldGuideContractVersion !== 2)
      throw Error("Cannot Resume a missing or legacy Dreaming run with contract 2.");
    const claimed = await writer.claim(scope, runId, owner, existing.revision);
    const signals = stopSignal ? [ownershipSignal, stopSignal] : [ownershipSignal];
    const combinedSignal = AbortSignal.any(signals);
    try {
      const result = await runSingleDreaming053Lease({
        store: writer, scope, run: claimed, owner, heartbeatMs, stopSignal: combinedSignal,
      }, work);
      return {value: result.value, runId: result.run.id};
    } catch (error) {
      // A failure before driver initialization must not strand an owned run.
      // The driver normally pauses itself. If it did not, only release the
      // exact owner/epoch still observed through the native CAS boundary.
      try {
        const latest = await writer.read(scope, runId);
        if (latest?.progress.phase === "running" && latest.progress.owner === owner
          && latest.progress.ownerEpoch === claimed.progress.ownerEpoch) {
          await writer.pause(scope, runId, latest.revision, owner, claimed.progress.ownerEpoch);
        }
      } catch { /* Lost ownership or failed native cleanup: preserve original error. */ }
      throw error;
    }
  });
}
