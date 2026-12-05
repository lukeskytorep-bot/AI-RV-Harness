import { useEffect, useMemo, useRef, useState } from "react";
import { memoryCompressionTarget } from "../../aiCenter/memoryValidation";
import { SafeMarkdown } from "../../components/SafeMarkdown";
import type { inspectDreamingV2Run } from "../../dreaming/v2History";
import {
  readCanonicalDreamingJson, type DreamingV2Run, type HypothesisCatalog, type HypothesisSettlement, type HypothesisScope,
} from "../../dreaming/v2StorageContract";
import type { DreamingV2SettlementRow } from "../../storage/dreamingV2";
import type { AppRepository } from "../../storage/repository";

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
      repository.getExistingFieldGuideBundle(viewer, saved.snapshot.fieldGuideLanguage ?? saved.snapshot.language),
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
    skipped: pl ? "Pominięto: bez zmian" : "Skipped: no changes needed",
    preserved: pl ? "Zachowano poprzednią wersję" : "Previous version retained",
    conflict: pl ? "Konflikt pamięci" : "Memory conflict",
  };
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
    {run.preflightRefusal && <p className="dreaming-attention">{pl ? "Żądanie przekracza sprawdzony limit trasy." : "The request exceeds the verified route limit."}</p>}
    {state === "conflict" && <p className="dreaming-attention">{pl ? "Pamięć zmieniła się od przygotowania. Ten przebieg nie może zostać wznowiony."
      : "Memory changed after preparation. This run cannot resume."}</p>}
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
      const change = result?.status === "updated" && content !== undefined ? changedSpan(captured.content, content) : 0;
      return <section key={stage} className="dreaming-document">
        <div><strong>{operationLabel(stage)}</strong>
          <small>{result ? statuses[result.status] : pl ? "Oczekuje na rozliczenie" : "Awaiting settlement"}</small>
          {rationale && <p>{rationale}</p>}
          {promoted.length > 0 && <p>{content !== undefined
            ? <a href={`#${id}`} onClick={() => setOpenedVersion(result?.versionId ?? undefined)}>{pl ? "Przeniesiono do pamięci" : "Consolidated into memory"}</a>
            : (pl ? "Przeniesiono do pamięci" : "Consolidated into memory")} · {promoted.map(item => item.title).join(", ")}</p>}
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
      <ol className="dreaming-evidence-list">{run.attempts.map(({ operation, turn, slot, outcome, contractSha256 }) => {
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
        return <li key={`${operation}:${turn}:${slot}`}>
          <details className="dreaming-disclosure"><summary>{operationLabel(operation)} · {pl ? "próba" : "attempt"} {slot + 1} · {
            normalization?.operations.length ? (pl ? "Znormalizowano i przyjęto" : "Normalized and accepted")
              : validation?.kind === "rejected" || outcome?.kind === "failed" ? (pl ? "Nieudana" : "Failed")
              : validation?.kind === "accepted" ? (pl ? "Przyjęto" : "Accepted")
              : outcome?.kind === "resolved_unknown" ? (pl ? "Zatwierdzono ponowienie" : "Retry approved")
              : response ? (pl ? "Odpowiedź zapisana" : "Response saved")
              : pl ? "Wynik niepotwierdzony" : "Outcome unconfirmed"}</summary>
            {normalization?.operations.length ? <p>{normalization.operations.join(", ")}</p> : null}
            {outcome?.kind === "resolved_unknown" && <p>{outcome.decision?.reason}</p>}
            {validation?.kind === "rejected" && <pre>{validation.diagnostic ?? validation.reason}</pre>}
            {validation?.kind === "rejected" && validation.reason === "capacity" && (operation === "field_guide" || operation === "viewer_notes") && <p>
              {pl ? "Cel kompresji (90%)" : "Compression target (90%)"} · {memoryCompressionTarget(
                run.snapshot.preparation.memory[operation === "field_guide" ? "fieldGuide" : "viewerNotes"].capacityTokens)}
            </p>}
            {normalization && <code>{normalization.rawSha256} → {normalization.canonicalSha256}</code>}
            <code>{contractSha256}</code>
            {failure && <p>{failure}</p>}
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

type SourceAvailability = "available" | "unavailable" | "read_failed";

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

  async function checkSources(ids: string[]) {
    const active = pending.current;
    const request = Symbol();
    for (const id of ids) active.set(id, request);
    const results = await Promise.allSettled(ids.map(async id => (await repository.getRvSession(id))?.profileId === scope.profileId));
    const completed = results.flatMap((result, index): Array<[string, SourceAvailability]> => {
      const id = ids[index];
      if (active.get(id) !== request) return [];
      active.delete(id);
      return [[id, result.status === "rejected" ? "read_failed" : result.value ? "available" : "unavailable"]];
    });
    if (completed.length) setChecks(previous => {
      const next = new Map(previous?.key === scopeKey && previous.repository === repository ? previous.results : []);
      for (const [id, status] of completed) next.set(id, status);
      return { key: scopeKey, repository, results: next };
    });
  }
  const [limit, setLimit] = useState(8);
  const revisions = useMemo(() => rows.map(row => ({ ...row, result: readCanonicalDreamingJson<HypothesisSettlement>(row.payload) })), [rows]);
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
      <ul className="dreaming-evidence-list">{detail.settlements.flatMap(item => item.result.revisions.map(revision =>
        <li key={`${revision.id}:${revision.revision}`}>{revision.title} · {lifecycle[revision.lifecycle]}</li>))}</ul>
    </details>}
    <div className="dreaming-actions" role="group" aria-label={label}>
      <button className="secondary-button" aria-pressed={!resolved} onClick={() => { setResolved(false); setLimit(8); }}>{pl ? "Otwarte" : "Open"} ({catalogue.active.length})</button>
      <button className="secondary-button" aria-pressed={resolved} onClick={() => { setResolved(true); setLimit(8); }}>{pl ? "Zakończone" : "Resolved"} ({catalogue.terminal.length})</button>
    </div>
    {!entries.length && <p>{pl ? "Nie ma hipotez w tej grupie." : "There are no hypotheses in this group."}</p>}
    <div className="dreaming-hypothesis-grid">{entries.slice(0, limit).map(entry => {
      const active = catalogue.active.find(item => item.id === entry.id);
      const relevant = revisions.filter(row => row.result.revisions.some(revision => revision.id === entry.id));
      const evidence = relevant.flatMap(row => row.result.evidence.filter(item => item.hypothesisId === entry.id));
      return <article className="dreaming-document" key={entry.id}><div>
        <strong>{entry.title}</strong>
        <small>{lifecycle[entry.lifecycle]}{active && ` · ${assessments[active.assessment]}`}</small>
        {active && <p>{active.statement}</p>}
        {active && <p><strong>{pl ? "Do sprawdzenia" : "To investigate"}</strong> {active.nextCheck}</p>}
        <details className="dreaming-disclosure" onToggle={event => {
          if (event.currentTarget.open) {
            void checkSources([...new Set(evidence.slice(-12).map(item => item.sessionId))]);
          }
        }}><summary>{pl ? "Dowody i historia" : "Evidence and history"}</summary>
          <p>{pl ? "Sesje z zapisanym dowodem" : "Sessions with recorded evidence"} · {new Set(evidence.map(item => item.sessionId)).size}</p>
          <ul className="dreaming-evidence-list">{relevant.slice(-8).reverse().map(row => {
            const revision = row.result.revisions.find(item => item.id === entry.id)!;
            return <li key={`${row.runId}:${revision.revision}`}>{new Date(row.createdAt).toLocaleDateString(pl ? "pl" : "en")} · {assessments[revision.assessment]} · {revision.reason}</li>;
          })}</ul>
          <ul className="dreaming-evidence-list">{evidence.slice(-12).reverse().map((item, index) => <li key={`${item.eventId}:${index}`}>{item.reason}{availability?.get(item.sessionId) === "unavailable" && <small>{pl ? "Źródło jest niedostępne." : "Source is unavailable."}</small>}
            {availability?.get(item.sessionId) === "read_failed" && <small>{pl ? "Nie udało się sprawdzić źródła." : "Could not check the source."}</small>}</li>)}</ul>
          <code>{entry.id}</code>
        </details>
      </div></article>;
    })}</div>
    {limit < entries.length && <button className="secondary-button" onClick={() => setLimit(value => value + 8)}>{pl ? "Pokaż więcej" : "Show more"}</button>}
  </section>;
}
