import { DreamingCapacityError, formatDreamingV2Diagnostic } from "./v2Diagnostics";
import { sha256Text } from "../application/sha256";
import { dispatchDreamingV2Attempt, DreamingV2PreflightRefusal, type DreamingV2ExecutionInput } from "./attemptExecution";
import { dreamingReviewProgress, nextDreamingReviewTurn, parseDreamingReviewReply } from "./review";
import { mayRetryDreamingAttempt, type DreamingLease } from "./run";
import { decodeDreamingV2Json, DREAMING_V2_NORMALIZER_VERSION } from "./v2Json";
import { validateDreamingV2Reply } from "./v2Replies";
import {
  canonicalDreamingJson, DREAMING_V2_EXECUTION_PROTOCOL,
  type DreamingV2Attempt, type DreamingV2Run, type DreamingV2Validation,
} from "./v2StorageContract";

async function recordValidation(input: DreamingV2ExecutionInput, run: DreamingV2Run, lease: DreamingLease, validation: DreamingV2Validation) {
  const prior = run.attempts.at(-1);
  if (prior?.outcome?.kind !== "response_received" || prior.outcome.validation) throw new Error("Missing Dreaming V2 response receipt.");
  await input.repository.dreamingV2.saveAttempts(input.scope, run.id, lease, run.revision, [
    ...run.attempts.slice(0, -1), { ...prior, outcome: { ...prior.outcome, validation } },
  ]);
}

function rejectionDiagnostic(attempt?: DreamingV2Attempt) {
  const outcome = attempt?.outcome;
  return outcome?.kind === "response_received" && outcome.validation?.kind === "rejected" ? outcome.validation.diagnostic : undefined;
}

async function validateReview(run: DreamingV2Run, progress: ReturnType<typeof dreamingReviewProgress>, raw: string): Promise<DreamingV2Validation> {
  try {
    const decoded = decodeDreamingV2Json(raw);
    parseDreamingReviewReply(raw, nextDreamingReviewTurn(run, progress), true);
    const canonicalSha256 = await sha256Text(canonicalDreamingJson(decoded.value));
    return { kind: "accepted", acceptedSha256: canonicalSha256, normalization: {
      version: DREAMING_V2_NORMALIZER_VERSION, operations: decoded.operations,
      rawSha256: await sha256Text(raw), canonicalSha256,
    } };
  } catch (error) {
    if (error instanceof DreamingCapacityError) return { kind: "rejected", reason: "capacity",
      diagnostic: formatDreamingV2Diagnostic(run.snapshot.language, error.measurements, error.details) };
    return { kind: "rejected", reason: error instanceof SyntaxError ? "invalid_json" : "invalid_schema",
      diagnostic: formatDreamingV2Diagnostic(run.snapshot.language, [], [error instanceof Error ? error.message : "Invalid review result."]) };
  }
}

async function acceptedReflection(run: DreamingV2Run) {
  const attempt = run.attempts.find(item => item.operation === "reflection"
    && item.outcome?.kind === "response_received" && item.outcome.validation?.kind === "accepted");
  if (attempt?.outcome?.kind !== "response_received" || attempt.outcome.validation?.kind !== "accepted") return undefined;
  const result = await validateDreamingV2Reply(run, "reflection", attempt.outcome.receipt.text);
  if (result.kind !== "accepted" || result.acceptedSha256 !== attempt.outcome.validation.acceptedSha256) {
    throw new Error("Invalid accepted Reflection checkpoint.");
  }
  return result;
}

async function acceptedPlan(run: DreamingV2Run) {
  const prior = run.attempts.at(-1);
  if (prior?.operation !== "reconsideration" || prior.outcome?.kind !== "response_received"
    || prior.outcome.validation?.kind !== "accepted") return undefined;
  const reflection = await acceptedReflection(run);
  const result = await validateDreamingV2Reply(run, "reconsideration", prior.outcome.receipt.text, reflection?.reflection);
  if (result.kind !== "accepted" || result.acceptedSha256 !== prior.outcome.validation.acceptedSha256
    || !result.settlement || !result.plan) throw new Error("Invalid accepted Reconsideration checkpoint.");
  return { settlement: result.settlement, plan: result.plan, canonicalPlan: result.canonical };
}

