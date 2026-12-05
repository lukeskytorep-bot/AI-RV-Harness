import { sha256Text } from "../../application/sha256";
import { countDreamingEvidenceSessions } from "../../dreaming/v2EvidenceHistory";
import {
  readCanonicalDreamingJson, type HypothesisEvidence, type HypothesisRevision,
  type HypothesisScope, type HypothesisSettlement,
} from "../../dreaming/v2StorageContract";
import type { DreamingV2SettlementRow } from "../../storage/dreamingV2";
import type { AppRepository } from "../../storage/repository";

type Source = Pick<HypothesisEvidence, "sessionId" | "eventId" | "sourceSha256">;
export type SourceAvailability = "available" | "unavailable" | "read_failed";

function eventKey(source: Pick<Source, "sessionId" | "eventId">) {
  return JSON.stringify([source.sessionId, source.eventId]);
}

export function dreamingSourceKey(source: Source) {
  return JSON.stringify([source.sessionId, source.eventId, source.sourceSha256]);
}

type RevisionEntry = { revision: HypothesisRevision; runId: string; createdAt: string };
type Assessment = HypothesisEvidence & { revision: number; claimRevision: number; runId: string; repeated: boolean };
type HypothesisHistory = {
  claimRevision: number;
  revisions: Map<number, RevisionEntry>;
  evidence: Assessment[];
  seenSources: Set<string>;
  newSourcesByRun: Map<string, number>;
};

// The settlement order is the replay order. Index once even when several cards
// or a historical run are rendered from the same verified ledger.
export function indexDreamingHypotheses(rows: DreamingV2SettlementRow[]) {
  const indexed = new Map<string, HypothesisHistory>();
  for (const row of rows) {
    const { revisions, evidence } = readCanonicalDreamingJson<HypothesisSettlement>(row.payload);
    for (const revision of revisions) {
      let history = indexed.get(revision.id);
      if (!history) {
        history = { claimRevision: revision.revision, revisions: new Map(), evidence: [], seenSources: new Set(), newSourcesByRun: new Map() };
        indexed.set(revision.id, history);
      }
      const previous = history.revisions.get(revision.revision - 1)?.revision;
      if (!previous || previous.statement !== revision.statement || previous.scopeOfClaim !== revision.scopeOfClaim) {
        history.claimRevision = revision.revision;
      }
      history.revisions.set(revision.revision, { revision, runId: row.runId, createdAt: row.createdAt });
    }
    const revisionsInRow = new Map(revisions.map(revision => [revision.id, revision.revision]));
    for (const item of evidence) {
      const history = indexed.get(item.hypothesisId);
      const revision = revisionsInRow.get(item.hypothesisId);
      if (!history || revision === undefined) continue;
      const key = eventKey(item);
      const repeated = history.seenSources.has(key);
      history.evidence.push({ ...item, revision, claimRevision: history.claimRevision, runId: row.runId, repeated });
      if (!repeated) {
        history.newSourcesByRun.set(row.runId, (history.newSourcesByRun.get(row.runId) ?? 0) + 1);
        history.seenSources.add(key);
      }
    }
  }
  return indexed;
}

export function summarizeDreamingHypothesis(history: HypothesisHistory | undefined) {
  const assessments = history?.evidence ?? [];
  const latest = new Map<string, Assessment>();
  for (const item of assessments) {
    if (item.claimRevision === history?.claimRevision) {
      latest.set(eventKey(item), item);
    }
  }
  const current = new Set(latest.values());
  return {
    counts: countDreamingEvidenceSessions(current),
    evidence: assessments.slice(-12).reverse().map(item => ({ ...item, historical: !current.has(item) })),
  };
}

export async function checkDreamingEvidenceSources(repository: AppRepository, scope: HypothesisScope, sources: Source[]) {
  const unavailable = () => sources.map(() => "unavailable" as const);
  const sessionId = sources[0].sessionId;
  const session = await repository.getRvSession(sessionId);
  if (!session || session.profileId !== scope.profileId) return unavailable();
  const snapshot = await repository.getSessionSnapshot(sessionId);
  if (!snapshot) return sources.map(() => "read_failed" as const);
  const guideViewer = snapshot.rvSystemPrompt?.fieldGuide?.aiIdentityId;
  const notesViewer = snapshot.viewerNotes?.aiIdentityId;
  if (snapshot.sessionId !== sessionId || snapshot.profileId !== scope.profileId || snapshot.workspaceId !== session.workspaceId
    || (guideViewer ?? notesViewer) !== scope.viewerId || (notesViewer ?? scope.viewerId) !== scope.viewerId
    || snapshot.modelRoute !== scope.modelRoute || snapshot.sessionLanguage !== scope.language) return unavailable();

  const events = await repository.listSessionEvents(sessionId);
  const reviews = new Map(events.filter(event => event.sessionId === sessionId
    && event.eventType === "POST_REVEAL_ASSISTANT" && event.role === "assistant" && event.content?.trim())
    .map(event => [event.id, event.content!]));
  return Promise.all(sources.map(async ({ eventId, sourceSha256 }): Promise<SourceAvailability> => {
    const content = reviews.get(eventId);
    return content !== undefined && await sha256Text(content) === sourceSha256 ? "available" : "unavailable";
  }));
}
