import { dispatchDreamingAttempt, loadDreamingRun, withDreamingLease, type DreamingExecutionInput } from "./attemptExecution";
import { buildDreamingReviewMessages, dreamingReviewProgress, nextDreamingReviewTurn, parseDreamingReviewReply } from "./review";
import type { DreamingAttemptKey, DreamingResponseValidation, DreamingRun } from "./run";

function reviewDecision(run: DreamingRun, progress: ReturnType<typeof dreamingReviewProgress>, text: string): DreamingResponseValidation {
  try {
    parseDreamingReviewReply(text, nextDreamingReviewTurn(run, progress));
    return { kind: "accepted" };
  } catch (error) {
    return { kind: "rejected", reason: error instanceof SyntaxError ? "invalid_json" : "invalid_schema" };
  }
}

export async function executeDreamingReview(input: DreamingExecutionInput & {
  onProgress?: (progress: ReturnType<typeof dreamingReviewProgress>) => void;
}) {
  const { repository, scope, runId } = input;
  input.signal?.throwIfAborted();
  const initial = dreamingReviewProgress(await loadDreamingRun(input));
  if (initial.state !== "ready") return initial;
  return withDreamingLease(input, async lease => {
    for (;;) {
      input.signal?.throwIfAborted();
      const run = await loadDreamingRun(input);
      const progress = dreamingReviewProgress(run);
      input.onProgress?.(progress);
      if (progress.state !== "ready") return progress;

      const key: DreamingAttemptKey = { operation: "review", turn: progress.turn, slot: progress.slot };
      if (progress.unvalidated?.outcome?.kind === "response_received") {
        await repository.dreaming.validateResponse(scope, runId, lease, key, reviewDecision(run, progress, progress.unvalidated.outcome.receipt.text));
      } else {
        await dispatchDreamingAttempt(input, lease, run, key, buildDreamingReviewMessages(run, progress));
      }
    }
  });
}
