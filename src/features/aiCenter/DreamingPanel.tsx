import { useEffect, useRef, useState } from "react";
import { sameDreamingGuidePair } from "../../dreaming/commonGuide";
import type { AiIdentity } from "../../aiCenter/types";
import { prepareDreaming, startPreparedDreaming, type DreamingPreparationInput } from "../../dreaming/prepare";
import { dreamingReviewProgress, type DreamingReviewProgress } from "../../dreaming/review";
import { dreamingMemoryProgress, executeDreamingMemory, type DreamingMemoryProgress } from "../../dreaming/memoryExecution";
import { executeDreamingReview } from "../../dreaming/reviewExecution";
import type { DreamingRun } from "../../dreaming/run";
import type { DreamingSourceCount } from "../../dreaming/sources";
import type { AppRepository } from "../../storage/repository";
import type { Profile } from "../../types";

interface Props {
  repository: AppRepository;
  profile: Profile;
  viewers: AiIdentity[];
  initialViewerId?: string;
  sessionLanguage: "pl" | "en";
  interfaceLanguage: "pl" | "en";
  timeoutMs: number;
}

export function DreamingPanel({ repository, profile, viewers, initialViewerId, sessionLanguage, interfaceLanguage, timeoutMs }: Props) {
  const pl = interfaceLanguage === "pl";
  const [viewerId, setViewerId] = useState(initialViewerId ?? "");
  const selectedViewer = viewers.find(viewer => viewer.id === viewerId) ?? (!initialViewerId && !viewerId ? viewers[0] : undefined);
  const [language, setLanguage] = useState(sessionLanguage);
  const [count, setCount] = useState<DreamingSourceCount>(10);
  const [mode, setMode] = useState<"full" | "concepts">("full");
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof prepareDreaming>>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [reviewRun, setReviewRun] = useState<DreamingRun>();
  const [review, setReview] = useState<DreamingReviewProgress>();
  const [memory, setMemory] = useState<DreamingMemoryProgress>();
  const [running, setRunning] = useState(false);
  const reviewAbort = useRef<AbortController | null>(null);

  useEffect(() => () => reviewAbort.current?.abort(), []);

  async function runReview(run: DreamingRun) {
    if (reviewAbort.current) return;
    const controller = new AbortController();
    reviewAbort.current = controller;
    setReviewRun(run);
    setRunning(true);
    setError("");
    try {
      const execution = { repository, scope: run.scope, runId: run.id, signal: controller.signal };
      const progress = await executeDreamingReview({ ...execution, onProgress: setReview });
      setReview(progress);
      if (progress.state === "done") {
        controller.signal.throwIfAborted();
        setMemory(await executeDreamingMemory({ ...execution, onMemoryProgress: setMemory }));
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
      try {
        const savedRun = await repository.dreaming.get(run.scope, run.id);
        if (savedRun) {
          const progress = dreamingReviewProgress(savedRun);
          setReview(progress);
          if (progress.state === "done") setMemory(await dreamingMemoryProgress({ repository, scope: run.scope, runId: run.id }));
        }
      } catch {
        setError(pl ? "Nie udało się odczytać zapisanego postępu przeglądu." : "Could not reload the saved review progress.");
      }
    } finally {
      reviewAbort.current = null;
      setRunning(false);
    }
  }

  function change(update: () => void) {
    update();
    setPreview(undefined);
    setError("");
    setSaved("");
    setReview(undefined);
    setMemory(undefined);
    setReviewRun(undefined);
  }

  async function prepare(start: boolean, chosenGuide?: "pl" | "en") {
    if (!selectedViewer || busy || reviewAbort.current) return;
    setBusy(true);
    setError("");
    setSaved("");
    const input: DreamingPreparationInput = {
      repository, profile, viewerId: selectedViewer.id, language, requestedSessions: count,
      lexiconMode: mode, chosenGuide, timeoutMs,
    };
    try {
      if (start && preview) {
        const run = await startPreparedDreaming({ ...input, chosenGuide: preview.choice.language }, preview);
        setSaved(run.id);
        setPreview(undefined);
        if (run.snapshot?.preparation?.resources?.reviewProtocol === 1) {
          setReview(dreamingReviewProgress(run));
          await runReview(run);
        }
      } else {
        const next = await prepareDreaming(input);
        if (chosenGuide && (!preview?.choice.needsChoice || !sameDreamingGuidePair(preview.guides, next.guides))) {
          setPreview(await prepareDreaming({ ...input, chosenGuide: undefined }));
          return;
        }
        setPreview(next);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      if (start) setPreview(undefined);
    } finally { setBusy(false); }
  }

  const blockers = {
    sources: pl ? "Brak zgodnych ukończonych sesji." : "No matching completed sessions.",
    guide_choice: pl ? "Wybierz wspólny Field Guide." : "Choose the shared Field Guide.",
    legacy_guide: pl ? "Powiąż zachowany prompt w zakładce Nauka Viewera." : "Link the preserved prompt in Viewer Learning.",
    capacity: pl ? "Nie udało się potwierdzić wymaganej pojemności kontekstu lub wyjścia dla tej trasy." : "The required context or output capacity could not be verified for this route.",
    snapshot_size: pl ? "Pakiet przekracza limit zapisu. Zmniejsz liczbę sesji." : "The packet exceeds the storage limit. Select fewer sessions.",
  };
  const exclusions = {
    incomplete: pl ? "Sesja niedokończona" : "Session incomplete",
    other_workflow: pl ? "Poza zakresem Dreaming" : "Outside Dreaming scope",
    binding: pl ? "Inny Viewer, model, język lub brak potwierdzenia tożsamości" : "Different Viewer, model or language, or missing identity evidence",
    missing_reveal: pl ? "Brak zapisanego Revealu" : "Missing saved Reveal",
    missing_review: pl ? "Brak wypowiedzi Viewera po Revealu" : "Missing post-Reveal Viewer response",
    inconsistent_review: pl ? "Niezgodny zapis wypowiedzi Viewera" : "Inconsistent Viewer review records",
  };

  return <section className="panel training-config dreaming-panel">
    <details>
      <summary>{pl ? "Jak działa Dreaming?" : "How does Dreaming work?"}</summary>
      <p>{pl
        ? "Viewer korzysta z własnych wypowiedzi po Revealu z maksymalnie 10, 20 lub 30 ukończonych sesji RV i klasycznego Training w wybranym języku. Tryb słownika określa, czy późniejszy przegląd dostanie całą treść, czy odczyty pojęć. Po przeglądzie kolejność to Field Guide i Viewer Notes. Każdy dokument może pozostać bez zmian."
        : "The Viewer uses its own post-Reveal responses from up to 10, 20 or 30 completed RV and classic Training sessions in the chosen language. Lexicon mode selects the full reference or concept reads for review. Review precedes Field Guide and Viewer Notes, and either document can stay unchanged."}</p>
      <p>{pl
        ? "Próba na sucho sprawdza sesje, wersje pamięci i pojemność trasy. Gdy oba języki mają różne rozwinięte przewodniki, wybierz jeden. Start zapisuje przygotowany przebieg oraz wybór wspólnego przewodnika. Start uruchamia przegląd i aktualizację pamięci po poprawnym wyniku. STOP blokuje kolejne wywołania."
        : "Dry run checks sources, memory versions and route capacity. If both languages have distinct developed guides, choose one. Start saves the prepared run and shared guide choice. Start runs the review and updates memory after a valid result. STOP prevents further calls."}</p>
    </details>
    <div className="training-grid">
      <label>Viewer<select value={selectedViewer?.id ?? ""} disabled={busy || running} onChange={event => change(() => setViewerId(event.target.value))}>
        <option value="" disabled>{pl ? "Wybierz Viewera" : "Select Viewer"}</option>
        {viewers.map(viewer => <option key={viewer.id} value={viewer.id}>{viewer.modelDisplayName} · {viewer.credentialDisplay}</option>)}
      </select></label>
      <label>{pl ? "Język sesji" : "Session language"}<select value={language} disabled={busy || running} onChange={event => change(() => setLanguage(event.target.value as "pl" | "en"))}><option value="pl">Polski</option><option value="en">English</option></select></label>
      <label>{pl ? "Liczba sesji" : "Sessions"}<select value={count} disabled={busy || running} onChange={event => change(() => setCount(Number(event.target.value) as DreamingSourceCount))}>{[10, 20, 30].map(value => <option key={value}>{value}</option>)}</select></label>
      <label>{pl ? "Słownik pola" : "Field lexicon"}<select value={mode} disabled={busy || running} onChange={event => change(() => setMode(event.target.value as "full" | "concepts"))}><option value="full">{pl ? "Pełny" : "Full"}</option><option value="concepts">{pl ? "Pojęcia" : "Concepts"}</option></select></label>
    </div>
    <div className="training-actions">
      <button className="secondary-button" disabled={!selectedViewer || busy || running} onClick={() => void prepare(false)}>{pl ? "Próba na sucho" : "Dry run"}</button>
      {running
        ? <button className="stop-button" onClick={() => reviewAbort.current?.abort()}>STOP</button>
        : <button className="primary-button" disabled={!preview || preview.blockers.length > 0 || busy} onClick={() => void prepare(true)}>Start</button>}
      {!running && reviewRun && (review?.state === "ready" || memory?.state === "pending") && <button className="secondary-button" disabled={busy}
        onClick={() => void runReview(reviewRun)}>{pl ? "Wznów" : "Resume"}</button>}
    </div>
    {busy && !running && <p role="status">{pl ? "Sprawdzanie danych…" : "Checking inputs…"}</p>}
    {error && <p role="alert" className="provider-error">{error}</p>}
    {saved && <p role="status">{pl ? "Zapisano przygotowany przebieg" : "Prepared run saved"} {saved}</p>}
    {review && <section aria-label={pl ? "Postęp przeglądu" : "Review progress"}>
      <p role="status">{pl ? "Przegląd" : "Review"} · {review.turn}/4 · {
        review.state === "done" ? (pl ? "Gotowy" : "Complete")
          : review.state === "failed" ? (pl ? "Brak poprawnego wyniku" : "No valid result")
          : review.state === "uncertain" ? (pl ? "Niepewny wynik wywołania" : "Uncertain dispatch")
          : running ? (pl ? "W toku" : "Running") : (pl ? "Wstrzymany" : "Paused")
      } · {pl ? "Próba" : "Attempt"} {review.slot + 1}/2</p>
      {review.reads.length > 0 && <ul>{review.reads.flatMap(read => read.results.map(item =>
        <li key={`${read.turn}:${item.id}`}>{read.turn} · {item.id} · {{
          read: pl ? "odczytano" : "read",
          already_read: pl ? "wcześniej odczytano" : "already read",
          unknown_id: pl ? "nieznane ID" : "unknown ID",
          too_large: pl ? "przekroczony limit odczytu" : "read limit exceeded",
        }[item.status]}</li>))}</ul>}
      {review.result && <><p className="dreaming-guide-content">{review.result.summary}</p>
        <p>{pl ? "Sesje" : "Sessions"} {review.result.sourceIds.join(", ")}</p></>}
    </section>}
    {memory && <section aria-label={pl ? "Rozliczenie pamięci" : "Memory settlement"}>
      <p role="status">{{
        pending: running ? (pl ? "Aktualizacja pamięci…" : "Updating memory…") : (pl ? "Aktualizacja wstrzymana" : "Memory update paused"),
        uncertain: pl ? "Niepewny wynik wywołania" : "Uncertain dispatch",
        conflict: pl ? "Konflikt wersji lub pojemności" : "Version or capacity conflict",
        complete: pl ? "Pamięć rozliczona" : "Memory settled",
        partial: pl ? "Zakończono częściowo" : "Partially complete",
        failed: pl ? "Zachowano oba dokumenty po nieudanych próbach" : "Both documents preserved after failed attempts",
      }[memory.state]}{memory.stage && ` · ${memory.stage === "field_guide" ? "Field Guide" : "Viewer Notes"}`}</p>
      {(["field_guide", "viewer_notes"] as const).map(stage => {
        const result = memory.results[stage];
        return result && <p key={stage}>{stage === "field_guide" ? "Field Guide" : "Viewer Notes"} · {{
          updated: pl ? "zapisano nową wersję" : "new version saved",
          no_change: pl ? "bez zmian" : "no change",
          preserved: pl ? "zachowano poprzednią wersję" : "previous version preserved",
          conflict: pl ? "konflikt" : "conflict",
        }[result.status]}{result.versionId && ` · ${result.versionId}`}</p>;
      })}
    </section>}
    {preview && <section>
      <h3>{pl ? "Wybrane sesje" : "Selected sessions"} ({preview.selection.selected.length}/{count})</h3>
      <ul>{preview.selection.selected.map(id => <li key={id}>{id}
        {preview.snapshot.sources?.filter(source => source.sessionId === id).map(source => {
          const status = preview.preparation.resources.sourceHistory?.[source.eventId];
          return status && <small key={source.eventId}> · {{
            new: pl ? "nowe" : "new", repeated: pl ? "powtórzone" : "repeated", changed: pl ? "zmienione" : "changed",
          }[status]}</small>;
        })}
      </li>)}</ul>
      {preview.selection.excluded.length > 0 && <details>
        <summary>{pl ? "Wykluczenia" : "Exclusions"} ({preview.selection.excluded.length})</summary>
        <ul>{preview.selection.excluded.map(({ sessionId, reason }) => <li key={sessionId}>{sessionId} · {exclusions[reason]}</li>)}</ul>
      </details>}
      <p>{preview.snapshot.modelRoute} · Field Guide {preview.choice.language.toUpperCase()} · {preview.preparation.memory.fieldGuide.versionId ?? "—"} · {preview.preparation.memory.fieldGuide.capacityTokens} tokens</p>
      <p>Viewer Notes · {preview.preparation.memory.viewerNotes.versionId ?? "—"} · {preview.preparation.memory.viewerNotes.capacityTokens} tokens</p>
      <p>{pl ? "Partie źródeł" : "Source batches"} {preview.preparation.resources.sourceBatches.length} · {pl ? "Tury przeglądu" : "Review turns"} ≤ {preview.preparation.resources.maxReviewTurns} · {pl ? "Wywołania" : "Dispatches"} ≤ {preview.preparation.resources.maxDispatches}</p>
      <ul>{preview.preparation.resources.budgets.map(budget => <li key={`${budget.operation}:${budget.slot}`}>
        {budget.operation} · {pl ? "próba" : "attempt"} {budget.slot + 1} · {pl ? "wyjście żądane / efektywne" : "requested / effective output"} {budget.requestedOutputTokens} / {budget.effectiveOutputTokens ?? "—"} · {pl ? "kontekst" : "context"} {budget.requiredContext}{!budget.verified && (pl ? " (niepotwierdzony)" : " (unverified)")} · {pl ? "limit czasu" : "timeout"} {Math.round((preview.preparation.route.streamingMode === "streaming" ? budget.timeout.absoluteEmergencyTimeoutMs : budget.timeout.nonStreamingTimeoutMs) / 1000)} s
      </li>)}</ul>
      <details>
        <summary>{pl ? "Kontrakt przebiegu" : "Run contract"}</summary>
        <p style={{ overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>{preview.preparation.resources.controllerInstruction}</p>
      </details>
      {preview.blockers.length > 0 && <ul>{preview.blockers.map(blocker => <li key={blocker}>{blockers[blocker]}</li>)}</ul>}
      {preview.choice.needsChoice && <div className="dreaming-guide-comparison" aria-label={pl ? "Porównanie przewodników PL i EN" : "Compare PL and EN guides"}>
        {(["pl", "en"] as const).map(item => <section key={item}>
          <h4>Field Guide {item.toUpperCase()}</h4>
          <div className="dreaming-guide-content">{preview.guides[item]?.content}</div>
          <button className="secondary-button" disabled={busy} onClick={() => void prepare(false, item)}>
            {pl ? "Użyj przewodnika" : "Use guide"} {item.toUpperCase()}
          </button>
        </section>)}
      </div>}
    </section>}
  </section>;
}
