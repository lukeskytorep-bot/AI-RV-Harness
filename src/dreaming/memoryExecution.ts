import { LEARNING_PROPOSAL_SLOTS } from "../aiCenter/learningExecution";
import { sha256Text } from "../application/sha256";
import { dreamingGuideLanguage, type DreamingMemoryStage } from "../storage/dreamingSettlement";
import { dispatchDreamingAttempt, loadDreamingRun, withDreamingLease, type DreamingExecutionInput } from "./attemptExecution";
import { buildDreamingMemoryMessages, validateDreamingMemoryReply, type SettledGuideInput } from "./memoryProposals";
import { assertDreamingReviewPlan, dreamingReviewProgress } from "./review";
import { mayRetryDreamingAttempt, type DreamingSettlementResult } from "./run";

type MemoryResults = Partial<Record<DreamingMemoryStage, DreamingSettlementResult>>;

export interface DreamingMemoryProgress {
  state: "pending" | "uncertain" | "conflict" | "complete" | "partial" | "failed";
  stage?: DreamingMemoryStage;
  results: MemoryResults;
}

function status(results: MemoryResults): DreamingMemoryProgress {
  if (results.field_guide?.status === "conflict") return { state: "conflict", stage: "field_guide", results };
  if (results.viewer_notes?.status === "conflict") return { state: "conflict", stage: "viewer_notes", results };
  if (!results.field_guide || !results.viewer_notes) {
    return { state: "pending", stage: results.field_guide ? "viewer_notes" : "field_guide", results };
  }
  const preserved = Object.values(results).filter(result => result.status === "preserved").length;
  return { state: preserved === 2 ? "failed" : preserved === 1 ? "partial" : "complete", results };
}

export async function dreamingMemoryProgress(input: DreamingExecutionInput): Promise<DreamingMemoryProgress> {
  const { repository, scope, runId } = input;
  const store = repository.dreaming;
  const [fieldGuide, notes] = await Promise.all([
    store.getMemorySettlement(scope, runId, "field_guide"), store.getMemorySettlement(scope, runId, "viewer_notes"),
  ]);
  const results: MemoryResults = { ...(fieldGuide ? { field_guide: fieldGuide } : {}), ...(notes ? { viewer_notes: notes } : {}) };
  const progress = status(results);
  if (progress.state === "pending") {
    const run = await loadDreamingRun(input);
    const attempt = run.attempts.filter(item => item.operation === progress.stage).at(-1);
    if (attempt && (!attempt.outcome || attempt.outcome.kind === "dispatch_unknown"
      || (attempt.slot === 1 && attempt.outcome.kind === "resolved_unknown"))) {
      return { ...progress, state: "uncertain" };
    }
  }
  return progress;
}

async function exactSettledGuide(input: DreamingExecutionInput, result: DreamingSettlementResult): Promise<SettledGuideInput> {
  const run = await loadDreamingRun(input);
  const { fieldGuide } = assertDreamingReviewPlan(run).memory;
  if (result.status !== "updated") {
    if (result.versionId !== fieldGuide.versionId || result.status === "conflict") {
      throw new Error("Dreaming Field Guide settlement conflicts with its frozen version.");
    }
    return { ...result, content: fieldGuide.content, sha256: fieldGuide.sha256 };
  }
  const history = await input.repository.listFieldGuideVersions(run.scope.viewerId, dreamingGuideLanguage(run));
  const exact = history.find(version => version.id === result.versionId);
  if (!exact || exact.sourceSnapshot.sourceKind !== "dreaming" || exact.sourceSnapshot.dreamingRunId !== run.id
    || exact.sourceSnapshot.dreamingSnapshotSha256 !== run.snapshotSha256
    || await sha256Text(exact.content) !== exact.contentSha256) {
    throw new Error("Dreaming could not verify the exact settled Field Guide.");
  }
  return { ...result, content: exact.content, sha256: exact.contentSha256 };
}

export async function executeDreamingMemory(input: DreamingExecutionInput & {
  onMemoryProgress?: (progress: DreamingMemoryProgress) => void;
}): Promise<DreamingMemoryProgress> {
  const { repository, scope, runId } = input;
  const store = repository.dreaming;
  const review = dreamingReviewProgress(await loadDreamingRun(input));
  if (review.state !== "done" || !review.result) throw new Error("Dreaming memory needs an accepted review.");
  const sourceIds = review.result.sourceIds;
  const initial = await dreamingMemoryProgress(input);
  if (initial.state !== "pending") return initial;
  return withDreamingLease(input, async lease => {
    for (;;) {
      input.signal?.throwIfAborted();
      const progress = await dreamingMemoryProgress(input);
      input.onMemoryProgress?.(progress);
      if (progress.state !== "pending") return progress;
      const stage = progress.stage!;
      const run = await loadDreamingRun(input);
      const frozen = assertDreamingReviewPlan(run).memory;
      const attempts = run.attempts.filter(item => item.operation === stage);
      const last = attempts.at(-1);
      const outcome = last?.outcome;

      if (last && outcome?.kind === "response_received" && !outcome.validation) {
        await store.validateResponse(scope, runId, lease, last, validateDreamingMemoryReply(run, stage, outcome.receipt.text, sourceIds));
        continue;
      }
      if (outcome?.kind === "response_received" && outcome.validation?.kind === "accepted") {
        await store.settleMemory(scope, runId, lease, stage);
        continue;
      }
      const slot = LEARNING_PROPOSAL_SLOTS[attempts.length];
      if (slot === undefined) {
        await store.settleMemory(scope, runId, lease, stage, "preserve_exhausted");
        continue;
      }
      if (last && !mayRetryDreamingAttempt(outcome ?? null)) throw new Error("Dreaming memory attempt cannot be retried.");
      const guide = stage === "viewer_notes" && progress.results.field_guide
        ? await exactSettledGuide(input, progress.results.field_guide) : undefined;
      const matchesBases = async () => {
        const bases = await store.getMemoryBases(scope, runId);
        return stage === "field_guide"
          ? bases.guideId === frozen.fieldGuide.versionId && bases.guideCapacity === frozen.fieldGuide.capacityTokens
          : Boolean(guide && bases.guideId === guide.versionId && bases.notesId === frozen.viewerNotes.versionId
            && bases.notesCapacity === frozen.viewerNotes.capacityTokens);
      };
      if (!await matchesBases()) return { ...progress, state: "conflict" };
      await dispatchDreamingAttempt(input, lease, run, { operation: stage, turn: 0, slot },
        buildDreamingMemoryMessages(run, stage, review, guide, outcome),
        async () => { if (!await matchesBases()) throw new Error("Dreaming memory base changed before dispatch."); });
    }
  });
}
