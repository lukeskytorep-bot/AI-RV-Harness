import { withDreamingLease, type DreamingExecutionInput } from "./attemptExecution";
import { dreamingMemoryProgress } from "./memoryExecution";
import { dreamingReviewProgress } from "./review";
import { sameDreamingTurn, type DreamingAttemptKey, type DreamingRun } from "./run";

export async function inspectDreamingRun(input: DreamingExecutionInput, run: DreamingRun) {
  const review = run.snapshot.preparation?.resources.reviewProtocol === 1 ? dreamingReviewProgress(run) : undefined;
  const memory = review?.state === "done" ? await dreamingMemoryProgress(input, run) : undefined;
  const progress = memory?.state ?? review?.state ?? ("legacy" as const);
  const state = run.phase === "cancelled" ? "cancelled" as const
    : run.phase === "running" && run.expiresAt > Date.now() ? "running" as const
    : progress === "pending" || progress === "ready" ? "paused" as const
    : progress;
  const last = run.attempts.at(-1);
  const retry = state === "uncertain" && last?.slot === 0 && (!last.outcome || last.outcome.kind === "dispatch_unknown")
    ? { operation: last.operation, turn: last.turn, slot: last.slot } : undefined;
  return { run, state, review, memory, retry, canCancel: !["cancelled", "running", "complete", "partial"].includes(state) };
}

export async function approveDreamingRetry(input: DreamingExecutionInput, key: DreamingAttemptKey, reason: string) {
  if (key.slot !== 0) throw new Error("No Dreaming retry slot remains.");
  return withDreamingLease(input, async lease => {
    const { repository, scope, runId } = input;
    const run = await repository.dreaming.get(scope, runId);
    const last = run?.attempts.at(-1);
    if (!last || !sameDreamingTurn(last, key) || last.slot !== key.slot
      || (last.outcome && last.outcome.kind !== "dispatch_unknown")) {
      throw new Error("The Dreaming attempt changed. Reload the run before authorizing a retry.");
    }
    await repository.dreaming.resolveUnknown(scope, runId, lease, key, reason.trim());
  });
}
