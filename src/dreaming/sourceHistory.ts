import { sha256Text } from "../application/sha256";
import type { DreamingSourceHistory } from "./preparationContract";
import { dreamingReviewProgress, type DreamingReviewRun } from "./review";
import type { DreamingSource } from "./run";

/** Classify against the most recent prior delivery of the same stable source. */
export async function classifyDreamingSourceHistory(sources: DreamingSource[], history: DreamingReviewRun[]) {
  const prior = new Map<string, string>();
  const key = (source: DreamingSource) => JSON.stringify([source.sessionId, source.eventId]);
  for (const run of [...history].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))) {
    // DREAM-2 only prepared runs. A prepared snapshot alone is not delivery evidence.
    if (run.snapshot.preparation?.resources?.reviewProtocol !== 1) continue;
    const { suppliedSessions } = dreamingReviewProgress(run);
    for (const source of run.snapshot.sources) {
      const id = key(source);
      if (suppliedSessions.has(source.sessionId) && !prior.has(id)) {
        prior.set(id, source.sha256 ?? await sha256Text(source.text));
      }
    }
  }
  return Object.fromEntries(await Promise.all(sources.map(async source => {
    const old = prior.get(key(source));
    const hash = source.sha256 ?? await sha256Text(source.text);
    const status: DreamingSourceHistory = old === undefined ? "new" : hash === old ? "repeated" : "changed";
    return [source.eventId, status] as const;
  })));
}