/** Run the V2 analysis pipeline. Consolidation consumes its committed plan in D2-4. */
export async function executeDreamingV2Analysis(input: DreamingV2ExecutionInput) {
  const { repository, scope, runId } = input;
  const store = repository.dreamingV2;
  const load = async () => {
    const run = await store.get(scope, runId);
    if (!run || run.snapshot.preparation.resources.executionProtocol !== DREAMING_V2_EXECUTION_PROTOCOL) {
      throw new Error("A Dreaming V2 execution snapshot is required.");
    }
    return run;
  };
  input.signal?.throwIfAborted();
  const initial = await load();
  const history = await store.history(scope);
  const committed = history.rows.find(row => row.runId === runId);
  if (committed) {
    const final = await acceptedPlan(initial);
    if (!final || committed.payload !== canonicalDreamingJson(final.settlement)) throw new Error("Dreaming V2 settlement checkpoint mismatch.");
    return { state: "settled", ...final } as const;
  }
  if (initial.preflightRefusal) return { state: "failed", reason: initial.preflightRefusal } as const;
  const lease = await store.claim(scope, runId, crypto.randomUUID());
  try {
    for (;;) {
      input.signal?.throwIfAborted();
      const run = await load();
      const review = dreamingReviewProgress(run);
      const prior = run.attempts.at(-1);
      if (review.state === "failed") return { state: "failed", reason: review.failureReason } as const;
      if (review.state === "uncertain") return { state: "uncertain" } as const;
      if (review.state === "ready") {
        const outcome = review.unvalidated?.outcome;
        if (outcome?.kind === "response_received") {
          await recordValidation(input, run, lease, await validateReview(run, review, outcome.receipt.text));
        } else {
          await dispatchDreamingV2Attempt(input, lease, run, { operation: "review", turn: review.turn, slot: review.slot },
            undefined, rejectionDiagnostic(prior));
        }
        continue;
      }

      const final = await acceptedPlan(run);
      if (final) {
        input.signal?.throwIfAborted();
        await store.settle(scope, runId, lease, run.revision, final.settlement);
        return { state: "settled", ...final } as const;
      }
      const reflection = await acceptedReflection(run);
      const operation = reflection ? "reconsideration" : "reflection";
      if (prior?.operation === operation) {
        const outcome = prior.outcome;
        if (outcome?.kind === "response_received" && !outcome.validation) {
          const result = await validateDreamingV2Reply(run, operation, outcome.receipt.text, reflection?.reflection);
          await recordValidation(input, run, lease, result.kind === "accepted" ? {
            kind: "accepted", acceptedSha256: result.acceptedSha256, normalization: result.normalization,
          } : { kind: "rejected", reason: result.reason, diagnostic: result.diagnostic });
          continue;
        }
        if (outcome === null || outcome.kind === "dispatch_unknown") return { state: "uncertain" } as const;
        if (prior.slot === 1 || !mayRetryDreamingAttempt(outcome)) return { state: "failed", reason: rejectionDiagnostic(prior) } as const;
        await dispatchDreamingV2Attempt(input, lease, run, { operation, turn: 0, slot: 1 }, reflection?.canonical, rejectionDiagnostic(prior));
      } else {
        await dispatchDreamingV2Attempt(input, lease, run, { operation, turn: 0, slot: 0 }, reflection?.canonical);
      }
    }
  } catch (error) {
    if (!(error instanceof DreamingV2PreflightRefusal)) throw error;
    await store.updateLease(scope, runId, lease, "stop", error.code);
    return { state: "failed", reason: error.code } as const;
  } finally {
    const current = await store.get(scope, runId);
    if (current?.owner === lease.owner && current.ownerEpoch === lease.epoch && current.expiresAt > Date.now()) {
      await store.updateLease(scope, runId, lease, "stop");
    }
  }
}
