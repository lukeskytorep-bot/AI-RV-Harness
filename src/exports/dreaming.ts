import { estimateViewerNoteTokens } from "../aiCenter/memoryValidation";
import { inspectDreamingRun } from "../dreaming/history";
import type { DreamingExecutionInput } from "../dreaming/attemptExecution";
import { isTauriRuntime } from "../storage";
import { chooseDirectory } from "../storage/native";
import { writeExportPackage } from "./native";

export async function dreamingExport(input: DreamingExecutionInput) {
  const { repository, scope, runId } = input;
  const run = await repository.dreaming.get(scope, runId);
  if (!run) throw new Error("Dreaming run not found.");
  const { state, review, memory } = await inspectDreamingRun(input, run);
  if ((await repository.dreaming.get(scope, runId))?.revision !== run.revision) {
    throw new Error("Dreaming progress changed during export. Reopen the run and try again.");
  }
  const { preparation, ...snapshot } = run.snapshot;
  const route = preparation?.route;
  const { provider, modelId, capabilities, streamingMode, customOutputTokenField } = route ?? {};
  const content = JSON.stringify({
    format: "ai-rv-harness-dreaming", version: 1, id: run.id, scope: run.scope, createdAt: run.createdAt,
    revision: run.revision, phase: run.phase, state, originalSnapshotSha256: run.snapshotSha256,
    snapshot: { ...snapshot, ...(preparation && {
      preparation: { version: preparation.version, notebook: preparation.notebook, memory: preparation.memory, lexicon: preparation.lexicon,
        resources: preparation.resources, route: { provider, modelId, capabilities, streamingMode, customOutputTokenField } },
    }) },
    ...(preparation?.notebook && { notebook: {
      before: preparation.notebook, result: run.notebookResult,
      beforeTokens: estimateViewerNoteTokens(preparation.notebook.content),
      afterTokens: run.notebookResult && estimateViewerNoteTokens(run.notebookResult.document.content),
      correctionCalls: run.attempts.filter(a => a.operation === "hypotheses_repair").length,
    } }),
    attempts: run.attempts,
    review: review && { state: review.state, turn: review.turn, slot: review.slot, batch: review.batch,
      failureReason: review.failureReason, summaries: review.summaries, result: review.result,
      reads: review.reads, suppliedSessions: [...review.suppliedSessions] },
    memory,
  }, null, 2) + "\n";
  return { fileName: `dreaming-${run.id.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`, content };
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
