import { dreamingEvidenceHistoryHead } from "../dreaming/v2EvidenceHistory";
import { inspectDreamingV2Run } from "../dreaming/v2History";
import type { DreamingV2ExecutionInput } from "../dreaming/attemptExecution";
import { inspectDreamingRun } from "../dreaming/history";
import type { DreamingExecutionInput } from "../dreaming/attemptExecution";
import { isTauriRuntime } from "../storage";
import { chooseDirectory } from "../storage/native";
import { writeExportPackage } from "./native";

import type { AppRepository, SingleDreamingLegacySummary } from "../storage/repository";
import type { DreamingRun } from "../dreaming/run";
import type { DreamingV2Run } from "../dreaming/v2StorageContract";

function assertLegacyExportProof(run: DreamingRun | DreamingV2Run, proof?: SingleDreamingLegacySummary) {
  if (!proof) return;
  if ("fieldGuideContractVersion" in run.snapshot || run.persistedSnapshotSha256 !== undefined
    || run.id !== proof.id || run.scope.profileId !== proof.scope.profileId || run.scope.viewerId !== proof.scope.viewerId
    || run.snapshot.version !== proof.version || run.snapshot.modelRoute !== proof.modelRoute
    || run.snapshot.language !== proof.language || run.snapshotSha256 !== proof.snapshotSha256
    || run.revision !== proof.revision) {
    throw new Error("Historical Dreaming record changed. Reopen the history and try again.");
  }
}

export async function dreamingExport(input: DreamingExecutionInput, proof?: SingleDreamingLegacySummary) {
  const { repository, scope, runId } = input;
  const run = await repository.dreaming.get(scope, runId);
  if (!run) throw new Error("Dreaming run not found.");
  assertLegacyExportProof(run, proof);
  const { state, review, memory } = await inspectDreamingRun(input, run);
  const latest = await repository.dreaming.get(scope, runId);
  if (latest?.revision !== run.revision || latest.snapshotSha256 !== run.snapshotSha256) {
    throw new Error("Dreaming progress changed during export. Reopen the run and try again.");
  }
  const { preparation, ...snapshot } = run.snapshot;
  const route = preparation?.route;
  const { provider, modelId, capabilities, streamingMode, customOutputTokenField } = route ?? {};
  const content = JSON.stringify({
    format: "ai-rv-harness-dreaming", version: 1, id: run.id, scope: run.scope, createdAt: run.createdAt,
    revision: run.revision, phase: run.phase, state, originalSnapshotSha256: run.snapshotSha256,
    snapshot: { ...snapshot, ...(preparation && {
      preparation: { version: preparation.version, memory: preparation.memory, lexicon: preparation.lexicon,
        resources: preparation.resources, route: { provider, modelId, capabilities, streamingMode, customOutputTokenField } },
    }) },
    attempts: run.attempts,
    review: review && { state: review.state, turn: review.turn, slot: review.slot, batch: review.batch,
      failureReason: review.failureReason, summaries: review.summaries, result: review.result,
      reads: review.reads, suppliedSessions: [...review.suppliedSessions] },
    memory,
  }, null, 2) + "\n";
  return { fileName: `dreaming-${run.id.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`, content };
}

export async function dreamingV2Export(input: DreamingV2ExecutionInput, proof?: SingleDreamingLegacySummary) {
  const { repository, scope, runId } = input;
  const store = repository.dreamingV2;
  const history = await store.history(scope);
  const head = dreamingEvidenceHistoryHead(history.rows);
  const run = await store.get(scope, runId);
  if (!run) throw new Error("Dreaming V2 run not found.");
  assertLegacyExportProof(run, proof);
  const details = await inspectDreamingV2Run(input, run, history.rows);
  const latest = await store.get(scope, runId);
  const latestHistory = await store.history(scope);
  const latestHead = dreamingEvidenceHistoryHead(latestHistory.rows);
  if (latest?.revision !== run.revision || latest.snapshotSha256 !== run.snapshotSha256
    || latestHistory.catalog.sha256 !== history.catalog.sha256 || latestHead.count !== head.count
    || latestHead.lastRunId !== head.lastRunId || latestHead.lastSha256 !== head.lastSha256) {
    throw new Error("Dreaming progress changed during export. Reopen the run and try again.");
  }
  const { preparation, ...snapshot } = run.snapshot;
  const { provider, modelId, capabilities, streamingMode, customOutputTokenField } = preparation.route;
  const { state, review, reflection, analysis, settlements, documents } = details;
  return { fileName: `dreaming-v2-${run.id.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`, content: JSON.stringify({
    format: "ai-rv-harness-dreaming", version: 2, id: run.id, scope, createdAt: run.createdAt,
    revision: run.revision, phase: run.phase, state, originalSnapshotSha256: run.snapshotSha256,
    snapshot: { ...snapshot, preparation: { ...preparation,
      route: { provider, modelId, capabilities, streamingMode, customOutputTokenField } } },
    attempts: run.attempts, preflightRefusal: run.preflightRefusal, memoryConflict: run.memoryConflict,
    review: review && { ...review, suppliedSessions: [...review.suppliedSessions] }, reflection, analysis, settlements, documents,
    attemptsUsed: run.attempts.length,
  }, null, 2) + "\n" };
}

export function legacyDreamingExport(repository: AppRepository, summary: SingleDreamingLegacySummary) {
  const proof = structuredClone(summary);
  const input = { repository, runId: proof.id, scope: proof.scope };
  return proof.version === 1
    ? dreamingExport(input, proof)
    : dreamingV2Export({ ...input, scope: { ...input.scope, modelRoute: proof.modelRoute, language: proof.language } }, proof);
}

export async function saveLegacyDreamingExport(repository: AppRepository, summary: SingleDreamingLegacySummary, title: string) {
  await saveDreamingFile(await legacyDreamingExport(repository, summary), title);
}

export async function saveDreamingV2Export(input: DreamingV2ExecutionInput, title: string) {
  await saveDreamingFile(await dreamingV2Export(input), title);
}

export async function saveDreamingExport(input: DreamingExecutionInput, title: string) {
  await saveDreamingFile(await dreamingExport(input), title);
}

async function saveDreamingFile({ fileName, content }: { fileName: string; content: string }, title: string) {
  if (isTauriRuntime()) {
    const directory = await chooseDirectory(title);
    if (!directory) return;
    await writeExportPackage({ exportId: `dreaming-${crypto.randomUUID()}`, destination: "external",
      baseDirectory: directory, files: [{ relativePath: fileName, content }], artifactCopies: [] });
    return;
  }
  const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
