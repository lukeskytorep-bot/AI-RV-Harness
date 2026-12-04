import { sha256Text } from "../application/sha256";
import type { AiIdentity } from "../aiCenter/types";
import { findCompletedAutomaticViewerReviewRecord } from "../sessions/postReveal";
import { latestPostRevealReviewCheckpoints } from "../sessions/postRevealRecovery";
import { parsePostRevealTranscript } from "../sessions/postRevealTranscript";
import type { AppRepository } from "../storage/repository";
import type { DreamingSource } from "./run";

export type DreamingSourceCount = 10 | 20 | 30;
export type DreamingSourceExclusion = "incomplete" | "other_workflow" | "binding" | "missing_reveal" | "missing_review" | "inconsistent_review";

export async function selectDreamingSources(
  repository: AppRepository, viewer: AiIdentity, language: "pl" | "en", limit: DreamingSourceCount, strict = false,
) {
  const [workspaces, ...training] = await Promise.all([
    repository.listWorkspaces(viewer.profileId), repository.listTrainingRuns(), repository.listArchivedTrainingRuns(),
  ] as const);
  const owned = workspaces.filter(workspace => workspace.profileId === viewer.profileId && workspace.kind === "rv" && !workspace.archivedAt);
  const sessions = (await Promise.all(owned.map(workspace => repository.listRvSessions(workspace.id)))).flat();
  const trainingSessions = new Map(training.flat().filter(run => run.profileId === viewer.profileId)
    .flatMap(run => [
      ...run.sessionIds.map(id => [id, null] as const),
      ...(run.activeTargetCheckpoint ? [[run.activeTargetCheckpoint.sessionId, run.activeTargetCheckpoint] as const] : []),
    ]));
  const time = (value?: string) => value && Number.isFinite(Date.parse(value)) ? Date.parse(value) : 0;
  const ordered = [...new Map(sessions.map(session => [session.id, session])).values()]
    .sort((a, b) => time(b.completedAt) - time(a.completedAt) || (a.id < b.id ? -1 : a.id === b.id ? 0 : 1));
  const selected: string[] = [];
  const sources: DreamingSource[] = [];
  const excluded: { sessionId: string; reason: DreamingSourceExclusion }[] = [];
  for (const session of ordered) {
    if (selected.length >= limit) break;
    const reject = (reason: DreamingSourceExclusion) => excluded.push({ sessionId: session.id, reason });
    if (session.researchProjectId || session.archivedAt) { reject("other_workflow"); continue; }
    if (session.state !== "Completed" || !Number.isFinite(Date.parse(session.completedAt ?? ""))) { reject("incomplete"); continue; }
    const snapshot = await repository.getSessionSnapshot(session.id);
    if (snapshot?.telepathic || snapshot?.researchProjectId) { reject("other_workflow"); continue; }
    const guide = snapshot?.rvSystemPrompt?.fieldGuide?.aiIdentityId;
    const notes = snapshot?.viewerNotes?.aiIdentityId;
    if (!snapshot || snapshot.sessionId !== session.id || snapshot.workspaceId !== session.workspaceId
      || session.profileId !== viewer.profileId || snapshot.profileId !== viewer.profileId
      || (guide ?? notes) !== viewer.id || (notes ?? viewer.id) !== viewer.id
      || snapshot.modelRoute !== viewer.modelRoute || snapshot.modelId !== viewer.modelId
      || snapshot.provider !== viewer.provider || snapshot.providerConfigId !== viewer.providerConfigId
      || snapshot.sessionLanguage !== language
      || (strict && !owned.some(workspace => workspace.id === session.workspaceId))) { reject("binding"); continue; }
    if (!await repository.getReveal(session.id)) { reject("missing_reveal"); continue; }
    const events = await repository.listSessionEvents(session.id);
    if (events.some(event => event.eventType === "RV_USER_FINISHED")) { reject("incomplete"); continue; }
    const reviews = events.filter(event => event.eventType === "POST_REVEAL_ASSISTANT" && event.role === "assistant" && event.content?.trim())
      .sort((a, b) => a.sequenceNumber - b.sequenceNumber);
    if (!reviews.length) { reject("missing_review"); continue; }
    const turns = parsePostRevealTranscript(session.postRevealTranscript);
    const viewerTurns = turns.filter(turn => turn.role === "assistant");
    const checkpoint = trainingSessions.get(session.id);
    const isTraining = trainingSessions.has(session.id);
    const reviewCheckpoint = isTraining ? latestPostRevealReviewCheckpoints(events).viewer : null;
    const automatic = isTraining ? findCompletedAutomaticViewerReviewRecord(session.postRevealTranscript, language) : null;
    if (((strict || viewerTurns.length > 0) && (viewerTurns.length !== reviews.length
      || viewerTurns.some((turn, index) => turn.content !== reviews[index].content)))
      || (reviewCheckpoint && reviewCheckpoint.status !== "completed")
      || checkpoint?.postRevealReviewFailure
      || ((checkpoint || reviewCheckpoint) && (!automatic || !reviews.some(review => review.content === automatic.content)))) {
      reject("inconsistent_review");
      continue;
    }
    selected.push(session.id);
    const eligible = automatic ? reviews.filter(review => review.content === automatic.content) : reviews;
    for (const review of eligible) {
      const text = review.content!;
      sources.push({ sessionId: session.id, eventId: review.id, text, sha256: await sha256Text(text) });
    }
  }
  return { selected, sources, excluded };
}
