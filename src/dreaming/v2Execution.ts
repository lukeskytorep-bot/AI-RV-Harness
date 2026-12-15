import { readDreamingDocumentTask, validateDreamingV2Document } from "./v2Consolidation";
import { DreamingCapacityError, formatDreamingV2Diagnostic } from "./v2Diagnostics";
import { sha256Text } from "../application/sha256";
import { dispatchDreamingV2Attempt, DreamingV2MemoryConflict, DreamingV2PreflightRefusal, type DreamingV2ExecutionInput } from "./attemptExecution";
import { dreamingReviewProgress, nextDreamingReviewTurn, parseDreamingReviewReply } from "./review";
import { mayRetryDreamingAttempt, type DreamingLease } from "./run";
import { decodeDreamingV2ReviewJson, DREAMING_V2_NORMALIZER_VERSION } from "./v2Json";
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
    const aliasMap = run.snapshot.preparation.resources.aliasMap;
    const decoded = decodeDreamingV2ReviewJson(raw, aliasMap);
    parseDreamingReviewReply(raw, nextDreamingReviewTurn(run, progress), true, aliasMap);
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

export class InvalidDreamingCheckpoint extends Error {}

export async function acceptedReflection(run: DreamingV2Run) {
  const attempt = run.attempts.find(item => item.operation === "reflection"
    && item.outcome?.kind === "response_received" && item.outcome.validation?.kind === "accepted");
  if (attempt?.outcome?.kind !== "response_received" || attempt.outcome.validation?.kind !== "accepted") return undefined;
  const result = await validateDreamingV2Reply(run, "reflection", attempt.outcome.receipt.text);
  if (result.kind !== "accepted" || result.acceptedSha256 !== attempt.outcome.validation.acceptedSha256) {
    throw new InvalidDreamingCheckpoint("Invalid accepted Reflection checkpoint.");
  }
  return result;
}

export async function acceptedPlan(run: DreamingV2Run) {
  const prior = run.attempts.find(item => item.operation === "reconsideration"
    && item.outcome?.kind === "response_received" && item.outcome.validation?.kind === "accepted");
  if (prior?.operation !== "reconsideration" || prior.outcome?.kind !== "response_received"
    || prior.outcome.validation?.kind !== "accepted") return undefined;
  const reflection = await acceptedReflection(run);
  if (!reflection) throw new InvalidDreamingCheckpoint("Missing accepted Reflection checkpoint.");
  const result = await validateDreamingV2Reply(run, "reconsideration", prior.outcome.receipt.text, reflection?.reflection);
  if (result.kind !== "accepted" || result.acceptedSha256 !== prior.outcome.validation.acceptedSha256
    || !result.settlement || !result.plan) throw new InvalidDreamingCheckpoint("Invalid accepted Reconsideration checkpoint.");
  return { settlement: result.settlement, plan: result.plan, canonicalPlan: result.canonical };
}

/** Run or recover the analysis before activating any changes to Viewer documents. */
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
  if (initial.phase === "cancelled") throw new Error("Dreaming V2 run was cancelled.");
  const history = await store.history(scope);
  const committed = history.rows.find(row => row.runId === runId);
  if (committed) {
    const final = await acceptedPlan(initial);
    if (!final || committed.payload !== canonicalDreamingJson(final.settlement)) throw new Error("Dreaming V2 settlement checkpoint mismatch.");
    return { state: "settled", ...final } as const;
  }
  if (initial.preflightRefusal) return { state: "failed", reason: initial.preflightRefusal } as const;
  let primaryFailure = false;
  const lease = await store.claim(scope, runId, crypto.randomUUID());
  try {
    for (;;) {
      input.signal?.throwIfAborted();
      const run = await load();
      input.onRun?.(run);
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
            ...(result.repair ? { repair: result.repair } : {}),
            ...(result.omittedCandidates?.length ? { omittedCandidates: result.omittedCandidates } : {}),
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
    if (!(error instanceof DreamingV2PreflightRefusal)) { primaryFailure = true; throw error; }
    await store.updateLease(scope, runId, lease, "stop", error.code);
    return { state: "failed", reason: error.code } as const;
  } finally {
    try {
      const current = await store.get(scope, runId);
      if (current?.owner === lease.owner && current.ownerEpoch === lease.epoch && current.expiresAt > Date.now()) {
        await store.updateLease(scope, runId, lease, "stop");
      }
    } catch (cleanupError) {
      if (!primaryFailure) throw cleanupError;
    }
  }
}

