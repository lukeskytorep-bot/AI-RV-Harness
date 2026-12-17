import { repairedContent, repairMessages } from "./notebook";
import { dispatchDreamingAttempt, loadDreamingRun, withDreamingLease, type DreamingExecutionInput } from "./attemptExecution";
import { buildDreamingReviewMessages, dreamingReviewProgress, nextDreamingReviewTurn, parseDreamingReviewReply } from "./review";
import type { DreamingAttemptKey, DreamingResponseValidation, DreamingRun } from "./run";

function reviewDecision(run: DreamingRun, progress: ReturnType<typeof dreamingReviewProgress>, text: string): DreamingResponseValidation {
  try {
    if (progress.correction !== undefined) repairedContent(text, run.snapshot.preparation!.notebook!);
    else parseDreamingReviewReply(text, nextDreamingReviewTurn(run, progress));
    return { kind: "accepted" };
  } catch (error) {
    return { kind: "rejected", reason: error instanceof Error && error.message === "capacity" ? "capacity" : error instanceof SyntaxError ? "invalid_json" : "invalid_schema" };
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
      input.signal?.throwIfAborted();
      if (progress.state !== "ready") return progress;

      if (progress.decision) {
        await repository.dreaming.settleNotebook(scope, runId, lease);
        continue;
      }
      const key: DreamingAttemptKey = progress.correction !== undefined
        ? { operation: "hypotheses_repair", turn: 0, slot: 0 } : { operation: "review", turn: progress.turn, slot: progress.slot };
      if (progress.unvalidated?.outcome?.kind === "response_received") {
        await repository.dreaming.validateResponse(scope, runId, lease, key, reviewDecision(run, progress, progress.unvalidated.outcome.receipt.text));
      } else {
        await dispatchDreamingAttempt(input, lease, run, key, progress.correction !== undefined
          ? repairMessages(run.snapshot.preparation!.notebook!, progress.correction, run.snapshot.language === "pl")
          : buildDreamingReviewMessages(run, progress));
      }
    }
  });
}
