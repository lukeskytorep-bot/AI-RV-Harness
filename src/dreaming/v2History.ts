import { matchesDreamingEvidenceHistory } from "./v2EvidenceHistory";
import { dreamingReviewProgress } from "./review";
import { mayRetryDreamingAttempt } from "./run";
import { acceptedPlan, acceptedReflection } from "./v2Execution";
import { hypothesisScope, readCanonicalDreamingJson, type DreamingV2Run, type HypothesisSettlement } from "./v2StorageContract";
import type { DreamingV2ExecutionInput } from "./attemptExecution";
import type { DreamingV2SettlementRow } from "../storage/dreamingV2";
import { decodeDreamingV2Json, decodeDreamingV2MemoryJson } from "./v2Json";

export type DreamingV2State = "cancelled" | "conflict" | "complete" | "partial" | "failed" | "running" | "legacy" | "uncertain" | "paused";

export function dreamingV2State(run: DreamingV2Run, rows: DreamingV2SettlementRow[], now = Date.now()): DreamingV2State {
  const review = run.snapshot.preparation.resources.executionProtocol === 1 ? dreamingReviewProgress(run) : undefined;
  const own = rows.filter(row => row.runId === run.id);
  const analysis = own.find(row => !row.stage);
  const catalogChanged = analysis && analysis.baseSha256 !== analysis.resultSha256;
  const guide = run.memoryV2?.field_guide;
  const notes = run.memoryV2?.viewer_notes;
  const successful = catalogChanged || [guide, notes].some(result => result?.status === "updated" || result?.status === "no_change");
  const last = run.attempts.at(-1);
  const outcome = last?.outcome;
  if (run.phase === "cancelled") return "cancelled";
  if (run.memoryConflict || guide?.status === "conflict" || notes?.status === "conflict") return "conflict";
  if (guide && notes) {
    const deferred = [guide, notes].some(result => (result.deferred?.length ?? 0) > 0 || result.blockedPromotionKeys.length > 0);
    if (deferred) return "partial";
    return guide.status === "preserved" || notes.status === "preserved" ? (successful ? "partial" : "failed") : "complete";
  }
  if (run.preflightRefusal) return successful ? "partial" : "failed";
  if (!analysis && (!matchesDreamingEvidenceHistory(run.snapshot.hypothesisEvidence, rows)
    || (rows.length > 0 && rows.at(-1)?.resultSha256 !== run.snapshot.hypotheses.sha256))) return "conflict";
  if (run.phase === "running" && run.expiresAt > now) return "running";
  if (![1, 2, 3].includes(run.snapshot.preparation.resources.consolidationProtocol ?? 0)) return "legacy";
  if (last && (outcome === null || outcome?.kind === "dispatch_unknown")) return "uncertain";
  if (review?.state === "failed" || (last?.slot === 1 && (last.operation === "reflection" || last.operation === "reconsideration")
    && mayRetryDreamingAttempt(outcome ?? null))) return "failed";
  return "paused";
}

export async function inspectDreamingV2Run(input: DreamingV2ExecutionInput, run: DreamingV2Run, rows?: DreamingV2SettlementRow[]) {
  const history = rows ?? (await input.repository.dreamingV2.history(input.scope)).rows;
  const state = dreamingV2State(run, history);
  const settlements = history.filter(row => row.runId === run.id).map(row => ({
    ...row, result: readCanonicalDreamingJson<HypothesisSettlement>(row.payload),
  }));
  const last = run.attempts.at(-1);
  const retry = state === "uncertain" && last?.slot === 0;
  const review = run.snapshot.preparation.resources.executionProtocol === 1 ? dreamingReviewProgress(run) : undefined;
  const [reflection, plan] = run.snapshot.preparation.resources.executionProtocol === 1
    ? await Promise.all([acceptedReflection(run), acceptedPlan(run)]) : [];
  const documents = (["field_guide", "viewer_notes"] as const).map(stage => {
    const result = run.memoryV2?.[stage];
    const accepted = run.attempts.find(attempt => attempt.operation === stage
      && attempt.outcome?.kind === "response_received" && attempt.outcome.validation?.kind === "accepted");
    const proposal = accepted?.outcome?.kind === "response_received"
      ? ([2, 3].includes(run.snapshot.preparation.resources.consolidationProtocol ?? 0)
        ? decodeDreamingV2Json(accepted.outcome.receipt.text).value : decodeDreamingV2MemoryJson(accepted.outcome.receipt.text, stage).value) : undefined;
    const rationale = typeof proposal?.changeSummary === "string" ? proposal.changeSummary
      : typeof proposal?.summary === "string" ? proposal.summary : undefined;
    return { stage, result, rationale: result ? rationale : undefined,
      promoted: settlements.find(item => item.stage === stage)?.result.revisions ?? [] };
  });
  return { variant: 2 as const, run, state, review, reflection: reflection?.reflection, analysis: plan?.plan, settlements,
    documents, retry, canCancel: !["cancelled", "running", "complete", "partial"].includes(state) };
}

export function dreamingV2Input(repository: DreamingV2ExecutionInput["repository"], run: DreamingV2Run) {
  return { repository, scope: hypothesisScope(run), runId: run.id };
}
