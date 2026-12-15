import { useEffect, useMemo, useRef, useState } from "react";
import { estimateFieldGuideTokens, estimateViewerNoteTokens, memoryCompressionTarget } from "../../aiCenter/memoryValidation";
import { SafeMarkdown } from "../../components/SafeMarkdown";
import type { inspectDreamingV2Run } from "../../dreaming/v2History";
import { decodeDreamingV2AnalysisJson } from "../../dreaming/v2Json";
import {
  type DreamingV2Run, type HypothesisCatalog, type HypothesisEvidence, type HypothesisRevision, type HypothesisScope,
} from "../../dreaming/v2StorageContract";
import type { DreamingV2SettlementRow } from "../../storage/dreamingV2";
import type { AppRepository } from "../../storage/repository";

import {
  checkDreamingEvidenceSources, dreamingSourceKey, indexDreamingHypotheses, summarizeDreamingHypothesis, type SourceAvailability,
} from "./dreamingHypothesisEvidence";

type Detail = Awaited<ReturnType<typeof inspectDreamingV2Run>>;
type Stage = Detail["documents"][number]["stage"];

function changedSpan(before: string, after: string) {
  const overlap = Math.min(before.length, after.length);
  let start = 0;
  while (start < overlap && before[start] === after[start]) start++;
  let end = 0;
  while (end < overlap - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  const length = Math.max(before.length, after.length);
  return length ? Math.round((length - start - end) / length * 100) : 0;
}

function mergedEvidenceCount(run: DreamingV2Run, operation: string, raw?: string) {
  if (!raw || run.snapshot.preparation.resources.evidenceMergeVersion !== 1
    || (operation !== "reflection" && operation !== "reconsideration")) return 0;
  try {
    const decoded = decodeDreamingV2AnalysisJson(raw, operation, run.snapshot.sources, 1);
    return (decoded.evidenceMergeDetails ?? []).reduce((total, item) => total + item.before - item.after, 0);
  } catch { return 0; }
}

interface ResultProps {
  repository: AppRepository;
  detail?: Detail;
  live?: DreamingV2Run;
  pl: boolean;
  busy: boolean;
  retryReason: string;
  setRetryReason: (value: string) => void;
  operationLabel: (value: string) => string;
  statusLabels: Record<Detail["state"], string>;
  onResume: () => void;
  onCancel: () => void;
  onApprove: () => void;
}

export function DreamingV2Results({
  repository, detail, live, pl, busy, retryReason, setRetryReason, operationLabel, statusLabels, onResume, onCancel, onApprove,
}: ResultProps) {
  const run = live ?? detail?.run;
  const [openedVersion, setOpenedVersion] = useState<string>();
  const [versions, setVersions] = useState<{ runId: string; revision: number; documents: Partial<Record<Stage, string>> }>();
  useEffect(() => {
    const saved = detail?.run;
    if (!saved) return;
    let active = true;
    const viewer = saved.scope.viewerId;
    void Promise.allSettled([
      repository.getExistingFieldGuideBundle(viewer),
      repository.getExistingViewerNoteBundle(viewer),
    ]).then(([guide, notes]) => {
      if (!active) return;
      const guideId = saved.memoryV2?.field_guide?.versionId;
      const notesId = saved.memoryV2?.viewer_notes?.versionId;
      setVersions({ runId: saved.id, revision: saved.revision, documents: {
        field_guide: guide.status === "fulfilled" ? guide.value?.versions.find(version => version.id === guideId)?.content : undefined,
        viewer_notes: notes.status === "fulfilled" ? notes.value?.versions.find(version => version.id === notesId)?.content : undefined,
      } });
    });
    return () => { active = false; };
  }, [repository, detail]);

  if (!run) return null;
  const label = pl ? "Przebieg i wyniki" : "Run and results";
  const state = live ? "running" : detail?.state ?? "paused";
  const statuses = {
    updated: pl ? "Nowa wersja" : "New version",
    no_change: pl ? "Bez zmian" : "No changes",
    skipped: pl ? "Pominięto wywołanie AI — brak zadań do wykonania" : "AI call skipped — no actionable tasks",
    preserved: pl ? "Zachowano poprzednią wersję" : "Previous version retained",
    conflict: pl ? "Konflikt pamięci" : "Memory conflict",
  };
  const outcomeSummary = detail ? (() => {
    const analysisSettlement = detail.settlements.find(item => !item.stage)?.result;
    const proposed = detail.analysis?.decisions.filter(item => item.action === "PROMOTE").length ?? 0;
    const results = detail.documents.flatMap(item => item.result ? [item.result] : []);
    return {
      hypotheses: analysisSettlement?.revisions.length ?? 0,
      proposed,
      saved: results.reduce((sum, item) => sum + item.promotedKeys.length, 0),
      deferred: results.reduce((sum, item) => sum + (item.deferred ?? []).filter(change => change.kind === "promotion" && change.cause !== "dependency").length, 0),
      blocked: results.reduce((sum, item) => sum + item.blockedPromotionKeys.length, 0),
    };
  })() : undefined;
  return <section className="dreaming-card dreaming-result-card" aria-label={label}>
    <div className="dreaming-card-heading">
      <div><h3>{label} · V2</h3><p>{new Date(run.createdAt).toLocaleString(pl ? "pl" : "en")}</p></div>
      <span className={`dreaming-status is-${state === "complete" ? "success" : state === "running" ? "active" : state === "failed" ? "error" : "warning"}`} role="status">{statusLabels[state]}</span>
    </div>
    {!live && detail && <div className="dreaming-actions dreaming-run-actions">
      {state === "paused" && <button className="secondary-button" disabled={busy} onClick={onResume}>{pl ? "Wznów" : "Resume"}</button>}
      {detail.canCancel && <button className="secondary-button" disabled={busy} onClick={onCancel}>{pl ? "Anuluj przebieg" : "Cancel run"}</button>}
    </div>}
    {!live && state === "uncertain" && <div className="dreaming-attention">
      <strong>{pl ? "Niepewny wynik wywołania" : "Uncertain dispatch"}</strong>
      {detail?.retry ? <>
        <p>{pl ? "Dostawca mógł wykonać poprzednie żądanie. Po zatwierdzeniu Wznów może wysłać jedno dodatkowe płatne wywołanie."
          : "The provider may have processed the previous request. After approval, Resume may make one additional billable call."}</p>
        <label>{pl ? "Powód zatwierdzenia" : "Reason for approval"}<input value={retryReason} maxLength={2048} onChange={event => setRetryReason(event.target.value)} /></label>
        <button className="secondary-button" disabled={busy || !retryReason.trim()} onClick={onApprove}>{pl ? "Zatwierdź jedną dodatkową próbę" : "Approve one additional attempt"}</button>
      </> : <p>{pl ? "Limit prób tej operacji został wykorzystany." : "This operation has used all its attempts."}</p>}
    </div>}
    {run.preflightRefusal && <p className="dreaming-attention">{pl
      ? "Ta próba została trwale zatrzymana przed wysłaniem żądania z powodu limitu trasy lub zamrożonego budżetu. Nie można jej wznowić z tymi samymi ustawieniami. Zmień model lub jego konfigurację i wykonaj nowy Dry Run."
      : "This run was permanently refused before dispatch because of a route limit or frozen budget. It cannot be resumed with the same settings. Adjust the model or provider configuration and start a fresh Dry Run."}</p>}
    {state === "conflict" && <p className="dreaming-attention">{pl ? "Pamięć zmieniła się od przygotowania. Ten przebieg nie może zostać wznowiony."
      : "Memory changed after preparation. This run cannot resume."}</p>}
    {outcomeSummary && <div className="dreaming-source-counts" role="status">
      <span>{pl ? "Rozliczenie:" : "Settlement:"}</span>
      <span><strong>{outcomeSummary.hypotheses}</strong> {pl ? "hipotez" : "hypotheses"}</span>
      <span><strong>{outcomeSummary.proposed}</strong> {pl ? "propozycji promocji" : "promotion proposals"}</span>
      <span><strong>{outcomeSummary.saved}</strong> {pl ? "zapisanych" : "saved"}</span>
      <span><strong>{outcomeSummary.deferred}</strong> {pl ? "odroczonych" : "deferred"}</span>
      <span><strong>{outcomeSummary.blocked}</strong> {pl ? "zablokowanych zależnością" : "dependency-blocked"}</span>
    </div>}
    {detail?.analysis?.summary && <SafeMarkdown content={detail.analysis.summary} />}
    {(detail?.review?.result || detail?.reflection) && <details className="dreaming-disclosure">
      <summary>{pl ? "Pierwsze wnioski i przegląd" : "Initial findings and review"}</summary>
      {detail.review?.result && <SafeMarkdown content={detail.review.result.summary} />}
      {detail.reflection && <SafeMarkdown content={detail.reflection.summary} />}
    </details>}
    {detail && <div className="dreaming-memory-cards">{detail.documents.map(({ stage, result, rationale, promoted }) => {
      const content = versions?.runId === run.id && versions.revision === run.revision ? versions.documents[stage] : undefined;
      const id = `dreaming-document-${stage}`;
      const captured = run.snapshot.preparation.memory[stage === "field_guide" ? "fieldGuide" : "viewerNotes"];
      const estimator = stage === "field_guide" ? estimateFieldGuideTokens : estimateViewerNoteTokens;
      const beforeTokens = estimator(captured.content);
      const afterTokens = result?.status === "updated" && content !== undefined ? estimator(content) : beforeTokens;
      const stageAttempts = run.attempts.filter(attempt => attempt.operation === stage);
      const hadRepair = stageAttempts.length > 1;
      const repairSucceeded = hadRepair && stageAttempts[1]?.outcome?.kind === "response_received" && stageAttempts[1].outcome.validation?.kind === "accepted";
      const causeLabels: Record<string, string> = pl
        ? { capacity: "brak pojemności", overlap: "konflikt zakresów", already_present: "już obecne", dependency: "zależność Field Guide", model_deferred: "odroczone przez model", invalidated: "unieważnione" }
        : { capacity: "capacity", overlap: "range overlap", already_present: "already present", dependency: "Field Guide dependency", model_deferred: "deferred by model", invalidated: "invalidated" };
      const change = result?.status === "updated" && content !== undefined ? changedSpan(captured.content, content) : 0;
      return <section key={stage} className="dreaming-document">
        <div><strong>{operationLabel(stage)}</strong>
          <small>{result ? statuses[result.status] : pl ? "Oczekuje na rozliczenie" : "Awaiting settlement"}</small>
          <small>{pl ? "Zużycie pamięci" : "Memory usage"}: {beforeTokens} → {afterTokens} / {captured.capacityTokens} {pl ? "szac. tokenów" : "est. tokens"}{hadRepair ? ` · ${pl ? (repairSucceeded ? "naprawa udana (2/2)" : "naprawa nieudana (2/2)") : (repairSucceeded ? "repair succeeded (2/2)" : "repair failed (2/2)")}` : ""}</small>
          {rationale && <p>{pl ? "Podsumowanie modelu" : "Model summary"} · {rationale}</p>}
          {result?.status === "updated" && result.deferred?.some(item => item.cause === "capacity") &&
            <p>{pl ? "Zapisano część zmian. Pozostałe odroczono z powodu pojemności." : "Some changes were saved. Others were deferred for capacity."}</p>}
          {promoted.length > 0 && <p>{content !== undefined
            ? <a href={`#${id}`} onClick={() => setOpenedVersion(result?.versionId ?? undefined)}>{pl ? "Przeniesiono do pamięci" : "Consolidated into memory"}</a>
            : (pl ? "Przeniesiono do pamięci" : "Consolidated into memory")} · {promoted.map(item => item.title).join(", ")}</p>}
          {(result?.deferred?.length ?? 0) > 0 && <details className="dreaming-disclosure"><summary>{pl ? "Odroczone zmiany" : "Deferred changes"} ({result?.deferred?.length})</summary>
            <ul className="dreaming-evidence-list">{result?.deferred?.map((item, index) => <li key={`${item.kind}:${item.key}:${index}`}><code>{item.key}</code> · {causeLabels[item.cause] ?? item.cause}</li>)}</ul></details>}
          {result && result.blockedPromotionKeys.length > 0 && <p><small>{pl ? "Zablokowane zależnością Field Guide" : "Blocked by Field Guide dependency"} · {result.blockedPromotionKeys.join(", ")}</small></p>}
          {change > 25 && <small>{pl ? "Zmieniony zakres tekstu" : "Changed text span"} · {change}%</small>}
          {content !== undefined && <details id={id} open={openedVersion !== undefined && openedVersion === result?.versionId ? true : undefined}
            onToggle={event => {
              if (!event.currentTarget.open && openedVersion === result?.versionId) setOpenedVersion(undefined);
            }} className="dreaming-disclosure">
            <summary>{pl ? "Zapisana wersja dokumentu" : "Saved document version"}</summary><pre>{content}</pre>
          </details>}
        </div>
      </section>;
    })}</div>}
    <details className="dreaming-disclosure">
      <summary>{pl ? "Zapisane próby i zużycie" : "Saved attempts and usage"} ({run.attempts.length}/16)</summary>
      <ol className="dreaming-attempts-list">{run.attempts.map(({ operation, turn, slot, outcome, contractSha256 }) => {
        const d = outcome?.diagnostic;
        const response = outcome?.kind === "response_received" ? outcome : undefined;
        const usage = outcome?.kind === "failed" ? outcome.evidence?.usage : response?.receipt.evidence?.usage;
        const inputTokens = usage?.inputTokens ?? response?.receipt.inputTokens;
        const outputTokens = usage?.outputTokens ?? response?.receipt.outputTokens;
        const unknown = pl ? "brak danych" : "not reported";
        const failure = outcome?.kind === "failed" ? {
          output_limit: pl ? "Osiągnięto limit wyjścia." : "Output limit reached.",
          invalid_output: pl ? "Odpowiedź nie spełnia warunków." : "The response did not meet the requirements.",
          provider_failure: pl ? "Wywołanie dostawcy nie powiodło się." : "The provider call failed.",
        }[outcome.reason] : undefined;
        const validation = response?.validation;
        const normalization = validation?.kind === "accepted" ? validation.normalization : undefined;
        const mergedEvidence = normalization?.operations.includes("evidence_merge")
          ? mergedEvidenceCount(run, operation, response?.receipt.text) : 0;
        return <li key={`${operation}:${turn}:${slot}`}>
          <details className="dreaming-disclosure"><summary>{operationLabel(operation)} · {pl ? "próba" : "attempt"} {slot + 1} · {
            d?.source === "stream_repetition_detected" ? (pl ? "Przerwano pętlę powtórzeń" : "Repetition loop interrupted") :
            normalization?.operations.length ? (pl ? "Znormalizowano i przyjęto" : "Normalized and accepted")
              : validation?.kind === "rejected" || outcome?.kind === "failed" ? (pl ? "Nieudana" : "Failed")
              : validation?.kind === "accepted" ? (pl ? "Przyjęto" : "Accepted")
              : outcome?.kind === "resolved_unknown" ? (pl ? "Zatwierdzono ponowienie" : "Retry approved")
              : response ? (pl ? "Odpowiedź zapisana" : "Response saved")
              : pl ? "Wynik niepotwierdzony" : "Outcome unconfirmed"}</summary>
            {normalization?.operations.length ? <p>{normalization.operations.join(", ")}</p> : null}
            {mergedEvidence > 0 && <p>{pl
              ? `Automatycznie połączone odwołania do dowodów: ${mergedEvidence}. Kilka obserwacji jednego zdarzenia w jednej hipotezie pozostaje jednym dowodem; powtórzona sesja nie staje się niezależnym źródłem.`
              : `Automatically combined evidence references: ${mergedEvidence}. Multiple observations of one event within one hypothesis remain one item of evidence; a repeated session does not become an independent source.`}</p>}
            {outcome?.kind === "resolved_unknown" && <p>{outcome.decision?.reason}</p>}
            {validation?.kind === "rejected" && <pre>{validation.diagnostic ?? validation.reason}</pre>}
            {validation?.kind === "rejected" && validation.reason === "capacity" && (operation === "field_guide" || operation === "viewer_notes") && <p>
              {pl ? "Cel kompresji (90%)" : "Compression target (90%)"} · {memoryCompressionTarget(
                run.snapshot.preparation.memory[operation === "field_guide" ? "fieldGuide" : "viewerNotes"].capacityTokens)}
            </p>}
            {normalization && <code>{normalization.rawSha256} → {normalization.canonicalSha256}</code>}
            <code>{contractSha256}</code>
            {d && <p>{pl ? "Tura" : "Turn"} {turn + 1} · {d.source === "user_stop" ? (pl ? "STOP użytkownika" : "User stop")
              : d.source === "panel_unmounted" ? (pl ? "Zamknięto panel" : "Panel closed")
              : d.source === "provider_timeout" ? (pl ? "Upłynął czas oczekiwania" : "Provider timeout") : d.source}
              {" · "}{d.providerOutcome} · {d.elapsedMs ?? unknown} ms · {
              pl ? "Odnowienie" : "Renewal"} {d.renewal} · {pl ? "Ponowienie" : "Retry"} {d.retry}
              {d.rule && ` · ${d.rule} · ${d.characters} ${pl ? "znaków" : "characters"}`}
              {d.requestId && ` · ID ${d.requestId}`}</p>}
            {d?.source !== "stream_repetition_detected" && failure && <p>{failure}</p>}
            <dl className="dreaming-technical">
              <dt>{pl ? "Tokeny wejścia" : "Input tokens"}</dt><dd>{inputTokens ?? unknown}</dd>
              <dt>{pl ? "Tokeny wyjścia" : "Output tokens"}</dt><dd>{outputTokens ?? unknown}</dd>
              {usage?.reasoningTokens !== undefined && <><dt>{pl ? "Tokeny rozumowania" : "Reasoning tokens"}</dt><dd>{usage.reasoningTokens}</dd></>}
              {usage?.totalTokens !== undefined && <><dt>{pl ? "Razem tokenów" : "Total tokens"}</dt><dd>{usage.totalTokens}</dd></>}
              <dt>{pl ? "Koszt (USD)" : "Cost (USD)"}</dt><dd>{usage?.costUsd ?? unknown}</dd>
            </dl>
            {usage?.nativeMetrics && <pre>{JSON.stringify(usage.nativeMetrics, null, 2)}</pre>}
            {response && <pre>{response.receipt.text}</pre>}
          </details>
        </li>;
      })}</ol>
    </details>
  </section>;
}

export function DreamingHypotheses({ repository, scope, pl, catalogue, rows, detail, variant }: {
  repository: AppRepository; scope: HypothesisScope; pl: boolean; catalogue: HypothesisCatalog;
  rows: DreamingV2SettlementRow[]; detail?: Detail; variant: 1 | 2;
}) {
  const [resolved, setResolved] = useState(false);
  const scopeKey = JSON.stringify([scope.profileId, scope.viewerId, scope.modelRoute, scope.language]);
  const pending = useRef(new Map<string, symbol>());
  const [checks, setChecks] = useState<{ key: string; repository: AppRepository; results: Map<string, SourceAvailability> }>();
  const availability = checks?.key === scopeKey && checks.repository === repository ? checks.results : undefined;

  useEffect(() => {
    const current = new Map<string, symbol>();
    pending.current = current;
    return () => current.clear();
  }, [scopeKey, repository]);

  async function checkSources(sources: HypothesisEvidence[]) {
    const active = pending.current;
    const request = Symbol();
    const groups = new Map<string, HypothesisEvidence[]>();
    for (const [key, source] of new Map(sources.map(source => [dreamingSourceKey(source), source]))) {
      active.set(key, request);
      const group = groups.get(source.sessionId) ?? [];
      group.push(source);
      groups.set(source.sessionId, group);
    }
    const checks = await Promise.all([...groups.values()].map(async group => {
      try {
        return await checkDreamingEvidenceSources(repository, scope, group);
      } catch {
        return group.map(() => "read_failed" as const);
      }
    }));
    const completed = [...groups.values()].flatMap((group, groupIndex) =>
      group.flatMap((source, index): Array<[string, SourceAvailability]> => {
        const key = dreamingSourceKey(source);
        if (active.get(key) !== request) return [];
        active.delete(key);
        return [[key, checks[groupIndex][index]]];
      }));
    if (completed.length) setChecks(previous => {
      const next = new Map(previous?.key === scopeKey && previous.repository === repository ? previous.results : []);
      for (const [key, status] of completed) next.set(key, status);
      return { key: scopeKey, repository, results: next };
    });
  }
  const [limit, setLimit] = useState(8);
  const histories = useMemo(() => indexDreamingHypotheses(rows), [rows]);
  const entries = resolved ? catalogue.terminal : catalogue.active;
  const label = pl ? "Pamięć hipotez" : "Dreaming hypotheses";
  const lifecycle = {
    open: pl ? "Otwarta" : "Open", archived: pl ? "Zarchiwizowana" : "Archived", rejected: pl ? "Odrzucona" : "Rejected",
    promoted: pl ? "Przeniesiono do pamięci" : "Consolidated into memory",
  };
  const assessments = {
    new: pl ? "Nowa" : "New", unchanged: pl ? "Bez zmian" : "Unchanged",
    strengthened: pl ? "Wzmocniona" : "Strengthened", weakened: pl ? "Osłabiona" : "Weakened",
    mixed: pl ? "Mieszana" : "Mixed", insufficient_evidence: pl ? "Za mało dowodów" : "Insufficient evidence",
  };
  const stances = {
    support: pl ? "Poparcie" : "Support", contradict: pl ? "Sprzeczność" : "Contradiction",
    mixed: pl ? "Mieszane" : "Mixed", ambiguous: pl ? "Niejednoznaczne" : "Ambiguous",
  };
  const sourceStatus = {
    available: pl ? "Źródło zweryfikowane." : "Source verified.",
    unavailable: pl ? "Źródło jest niedostępne." : "Source is unavailable.",
    read_failed: pl ? "Nie udało się sprawdzić źródła." : "Could not check the source.",
    unchecked: pl ? "Źródło niezweryfikowane." : "Source unverified.",
  };
  const revisionText = (revision: HypothesisRevision["revision"]) => `${pl ? "Rewizja" : "Revision"} ${revision}`;
  function revisionContent(revision: HypothesisRevision) {
    return <>
      <small>{assessments[revision.assessment]}</small>
      <p>{revision.statement}</p>
      <p><strong>{pl ? "Zakres twierdzenia" : "Scope of claim"}</strong> {revision.scopeOfClaim}</p>
      <p><strong>{pl ? "Do sprawdzenia" : "To investigate"}</strong> {revision.nextCheck}</p>
    </>;
  }
  function fullRevision(entry: HypothesisRevision | HypothesisCatalog["terminal"][number]): HypothesisRevision | undefined {
    if ("statement" in entry) return entry as HypothesisRevision;
    return histories.get(entry.id)?.revisions.get(entry.revision)?.revision;
  }
  const frozen = detail?.run.snapshot.hypotheses;
  return <section className="dreaming-card dreaming-hypotheses" aria-label={label}>
    <div className="dreaming-card-heading"><div><h3>{label}</h3>
      <p>{variant === 1 ? (pl ? "Hipotezy są wykorzystywane w wariancie V2." : "Hypotheses are used in V2.")
        : (pl ? "Aktualny katalog hipotez" : "Current hypothesis catalogue")}</p></div></div>
    {detail && <details className="dreaming-disclosure">
      <summary>{pl ? "Zmiany w wybranym przebiegu" : "Changes in the selected run"}</summary>
      {detail.analysis && <ul className="dreaming-evidence-list">{detail.analysis.decisions.map(item => <li key={item.key}>
        <strong>{item.candidate.title}</strong> · {item.reason}
        {item.promotion && <p>{pl ? "Planowana promocja" : "Proposed consolidation"} · {item.promotion.text}</p>}
      </li>)}</ul>}
      {frozen && <details className="dreaming-disclosure">
        <summary>{pl ? "Katalog na początku przebiegu" : "Catalogue at the start of this run"}</summary>
        <ul className="dreaming-evidence-list">{[...frozen.active, ...frozen.terminal].map(entry => {
          const revision = fullRevision(entry);
          return <li key={entry.id}><strong>{entry.title}</strong> · {lifecycle[entry.lifecycle]} · {revisionText(entry.revision)}
            {revision && revisionContent(revision)}</li>;
        })}</ul>
      </details>}
      <ul className="dreaming-evidence-list">{detail.settlements.flatMap(item => item.result.revisions.map(revision =>
        <li key={`${revision.id}:${revision.revision}`}>
          <strong>{revision.title}</strong> · {lifecycle[revision.lifecycle]} · {revisionText(revision.revision)}
          {revisionContent(revision)}
          <small>{pl ? "Nowe źródła w tym przebiegu" : "New sources in this run"} · {
            histories.get(revision.id)?.newSourcesByRun.get(detail.run.id) ?? 0}</small>
        </li>))}</ul>
    </details>}
    <div className="dreaming-actions" role="group" aria-label={label}>
      <button className="secondary-button" aria-pressed={!resolved} onClick={() => { setResolved(false); setLimit(8); }}>{pl ? "Otwarte" : "Open"} ({catalogue.active.length})</button>
      <button className="secondary-button" aria-pressed={resolved} onClick={() => { setResolved(true); setLimit(8); }}>{pl ? "Zakończone" : "Resolved"} ({catalogue.terminal.length})</button>
    </div>
    {!entries.length && <p>{resolved
      ? (pl ? "Brak zakończonych hipotez." : "No resolved hypotheses.")
      : (pl ? "Brak otwartych hipotez. Pierwsze mogą powstać podczas Dreaming V2." : "No open hypotheses. They can be created during Dreaming V2.")}</p>}
    <div className="dreaming-hypothesis-grid">{entries.slice(0, limit).map(entry => {
      const history = histories.get(entry.id);
      const revision = fullRevision(entry);
      const { counts, evidence } = summarizeDreamingHypothesis(history);
      const recentRevisions = Array.from(history?.revisions.values() ?? []).slice(-8).reverse();
      return <article className="dreaming-document" key={entry.id}><div>
        <strong>{entry.title}</strong>
        <small>{lifecycle[entry.lifecycle]} · {revisionText(entry.revision)}</small>
        {revision ? revisionContent(revision) : <p>{pl ? "Treść rewizji niedostępna." : "Revision content unavailable."}</p>}
        <details className="dreaming-disclosure" onToggle={event => {
          if (event.currentTarget.open) void checkSources(evidence);
        }}><summary>{pl ? "Dowody i historia" : "Evidence and history"}</summary>
          <p>{pl ? "Sesje z dowodami dla aktualnej treści" : "Sessions with evidence for the current claim"} · {counts.sessions}</p>
          <ul className="dreaming-evidence-list">{Object.entries(stances).map(([key, name]) =>
            <li key={key}>{name} · {counts[key as keyof typeof stances]}</li>)}</ul>
          <ul className="dreaming-evidence-list">{recentRevisions.map(({ revision, createdAt, runId }) =>
            <li key={`${runId}:${revision.revision}`}>{new Date(createdAt).toLocaleDateString(pl ? "pl" : "en")} · {
              revisionText(revision.revision)} · {assessments[revision.assessment]} · {revision.reasonSource === "system_action"
                ? (pl ? "Harness: " : "Harness: ") : revision.reasonSource === "hypothesis_basis"
                  ? (pl ? "Podstawa hipotezy: " : "Hypothesis basis: ") : ""}{revision.reason}</li>)}</ul>
          {[false, true].map(historical => {
            const assessments = evidence.filter(item => item.historical === historical);
            if (!assessments.length) return null;
            return <div key={String(historical)}>
              <strong>{historical ? (pl ? "Oceny historyczne" : "Historical assessments")
                : (pl ? "Aktualne oceny" : "Current assessments")}</strong>
              <ul className="dreaming-evidence-list">{assessments.map((item, index) =>
                <li key={`${item.eventId}:${index}`}>
                  <strong>{stances[item.stance]}</strong> · {revisionText(item.revision)} · {historical
                    ? (pl ? "Ocena historyczna" : "Historical assessment") : (pl ? "Aktualna ocena" : "Current assessment")}
                  {item.repeated && <small>{pl ? "Powtórne źródło" : "Repeated source"}</small>}
                  <p>{item.reason}</p>
                  <small>{sourceStatus[availability?.get(dreamingSourceKey(item)) ?? "unchecked"]}</small>
                </li>)}</ul>
            </div>;
          })}
          <code>{entry.id}</code>
        </details>
      </div></article>;
    })}</div>
    {limit < entries.length && <button className="secondary-button" onClick={() => setLimit(value => value + 8)}>{pl ? "Pokaż więcej" : "Show more"}</button>}
  </section>;
}
