import type { DreamingSource } from "./run";
import type { HypothesisCatalog, HypothesisEvidence, HypothesisSettlement } from "./v2StorageContract";

export interface DreamingEvidenceHistoryHead {
  count: number;
  lastRunId: string | null;
  lastSha256: string | null;
}

type HistoryRow = { runId: string; sha256: string; payload: string };
type SessionStance = HypothesisEvidence["stance"] | "mixed";
type Counts = Record<SessionStance, number> & { sessions: number };
type Quote = { revision: number; stance: HypothesisEvidence["stance"]; reason: string };

export interface DreamingEvidenceContext {
  version: 1;
  history: DreamingEvidenceHistoryHead;
  entries: Array<{
    hypothesisId: string;
    claimSinceRevision: number;
    currentClaim: Counts;
    currentClaimOutsideWindow: Counts;
    previousClaims: Counts;
    firstAssessmentSources: number;
    changedSources: number;
    previouslyAssessedSources: number;
    unassessedForCurrentClaim: number;
    historicalReason?: Quote;
    historicalCounterexample?: Quote;
  }>;
}

type Assessment = HypothesisEvidence & { revision: number; claimSince: number };
type History = {
  statement: string;
  scopeOfClaim: string;
  claimSince: number;
  assessments: Assessment[];
};

export function dreamingEvidenceHistoryHead(rows: ReadonlyArray<Pick<HistoryRow, "runId" | "sha256">>): DreamingEvidenceHistoryHead {
  const latest = rows.at(-1);
  return { count: rows.length, lastRunId: latest?.runId ?? null, lastSha256: latest?.sha256 ?? null };
}

export function matchesDreamingEvidenceHistory(context: DreamingEvidenceContext | undefined, rows: ReadonlyArray<Pick<HistoryRow, "runId" | "sha256">>) {
  if (!context) return true;
  const head = dreamingEvidenceHistoryHead(rows);
  return context.history.count === head.count && context.history.lastRunId === head.lastRunId
    && context.history.lastSha256 === head.lastSha256;
}

function sourceKey(source: Pick<HypothesisEvidence, "sessionId" | "eventId">) {
  return JSON.stringify([source.sessionId, source.eventId]);
}

function latestAssessments(items: Assessment[]) {
  const result = new Map<string, Assessment>();
  for (const item of items) result.set(sourceKey(item), item);
  return result;
}

export function countDreamingEvidenceSessions(assessments: Iterable<Pick<HypothesisEvidence, "sessionId" | "stance">>): Counts {
  const sessions = new Map<string, Set<HypothesisEvidence["stance"]>>();
  for (const item of assessments) {
    const stances = sessions.get(item.sessionId) ?? new Set();
    stances.add(item.stance);
    sessions.set(item.sessionId, stances);
  }
  const counts: Counts = { sessions: sessions.size, support: 0, contradict: 0, mixed: 0, ambiguous: 0 };
  for (const stances of sessions.values()) {
    const support = stances.has("support");
    const contradict = stances.has("contradict");
    counts[support ? (contradict ? "mixed" : "support") : contradict ? "contradict" : "ambiguous"]++;
  }
  return counts;
}

function shortQuote(item: Assessment): Quote {
  const characters = Array.from(item.reason);
  return { revision: item.revision, stance: item.stance,
    reason: characters.length <= 120 ? item.reason : characters.slice(0, 119).join("") + "…" };
}

/** Read the verified scoped settlement stream. Keep the latest assessment per
 * event for statistics, and retain a short historical contradiction even if
 * the event was later reassessed or belongs to an earlier claim. */
export function projectDreamingEvidence(catalog: HypothesisCatalog, rows: readonly HistoryRow[], sources: readonly DreamingSource[]): DreamingEvidenceContext {
  const active = new Set(catalog.active.map(item => item.id));
  const histories = new Map<string, History>();
  for (const row of rows) {
    const { revisions, evidence } = JSON.parse(row.payload) as HypothesisSettlement;
    const revisionsInRow = new Map<string, number>();
    for (const revision of revisions) {
      if (!active.has(revision.id)) continue;
      const previous = histories.get(revision.id);
      if (!previous || previous.statement !== revision.statement || previous.scopeOfClaim !== revision.scopeOfClaim) {
        histories.set(revision.id, { statement: revision.statement, scopeOfClaim: revision.scopeOfClaim,
          claimSince: revision.revision, assessments: previous?.assessments ?? [] });
      }
      revisionsInRow.set(revision.id, revision.revision);
    }
    for (const item of evidence) {
      if (!active.has(item.hypothesisId)) continue;
      const history = histories.get(item.hypothesisId);
      const revision = revisionsInRow.get(item.hypothesisId);
      if (!history || revision === undefined) throw new Error("Unbound Dreaming evidence assessment.");
      history.assessments.push({ ...item, revision, claimSince: history.claimSince });
    }
  }

  const window = new Map(sources.map(source => [sourceKey(source), source.sha256]));
  return {
    version: 1, history: dreamingEvidenceHistoryHead(rows),
    entries: catalog.active.map(hypothesis => {
      const history = histories.get(hypothesis.id);
      const claimSinceRevision = history?.claimSince ?? hypothesis.revision;
      const all = history?.assessments ?? [];
      const current = latestAssessments(all.filter(item => item.claimSince === claimSinceRevision));
      const earlier = latestAssessments(all.filter(item => item.claimSince !== claimSinceRevision));
      const latest = latestAssessments(all);
      const outside = (item: Assessment) => window.get(sourceKey(item)) !== item.sourceSha256;
      let firstAssessmentSources = 0;
      let changedSources = 0;
      let previouslyAssessedSources = 0;
      let unassessedForCurrentClaim = 0;
      for (const source of sources) {
        const key = sourceKey(source);
        const previous = latest.get(key);
        if (current.get(key)?.sourceSha256 !== source.sha256) unassessedForCurrentClaim++;
        if (!previous) firstAssessmentSources++;
        else if (previous.sourceSha256 !== source.sha256) changedSources++;
        else previouslyAssessedSources++;
      }
      let historicalReason: Assessment | undefined;
      let historicalCounterexample: Assessment | undefined;
      for (let index = all.length - 1; index >= 0 && (!historicalReason || !historicalCounterexample); index--) {
        const item = all[index];
        if (!historicalReason && outside(item)) historicalReason = item;
        if (!historicalCounterexample && item.stance === "contradict"
          && (outside(item) || item.claimSince !== claimSinceRevision)) historicalCounterexample = item;
      }
      return {
        hypothesisId: hypothesis.id, claimSinceRevision,
        currentClaim: countDreamingEvidenceSessions(current.values()),
        currentClaimOutsideWindow: countDreamingEvidenceSessions([...current.values()].filter(outside)),
        previousClaims: countDreamingEvidenceSessions(earlier.values()),
        firstAssessmentSources, changedSources, previouslyAssessedSources, unassessedForCurrentClaim,
        ...(historicalReason ? { historicalReason: shortQuote(historicalReason) } : {}),
        ...(historicalCounterexample ? { historicalCounterexample: shortQuote(historicalCounterexample) } : {}),
      };
    }),
  };
}

