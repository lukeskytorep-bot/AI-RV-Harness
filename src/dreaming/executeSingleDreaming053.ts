import type { AppRepository } from "../storage/repository";
import { openLegacyDreaming053Resume } from "./legacyDreaming053Resume";
import type { SingleDreamingScope, SingleDreamingLegacySummary } from "../storage/repository";
import { executeDreamingReview } from "./reviewExecution";
import { dreamingReviewProgress } from "./review";
import { executeDreamingMemory, type DreamingMemoryProgress } from "./memoryExecution";
import { executeDreamingV2 } from "./v2Execution";
import { singleDreaming053ExecutionRepository } from "./singleDreaming053Compatibility";
import type { DreamingV2Run } from "./v2StorageContract";

export type SingleDreaming053ExecutionResult =
  | { version: 1; review: ReturnType<typeof dreamingReviewProgress>; memory?: DreamingMemoryProgress }
  | { version: 2; result: Awaited<ReturnType<typeof executeDreamingV2>> };

/** FG-4 final execution bridge. It reuses the mature V1/V2 protocol engines
 * while swapping ONLY their persistence boundary for the contract-2 journal.
 * The whole execution lives inside one application workflow-ownership fence;
 * individual Dreaming leases remain short-lived, renewable and resumable.
 * Re-running this function is Resume: both engines reconstruct phase from the
 * durable append-only attempt ledger and committed settlements. */
export async function executeSingleDreaming053(input: {
  repository: AppRepository;
  scope: SingleDreamingScope;
  runId: string;
  signal?: AbortSignal;
  legacy?: SingleDreamingLegacySummary;
  onV1Review?: (progress: ReturnType<typeof dreamingReviewProgress>) => void;
  onV1Memory?: (progress: DreamingMemoryProgress) => void;
  onV2Run?: (run: DreamingV2Run) => void;
}): Promise<SingleDreaming053ExecutionResult> {
  const scope = structuredClone(input.scope);
  const runId = input.runId;
  const historical = input.legacy && structuredClone(input.legacy);
  if (historical && (historical.id !== runId || historical.scope.profileId !== scope.profileId
    || historical.scope.viewerId !== scope.viewerId)) throw Error("Historical Dreaming scope changed.");
  if (!scope.profileId || !scope.viewerId || !runId) throw Error("Missing contract-2 Dreaming execution scope.");
  input.signal?.throwIfAborted();
  return input.repository.withWorkflowOwnership({
    profileId: scope.profileId,
    entity: {kind:"profile", id:scope.profileId, profileId:scope.profileId},
  }, async (owned, ownershipSignal) => {
    const writer = owned.singleDreaming053;
    if (!writer) throw Error("Native 053 Dreaming writer unavailable.");
    if (await owned.getFieldGuideStorageContractVersion?.() !== 2)
      throw Error("Dreaming 053 execution requires committed migration 053.");
    const signal = input.signal ? AbortSignal.any([input.signal, ownershipSignal]) : ownershipSignal;
    signal.throwIfAborted();
    const legacy = historical ? await openLegacyDreaming053Resume(owned, historical) : undefined;
    const persisted = legacy ? legacy.run : await writer.read(scope, runId);
    if (!persisted || (!legacy && persisted.snapshot.fieldGuideContractVersion !== 2))
      throw Error("Dreaming 053 run is missing or uses a legacy snapshot.");
    signal.throwIfAborted();
    if (persisted.progress.phase === "cancelled") throw Error("Dreaming run was cancelled.");
    const repository = await singleDreaming053ExecutionRepository(owned, legacy?.compatibility);
    if (persisted.snapshot.version === 1) {
      const execution = {repository, scope, runId, signal};
      const review = await executeDreamingReview({...execution, onProgress: input.onV1Review});
      signal.throwIfAborted();
      if (review.state !== "done") return {version:1, review};
      const memory = await executeDreamingMemory({...execution, onMemoryProgress: input.onV1Memory});
      return {version:1, review, memory};
    }
    if (persisted.snapshot.version === 2) {
      const modelRoute = persisted.snapshot.modelRoute;
      const language = persisted.snapshot.language;
      if (typeof modelRoute !== "string" || !modelRoute || (language !== "pl" && language !== "en"))
        throw Error("Invalid Dreaming V2 scope in frozen snapshot.");
      const result = await executeDreamingV2({
        repository, scope:{...scope, modelRoute, language}, runId, signal, onRun: input.onV2Run,
      });
      return {version:2, result};
    }
    throw Error("Unsupported Dreaming protocol version.");
  });
}