/** Complete a freshly prepared V2 run, restarting from its last durable document checkpoint. */
export async function executeDreamingV2(input: DreamingV2ExecutionInput) {
  const { repository, scope, runId, signal } = input;
  const store = repository.dreamingV2;
  const analysis = await executeDreamingV2Analysis(input);
  if (analysis.state !== "settled") return analysis;
  const load = async () => {
    const run = await store.get(scope, runId);
    if (!run) throw new Error("Dreaming V2 run disappeared.");
    return run;
  };
  const initial = await load();
  const consolidationProtocol = initial.snapshot.preparation.resources.consolidationProtocol ?? 0;
  if (![1, 2, 3].includes(consolidationProtocol)) return analysis;
  const hasCompletedWork = (run: DreamingV2Run) => analysis.settlement.revisions.length > 0
    || Object.values(run.memoryV2 ?? {}).some(document => ["updated", "no_change"].includes(document.status));
  const refused = (run: DreamingV2Run, reason: NonNullable<DreamingV2Run["preflightRefusal"]>) =>
    ({ state: hasCompletedWork(run) ? "partial" : "failed", reason, documents: run.memoryV2 } as const);
  if (initial.preflightRefusal) return refused(initial, initial.preflightRefusal);

  const settled = (run: DreamingV2Run) => {
    const { field_guide: guide, viewer_notes: notes } = run.memoryV2 ?? {};
    if (guide?.status === "conflict" || notes?.status === "conflict") return { state: "conflict", documents: run.memoryV2 } as const;
    if (!notes || !guide) return undefined;
    const preserved = [guide, notes].some(document => document.status === "preserved");
    const deferred = [2, 3].includes(consolidationProtocol) && [guide, notes].some(document => (document.deferred?.length ?? 0) > 0 || document.blockedPromotionKeys.length > 0);
    const state = deferred ? "partial" : preserved ? hasCompletedWork(run) ? "partial" : "failed" : "completed";
    return { state, documents: run.memoryV2 } as const;
  };
  const existing = settled(initial);
  if (existing) return existing;
  signal?.throwIfAborted();
  let primaryFailure = false;
  const lease = await store.claim(scope, runId, crypto.randomUUID());
  try {
    for (;;) {
      signal?.throwIfAborted();
      const run = await load();
      input.onRun?.(run);
      const result = settled(run);
      if (result) return result;
      const stage = run.memoryV2?.field_guide ? "viewer_notes" : "field_guide";
      const { task } = await readDreamingDocumentTask(run, stage, analysis.canonicalPlan, run.memoryV2?.field_guide?.promotedKeys);
      const finish = async (mode: "apply" | "preserve_exhausted" | "skip" | "conflict") => {
        signal?.throwIfAborted();
        await store.settleMemory(scope, runId, lease, stage, analysis.canonicalPlan, mode);
      };
      if (!task.maintenance.length && !task.promotions.length) {
        await finish("skip");
        continue;
      }

      const attempts = run.attempts.filter(attempt => attempt.operation === stage);
      const prior = attempts.at(-1);
      const outcome = prior?.outcome;
      if (outcome === null || outcome?.kind === "dispatch_unknown") return { state: "uncertain" } as const;
      if (outcome?.kind === "response_received") {
        if (outcome.validation?.kind === "accepted") {
          await finish("apply");
          continue;
        }
        if (!outcome.validation) {
          const first = attempts[0].outcome;
          const previous = prior?.slot === 1 && first?.kind === "response_received" && first.validation?.kind === "rejected"
            ? first.receipt.text : undefined;
          const previousReason = prior?.slot === 1 && first?.kind === "response_received" && first.validation?.kind === "rejected"
            ? first.validation.reason : undefined;
          const result = await validateDreamingV2Document(run, stage, task, outcome.receipt.text, previous, previousReason, prior?.slot);
          signal?.throwIfAborted();
          await recordValidation(input, run, lease, result.validation);
          continue;
        }
      }
      if (prior?.slot === 1) {
        await finish("preserve_exhausted");
        continue;
      }
      try {
        await dispatchDreamingV2Attempt(input, lease, run, { operation: stage, turn: 0, slot: prior ? 1 : 0 },
          undefined, rejectionDiagnostic(prior), analysis.canonicalPlan);
      } catch (error) {
        if (!(error instanceof DreamingV2MemoryConflict)) throw error;
        await finish("conflict");
      }
    }
  } catch (error) {
    if (!(error instanceof DreamingV2PreflightRefusal)) { primaryFailure = true; throw error; }
    await store.updateLease(scope, runId, lease, "stop", error.code);
    return refused(await load(), error.code);
  } finally {
    try {
      const current = await store.get(scope, runId);
      if (current?.owner === lease.owner && current.ownerEpoch === lease.epoch && current.expiresAt > Date.now()) {
        await store.updateLease(scope, runId, lease, "stop");
      }
    } catch (cleanupError) {
      if (!primaryFailure) throw cleanupError;
    }
  }
}