export function projectHypothesisPromptPayload(
  catalog: HypothesisCatalog,
  evidence: DreamingEvidenceContext | undefined,
  detailedIds: ReadonlySet<string>,
  omittedIds: readonly string[],
) {
  const index = catalog.active.map(item => ({
    id: item.id, revision: item.revision, title: item.title, lifecycle: item.lifecycle, assessment: item.assessment,
    detailsIncluded: detailedIds.has(item.id),
  }));
  const detailedActive = catalog.active.filter(item => detailedIds.has(item.id));
  const detailedEvidence = evidence?.entries.filter(entry => detailedIds.has(entry.hypothesisId));
  return {
    hypotheses: {
      revision: catalog.revision, sha256: catalog.sha256,
      activeIndex: index, active: detailedActive, terminal: catalog.terminal,
      omittedDetailCount: omittedIds.length,
    },
    ...(detailedEvidence ? { hypothesisEvidence: detailedEvidence } : {}),
  };
}

export function buildDreamingHypothesisView(
  catalog: HypothesisCatalog,
  evidence: DreamingEvidenceContext | undefined,
  limitTokens: number,
  estimateTokens: (payload: unknown) => number,
): {
  fits: boolean;
  version: 1;
  detailedIds: string[];
  omittedIds: string[];
  viewTokens: number;
  limitTokens: number;
} {
  const active = catalog.active;
  if (!active.length) {
    const emptyTokens = estimateTokens(projectHypothesisPromptPayload(catalog, evidence, new Set(), []));
    return { fits: emptyTokens <= limitTokens, version: 1, detailedIds: [], omittedIds: [], viewTokens: emptyTokens, limitTokens };
  }
  // Check if full view already fits without trimming.
  const allSet = new Set(active.map(item => item.id));
  const fullTokens = estimateTokens(projectHypothesisPromptPayload(catalog, evidence, allSet, []));
  if (fullTokens <= limitTokens) {
    return { fits: true, version: 1, detailedIds: active.map(item => item.id), omittedIds: [], viewTokens: fullTokens, limitTokens };
  }

  // Mandatory minimum: index only.
  const minTokens = estimateTokens(projectHypothesisPromptPayload(catalog, evidence, new Set(), active.map(i => i.id)));
  if (minTokens > limitTokens) {
    return { fits: false, version: 1, detailedIds: [], omittedIds: active.map(i => i.id), viewTokens: minTokens, limitTokens };
  }

  const evidenceById = new Map((evidence?.entries ?? []).map(entry => [entry.hypothesisId, entry]));
  const rotation = (catalog.revision + (evidence?.history.count ?? 0)) % active.length;
  const ranked = active.map((item, idx) => {
    const ev = evidenceById.get(item.id);
    const windowLink = ev ? (ev.previouslyAssessedSources + ev.changedSources) : 0;
    const rotatedOrder = (idx + active.length - rotation) % active.length;
    return { id: item.id, windowLink, revision: item.revision, rotatedOrder };
  }).sort((a, b) =>
    (b.windowLink - a.windowLink)
    || (b.revision - a.revision)
    || (a.rotatedOrder - b.rotatedOrder)
    || a.id.localeCompare(b.id),
  );

  const selected = new Set<string>();
  let currentTokens = minTokens;
  for (const candidate of ranked) {
    selected.add(candidate.id);
    const omitted = active.filter(item => !selected.has(item.id)).map(item => item.id);
    const measured = estimateTokens(projectHypothesisPromptPayload(catalog, evidence, selected, omitted));
    if (measured <= limitTokens) currentTokens = measured;
    else selected.delete(candidate.id);
  }
  const detailedIds = active.filter(item => selected.has(item.id)).map(item => item.id);
  const omittedIds = active.filter(item => !selected.has(item.id)).map(item => item.id);
  return { fits: true, version: 1, detailedIds, omittedIds, viewTokens: currentTokens, limitTokens };
}
