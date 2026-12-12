import { prepareDreamingV2, startPreparedDreamingV2 } from "../../dreaming/prepareV2";
import { SingleDreaming053Panel } from "./SingleDreaming053Panel";
import { dreamingV2Input, dreamingV2State, inspectDreamingV2Run } from "../../dreaming/v2History";
import { executeDreamingV2 } from "../../dreaming/v2Execution";
import type { DreamingV2Run } from "../../dreaming/v2StorageContract";
import { DreamingV2Results, DreamingHypotheses } from "./DreamingV2Results";
import { useEffect, useRef, useState } from "react";
import { Activity, AlertTriangle, BookOpen, BrainCircuit, CheckCircle2, Download, History, NotebookPen, Play, ScanLine, ShieldCheck, SlidersHorizontal, Sparkles, Square } from "lucide-react";
import { SafeMarkdown } from "../../components/SafeMarkdown";
import "./DreamingPanel.css";
import { sameDreamingGuidePair } from "../../dreaming/commonGuide";
import type { AiIdentity } from "../../aiCenter/types";
import { prepareDreaming, startPreparedDreaming, type DreamingPreparationInput } from "../../dreaming/prepare";
import { dreamingReviewProgress, type DreamingReviewProgress } from "../../dreaming/review";
import { dreamingMemoryRejectionDetail } from "../../dreaming/memoryProposals";
import { decodeDreamingJson } from "../../dreaming/responseJson";
import { executeDreamingMemory, type DreamingMemoryProgress } from "../../dreaming/memoryExecution";
import { executeDreamingReview } from "../../dreaming/reviewExecution";
import { approveDreamingRetry, inspectDreamingRun } from "../../dreaming/history";
import { saveDreamingExport, saveDreamingV2Export } from "../../exports/dreaming";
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

type RunDetails = Awaited<ReturnType<typeof inspectDreamingRun>> & { variant: 1 };
type V2Details = Awaited<ReturnType<typeof inspectDreamingV2Run>>;
type V2HistoryRow = Pick<V2Details, "variant" | "run" | "state">;
type SavedRun = RunDetails | V2HistoryRow;
type Preview = { variant: 1; data: Awaited<ReturnType<typeof prepareDreaming>> }
  | { variant: 2; data: Awaited<ReturnType<typeof prepareDreamingV2>> & { preparation: DreamingV2Run["snapshot"]["preparation"] } };


export function DreamingPanel(props: Props) {
  const [contract, setContract] = useState<1|2|"checking"|"error">(
    props.repository.getFieldGuideStorageContractVersion ? "checking" : 1,
  );
  useEffect(() => {
    let live = true;
    setContract(props.repository.getFieldGuideStorageContractVersion ? "checking" : 1);
    if (props.repository.getFieldGuideStorageContractVersion) {
      void props.repository.getFieldGuideStorageContractVersion().then(
        version => {if (live) setContract(version);},
        () => {if (live) setContract("error");},
      );
    }
    return () => { live = false; };
  },[props.repository]);
  if (contract === "checking") return <div role="status">Checking Dreaming storage contract…</div>;
  if (contract === "error") return <div role="alert">Dreaming storage contract could not be verified. No legacy fallback is allowed.</div>;
  if (contract === 2) return <SingleDreaming053Panel key={`${props.profile.id}:${props.initialViewerId ?? ""}`} repository={props.repository}
    profile={props.profile} viewers={props.viewers} initialViewerId={props.initialViewerId}
    sessionLanguage={props.sessionLanguage} interfaceLanguage={props.interfaceLanguage} timeoutMs={props.timeoutMs} />;

  const identity = JSON.stringify([props.profile.id, props.initialViewerId, props.sessionLanguage,
    props.viewers.map(viewer => JSON.stringify([viewer.id, viewer.modelRoute, viewer.routeStatus])).sort()]);
  return <DreamingPanelSession key={identity} {...props} />;
}

function DreamingPanelSession({ repository, profile, viewers, initialViewerId, sessionLanguage, interfaceLanguage, timeoutMs }: Props) {
  const pl = interfaceLanguage === "pl";
  const [viewerId, setViewerId] = useState(initialViewerId ?? "");
  const selectedViewer = viewers.find(viewer => viewer.id === viewerId) ?? (!initialViewerId && !viewerId ? viewers[0] : undefined);
  const [language, setLanguage] = useState(sessionLanguage);
  const [count, setCount] = useState<DreamingSourceCount>(10);
  const [mode, setMode] = useState<"full" | "concepts">("full");
  const [variant, setVariant] = useState<1 | 2>(1);
  const [previewState, setPreview] = useState<Preview>();
  const preview = previewState?.data;
  const [v2Detail, setV2Detail] = useState<V2Details>();
  const [v2Running, setV2Running] = useState<DreamingV2Run>();
  const [v2Error, setV2Error] = useState(false);
  const [hypotheses, setHypotheses] = useState<Awaited<ReturnType<AppRepository["dreamingV2"]["history"]>>>();
  const [v2History, setV2History] = useState<V2HistoryRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [reviewRun, setReviewRun] = useState<DreamingRun>();
  const [review, setReview] = useState<DreamingReviewProgress>();
  const [memory, setMemory] = useState<DreamingMemoryProgress>();
  const [running, setRunning] = useState(false);
  const [detail, setDetail] = useState<RunDetails>();
  const [history, setHistory] = useState<RunDetails[]>([]);
  const [historyError, setHistoryError] = useState(false);
  const [historyRevision, refreshHistory] = useState(0);
  const [retryReason, setRetryReason] = useState("");
  const reviewAbort = useRef<AbortController | null>(null);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      reviewAbort.current?.abort();
    };
  }, []);
  const selectedViewerId = selectedViewer?.id;
  const selectedModelRoute = selectedViewer?.modelRoute;
  const openedRunId = v2Detail?.run.id ?? v2Running?.id ?? reviewRun?.id;

  useEffect(() => {
    if (!selectedViewerId || !selectedModelRoute || !repository.dreamingV2) return;
    const scope = { profileId: profile.id, viewerId: selectedViewerId, modelRoute: selectedModelRoute, language };
    let active = true;
    let request = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read() {
      const current = ++request;
      clearTimeout(timer);
      try {
        const [runs, catalogue] = await Promise.all([repository.dreamingV2.list(scope), repository.dreamingV2.history(scope)]);
        const rows = runs.map(run => ({ variant: 2 as const, run, state: dreamingV2State(run, catalogue.rows) }));
        const opened = rows.find(row => row.run.id === openedRunId);
        const detail = opened && !reviewAbort.current
          ? await inspectDreamingV2Run({ repository, scope, runId: opened.run.id }, opened.run, catalogue.rows) : undefined;
        if (!active || current !== request) return;
        setV2History(rows);
        setHypotheses(catalogue);
        setV2Error(false);
        if (detail && !reviewAbort.current) setV2Detail(detail);
        if (rows.some(row => row.state === "running")) timer = setTimeout(() => void read(), 3000);
      } catch {
        if (active && current === request) {
          setV2History([]);
          setHypotheses(undefined);
          setV2Detail(undefined);
          setV2Error(true);
        }
      }
    }
    const focus = () => void read();
    void read();
    window.addEventListener("focus", focus);
    return () => { active = false; clearTimeout(timer); window.removeEventListener("focus", focus); };
  }, [repository, profile.id, selectedViewerId, selectedModelRoute, language, openedRunId, historyRevision]);

  useEffect(() => {
    if (!selectedViewerId || !repository.dreaming) return;
    const scope = { profileId: profile.id, viewerId: selectedViewerId };
    const controller = new AbortController();
    let request = 0;
    let refresh: ReturnType<typeof setTimeout> | undefined;
    const readHistory = async () => {
      const current = ++request;
      clearTimeout(refresh);
      try {
        const runs = await repository.dreaming.list(scope);
        const rows = await Promise.all(runs.map(async run => ({ ...(await inspectDreamingRun({ repository, scope, runId: run.id }, run)), variant: 1 as const })));
        if (controller.signal.aborted || current !== request) return;
        setHistory(rows);
        setHistoryError(false);
        const opened = rows.find(row => row.run.id === openedRunId);
        if (opened && !reviewAbort.current) {
          setDetail(opened);
          setReview(opened.review);
          setMemory(opened.memory);
        }
        if (rows.some(row => row.state === "running")) refresh = setTimeout(() => void readHistory(), 3_000);
      } catch {
        if (!controller.signal.aborted && current === request) setHistoryError(true);
      }
    };
    const onFocus = () => void readHistory();
    void readHistory();
    window.addEventListener("focus", onFocus);
    return () => {
      controller.abort();
      clearTimeout(refresh);
      window.removeEventListener("focus", onFocus);
    };
  }, [repository, profile.id, selectedViewerId, openedRunId, historyRevision]);

  function showRun(row?: RunDetails) {
    setV2Detail(undefined);
    setDetail(row);
    setReview(row?.review);
    setMemory(row?.memory);
    setReviewRun(row?.run);
    setRetryReason("");
  }

  async function loadRun(run: DreamingRun) {
    const fresh = await repository.dreaming.get(run.scope, run.id);
    if (!fresh) throw new Error(pl ? "Nie znaleziono przebiegu Dreaming." : "Dreaming run not found.");
    return { ...(await inspectDreamingRun({ repository, scope: fresh.scope, runId: fresh.id }, fresh)), variant: 1 as const };
  }

  async function savedAction(action: "open" | "cancel" | "approve" | "export", run: DreamingRun) {
    if (busy || reviewAbort.current) return;
    setBusy(true);
    setError("");
    try {
      const execution = { repository, scope: run.scope, runId: run.id };
      if (action === "export") {
        await saveDreamingExport(execution, pl ? "Wybierz folder eksportu Dreaming" : "Choose Dreaming export folder");
        return;
      }
      const current = await loadRun(run);
      if (action === "approve") {
        if (!current.retry || !detail?.retry
          || current.run.revision !== detail.run.revision) {
          showRun(current);
          throw new Error(pl ? "Stan próby się zmienił. Sprawdź zapis przebiegu." : "The attempt changed. Review the saved run.");
        }
        await approveDreamingRetry(execution, current.retry, retryReason);
      } else if (action === "cancel") {
        if (!current.canCancel) {
          showRun(current);
          return;
        }
        await repository.dreaming.cancel(run.scope, run.id, current.run.revision);
      }
      setPreview(undefined);
      setSaved("");
      showRun(action === "open" ? current : await loadRun(run));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
      refreshHistory(value => value + 1);
    }
  }

  async function loadV2(run: DreamingV2Run) {
    const input = dreamingV2Input(repository, run);
    const fresh = await repository.dreamingV2.get(input.scope, run.id);
    if (!fresh) throw new Error(pl ? "Nie znaleziono przebiegu Dreaming." : "Dreaming run not found.");
    return inspectDreamingV2Run(input, fresh);
  }

  async function savedV2Action(action: "open" | "cancel" | "approve" | "export", row: V2HistoryRow) {
    if (busy || reviewAbort.current) return;
    setBusy(true);
    setError("");
    try {
      const input = dreamingV2Input(repository, row.run);
      if (action === "export") {
        await saveDreamingV2Export(input, pl ? "Wybierz folder eksportu Dreaming" : "Choose Dreaming export folder");
        return;
      }
      const current = await loadV2(row.run);
      if (action === "approve" && current.retry) await repository.dreamingV2.approveUnknown(input.scope, input.runId, current.run.revision, retryReason);
      if (action === "cancel" && current.canCancel) await repository.dreamingV2.cancel(input.scope, input.runId, current.run.revision);
      const next = action === "open" ? current : await loadV2(row.run);
      showRun();
      setSaved("");
      setV2Detail(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
      refreshHistory(value => value + 1);
    }
  }

  async function runV2(run: DreamingV2Run) {
    if (!mounted.current || reviewAbort.current) return;
    const controller = new AbortController();
    reviewAbort.current = controller;
    showRun();
    setV2Running(run);
    setRunning(true);
    setError("");
    try {
      await executeDreamingV2({ ...dreamingV2Input(repository, run), signal: controller.signal, onRun: setV2Running });
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      try { setV2Detail(await loadV2(run)); }
      catch { setV2Error(true); }
      reviewAbort.current = null;
      setV2Running(undefined);
      setRunning(false);
      refreshHistory(value => value + 1);
    }
  }

  async function runReview(run: DreamingRun) {
    if (!mounted.current || reviewAbort.current) return;
    const controller = new AbortController();
    reviewAbort.current = controller;
    setReviewRun(run);
    setDetail(undefined);
    setMemory(undefined);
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
    } finally {
      try {
        showRun(await loadRun(run));
      } catch {
        setError(pl ? "Nie udało się odczytać zapisanego postępu." : "Could not reload the saved progress.");
      }
      reviewAbort.current = null;
      setRunning(false);
      refreshHistory(value => value + 1);
    }
  }

  function change(update: () => void, clearScope = false) {
    update();
    setPreview(undefined);
    setError("");
    setSaved("");
    showRun();
    if (clearScope) {
      setHistory([]);
      setV2History([]);
      setHypotheses(undefined);
      setV2Error(false);
    }
  }

  async function prepare(start: boolean, chosenGuide?: "pl" | "en") {
    if (!selectedViewer || busy || reviewAbort.current || (variant === 2 && v2Error)) return;
    setBusy(true);
    setError("");
    setSaved("");
    const input: DreamingPreparationInput = {
      repository, profile, viewerId: selectedViewer.id, language, requestedSessions: count,
      lexiconMode: mode, chosenGuide, timeoutMs,
    };
    try {
      if (start && previewState) {
        const startInput = { ...input, chosenGuide: previewState.data.choice.language };
        if (previewState.variant === 2) {
          const run = await startPreparedDreamingV2(startInput, previewState.data);
          setPreview(undefined);
          setSaved(run.id);
          await runV2(run);
          return;
        }
        const run = await startPreparedDreaming(startInput, previewState.data);
        setSaved(run.id);
        setPreview(undefined);
        if (run.snapshot?.preparation?.resources?.reviewProtocol === 1) {
          setReview(dreamingReviewProgress(run));
          await runReview(run);
        }
      } else {
        async function dryRun(options: DreamingPreparationInput): Promise<Preview> {
          if (variant === 1) return { variant, data: await prepareDreaming(options) };
          const data = await prepareDreamingV2(options);
          return { variant, data: { ...data, preparation: data.snapshot.preparation } };
        }
        const next = await dryRun(input);
        setPreview(chosenGuide && (!preview?.choice.needsChoice || !sameDreamingGuidePair(preview.guides, next.data.guides))
          ? await dryRun({ ...input, chosenGuide: undefined }) : next);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      if (start) setPreview(undefined);
    } finally { setBusy(false); }
  }

  const blockers = {
    transport: pl ? "Żądanie przekracza limit transportu." : "The request exceeds the transport limit.",
    hypothesis_capacity: pl ? "Katalog hipotez przekracza limit kontekstu." : "The hypothesis catalogue exceeds the context limit.",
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
  const statusLabels = {
    running: pl ? "W toku" : "Running", paused: pl ? "Wstrzymany" : "Paused",
    conflict: pl ? "Konflikt pamięci" : "Memory conflict", uncertain: pl ? "Niepewne wywołanie" : "Uncertain dispatch",
    complete: pl ? "Ukończony" : "Complete", partial: pl ? "Częściowy" : "Partial",
    failed: pl ? "Nieudany" : "Failed", cancelled: pl ? "Anulowany" : "Cancelled",
    legacy: pl ? "Starszy przebieg" : "Legacy run", done: pl ? "Przegląd gotowy" : "Review complete",
  };
  const attemptLabels = {
    finished: pl ? "Zakończona" : "Finished",
    response_received: pl ? "Odpowiedź zapisana" : "Response saved",
    failed: pl ? "Nieudana" : "Failed",
    dispatch_unknown: pl ? "Niepewne wywołanie" : "Uncertain dispatch",
    resolved_unknown: pl ? "Zatwierdzono ponowienie" : "Retry approved",
  };
  const visibleHistory: SavedRun[] = [...history, ...v2History].filter(row => row.run.scope.profileId === profile.id
    && row.run.scope.viewerId === selectedViewerId).sort((a, b) => b.run.createdAt.localeCompare(a.run.createdAt));
  const showingV2 = Boolean(v2Detail || v2Running || (!detail && !reviewRun && variant === 2));
  function runAction(action: "open" | "export", row: SavedRun) {
    return row.variant === 2 ? savedV2Action(action, row) : savedAction(action, row.run);
  }

  const operationLabel = (operation: string) => ({
    review: showingV2 ? (pl ? "Eksploracja" : "Exploration") : (pl ? "Przegląd" : "Review"),
    reflection: pl ? "Refleksja" : "Reflection",
    reconsideration: pl ? "Ponowne rozpatrzenie" : "Reconsideration",
    consolidation: pl ? "Konsolidacja" : "Consolidation",
    field_guide: "Field Guide", viewer_notes: "Viewer Notes",
  })[operation] ?? operation;
  const failureLabel = (reason: string) => ({
    invalid_json: pl ? "Nieprawidłowy JSON" : "Invalid JSON",
    invalid_schema: pl ? "Niezgodny format odpowiedzi" : "Invalid response schema",
    capacity: pl ? "Przekroczona pojemność dokumentu" : "Document capacity exceeded",
    output_limit: pl ? "Osiągnięto limit wyjścia" : "Output limit reached",
    invalid_output: pl ? "Brak poprawnej odpowiedzi" : "Invalid final response",
    provider_failure: pl ? "Błąd dostawcy" : "Provider failure",
    resolved_unknown: pl ? "Zatwierdzono ponowienie" : "Retry approved",
    turn_limit: pl ? "Wyczerpano limit tur" : "Review turn limit reached",
  } as Record<string, string>)[reason] ?? reason;
  const resultLabels = {
    updated: pl ? "Zapisano nową wersję" : "New version saved",
    no_change: pl ? "Bez zmian" : "No change",
    preserved: pl ? "Zachowano poprzednią wersję" : "Previous version preserved",
    conflict: pl ? "Konflikt" : "Conflict",
  };
  const sourceStatuses = preview?.snapshot.sources?.map(source => preview?.preparation.resources.sourceHistory?.[source.eventId]) ?? [];
  const number = (value: number) => value.toLocaleString(pl ? "pl-PL" : "en-US");
  const phaseState = (stage: "review" | "field_guide" | "viewer_notes") => {
    if (stage === "review") {
      if (review?.state === "done") return "success";
      if (review?.state === "failed") return "error";
      if (review?.state === "uncertain") return "warning";
      return running ? "active" : review ? "warning" : "idle";
    }
    const result = memory?.results[stage];
    if (result?.status === "updated" || result?.status === "no_change") return "success";
    if (result?.status === "preserved" || result?.status === "conflict" || memory?.conflict?.stage === stage) return "warning";
    return memory?.stage === stage ? running ? "active" : "warning" : "idle";
  };
  const phases = [
    { stage: "review" as const, icon: <BrainCircuit size={20} />, description: pl ? "Analiza doświadczeń po Revealu" : "Analyze post-Reveal experiences" },
    { stage: "field_guide" as const, icon: <BookOpen size={20} />, description: pl ? "Rozwój przewodnika percepcyjnego" : "Refine perceptual guidance" },
    { stage: "viewer_notes" as const, icon: <NotebookPen size={20} />, description: pl ? "Aktualizacja osobistych wskazówek" : "Refine personal guidance" },
  ];
  const activeRun = Boolean(review || memory || detail);
  function settledRationale(stage: "field_guide" | "viewer_notes") {
    const result = memory?.results[stage];
    if (!detail || (result?.status !== "updated" && result?.status !== "no_change")) return undefined;
    const outcome = detail.run.attempts.filter(attempt => attempt.operation === stage).at(-1)?.outcome;
    if (outcome?.kind !== "response_received" || outcome.validation?.kind !== "accepted") return undefined;
    try {
      const { value } = decodeDreamingJson(outcome.receipt.text);
      return typeof value.changeSummary === "string" ? value.changeSummary.trim() : undefined;
    } catch { return undefined; }
  }

  return <section className="panel dreaming-panel">
    <header className="dreaming-hero">
      <div className="dreaming-hero-heading"><span className="dreaming-hero-icon"><Sparkles size={25} aria-hidden="true" /></span>
        <div><h2>Dreaming</h2><p>{pl ? "Przegląd doświadczeń i rozwój pamięci Viewera" : "Experience review and Viewer memory development"}</p></div>
      </div>
      <p className="dreaming-hero-copy">{pl ? "Viewer wraca do własnych analiz po Revealu, wyciąga wnioski i sam decyduje, czy zaktualizować pamięć. Oba dokumenty mogą pozostać bez zmian." : "The Viewer revisits its own post-Reveal analyses, draws conclusions and decides whether to update its memory. Either document may stay unchanged."}</p>
      <ol className="dreaming-steps" aria-label={pl ? "Etapy Dreaming" : "Dreaming stages"}>
        {(showingV2 ? [
          { stage: "review", icon: <ScanLine size={20} />, description: pl ? "Przegląd doświadczeń." : "Review of experiences." },
          { stage: "reflection", icon: <BrainCircuit size={20} />, description: pl ? "Pierwsze wnioski." : "Initial findings." },
          { stage: "reconsideration", icon: <Activity size={20} />, description: pl ? "Ponowna ocena dowodów." : "Reassess the evidence." },
          { stage: "consolidation", icon: <BookOpen size={20} />, description: "Field Guide · Viewer Notes" },
        ] : phases).map(({ stage, icon, description }, index) => {
          const v2Run = v2Running ?? v2Detail?.run;
          const accepted = v2Run?.attempts.some(attempt => attempt.operation === stage
            && attempt.outcome?.kind === "response_received" && attempt.outcome.validation?.kind === "accepted");
          const latest = v2Run?.attempts.at(-1)?.operation;
          const current = stage === "consolidation" ? latest === "field_guide" || latest === "viewer_notes" : latest === stage;
          const finished = stage === "consolidation" ? v2Run?.memoryV2?.viewer_notes && v2Detail?.state === "complete"
            : stage === "review" ? v2Detail?.review?.state === "done" || v2Run?.attempts.some(attempt => attempt.operation !== "review") : accepted;
          const state = showingV2 ? finished ? "success" : current && running ? "active"
            : current && v2Detail?.state === "failed" ? "error" : "idle" : phaseState(stage as typeof phases[number]["stage"]);
          const status = state === "success" ? (pl ? "Rozliczono" : "Settled") : state === "active" ? (pl ? "W toku" : "In progress")
            : state === "error" ? (pl ? "Nieudany" : "Failed") : state === "warning" ? (pl ? "Sprawdź wynik" : "Review outcome") : undefined;
          return <li key={stage} className={`dreaming-step is-${state}`} aria-current={state === "active" ? "step" : undefined}>
            <span className="dreaming-step-icon" aria-hidden="true">{state === "success" ? <CheckCircle2 size={20} /> : icon}</span>
            <div><small>{pl ? "ETAP" : "STEP"} {index + 1}</small><strong>{operationLabel(stage)}</strong><p>{description}</p>{status && <span className="dreaming-step-status">{status}</span>}</div>
          </li>;
        })}
      </ol>
      <details className="dreaming-disclosure">
        <summary>{pl ? "Jak działa Dreaming?" : "How does Dreaming work?"}</summary>
        <p>{pl ? "Standard V1 przegląda zapisane doświadczenia i może uaktualnić pamięć Viewera. Refleksja V2 dodaje ocenę hipotez oraz decyzję, które z nich warto zapisać w pamięci. Przebiegi obu wariantów są dostępne w historii."
          : "Standard V1 reviews saved experiences and can update Viewer memory. Reflection V2 also evaluates hypotheses and decides which to consolidate into memory. History shows runs from both variants."}</p>
        <p>{pl ? "Źródła: do 10, 20 lub 30 zakończonych sesji RV i klasycznego Training w wybranym języku. Wykorzystywane są wyłącznie wypowiedzi Viewera po Revealu. Słownik jest dostępny w całości lub poprzez odczyt wybranych pojęć." : "Sources: up to 10, 20 or 30 completed RV and classic Training sessions in the chosen language. Only the Viewer's post-Reveal responses are used. The lexicon is available in full or through selected concept reads."}</p>
        <p>{pl ? "Próba na sucho nie generuje odpowiedzi AI. Sprawdza źródła, pamięć i pojemność trasy. Gdy przewodniki PL i EN się różnią, wybierz wspólną wersję. Start zamraża przygotowanie. STOP wstrzymuje pracę; Wznów korzysta z zapisanego stanu. Anulowanie zachowuje dotychczasowe zapisy." : "Dry run does not generate an AI response. It checks sources, memory and route capacity. If PL and EN guides differ, select the shared version. Start freezes the preparation. STOP pauses work; Resume uses saved state. Cancellation retains existing records."}</p>
      </details>
    </header>

    <div className="dreaming-workspace">
      <div className="dreaming-main">
        <section className="dreaming-card" aria-label={pl ? "Przygotowanie Dreaming" : "Dreaming setup"}>
          <div className="dreaming-card-heading"><SlidersHorizontal size={19} aria-hidden="true" /><div><h3>{pl ? "Nowy przebieg" : "New run"}</h3><p>{pl ? "Wybierz Viewera oraz zakres doświadczeń." : "Choose the Viewer and experience scope."}</p></div></div>
          <div className="dreaming-config-grid">
            <label className="dreaming-viewer-control">Viewer<select value={selectedViewer?.id ?? ""} disabled={busy || running} onChange={event => change(() => setViewerId(event.target.value), true)}>
              <option value="" disabled>{pl ? "Wybierz Viewera" : "Select Viewer"}</option>
              {viewers.map(viewer => <option key={viewer.id} value={viewer.id}>{viewer.modelDisplayName} · {viewer.credentialDisplay}</option>)}
            </select></label>
            <label>{pl ? "Język sesji" : "Session language"}<select value={language} disabled={busy || running} onChange={event => change(() => setLanguage(event.target.value as "pl" | "en"), true)}><option value="pl">Polski</option><option value="en">English</option></select></label>
            <label>{pl ? "Liczba sesji" : "Sessions"}<select value={count} disabled={busy || running} onChange={event => change(() => setCount(Number(event.target.value) as DreamingSourceCount))}>{[10, 20, 30].map(value => <option key={value}>{value}</option>)}</select></label>
            <label className="dreaming-lexicon-control">{pl ? "Słownik pola" : "Field lexicon"}<select value={mode} disabled={busy || running} onChange={event => change(() => setMode(event.target.value as "full" | "concepts"))}><option value="full">{pl ? "Pełny" : "Full"}</option><option value="concepts">{pl ? "Pojęcia" : "Concepts"}</option></select>
              <small>{mode === "full" ? (pl ? "Cały słownik w kontekście przeglądu." : "Full reference in the review context.") : (pl ? "Viewer sam wybiera potrzebne pojęcia." : "The Viewer selects relevant concepts.")}</small>
            </label>
            {repository.dreamingV2 && <label>{pl ? "Wariant" : "Variant"}
              <select value={variant} disabled={busy || running} onChange={event => change(() => setVariant(event.target.value === "2" ? 2 : 1))}>
                <option value={1}>Standard V1</option><option value={2}>{pl ? "Refleksja V2" : "Reflection V2"}</option>
              </select>
              {variant === 2 && <small>{pl ? "Dwa dodatkowe zadania. Maksymalnie 16 prób." : "Two additional tasks. Up to 16 attempts."}</small>}
            </label>}
          </div>
          <div className="dreaming-actions">
            <button className="secondary-button" disabled={!selectedViewer || busy || running || (variant === 2 && v2Error)} onClick={() => void prepare(false)}><ScanLine size={16} aria-hidden="true" />{pl ? "Próba na sucho" : "Dry run"}</button>
            {running ? <button className="stop-button" onClick={() => reviewAbort.current?.abort()}><Square size={15} aria-hidden="true" />STOP</button>
              : <button className="primary-button" disabled={!preview || preview.blockers.length > 0 || busy || (variant === 2 && v2Error)} onClick={() => void prepare(true)}><Play size={16} aria-hidden="true" />Start</button>}
          </div>
          {!preview && !running && <p className="dreaming-hint">{pl ? "Najpierw wykonaj próbę na sucho. Start uaktywni się po sprawdzeniu warunków." : "Run a dry check first. Start becomes available after validation."}</p>}
          {busy && !running && <p role="status" className="dreaming-hint">{pl ? "Sprawdzanie danych…" : "Checking inputs…"}</p>}
          {error && <p role="alert" className="provider-error dreaming-error">{error}</p>}
        </section>

        {preview && <section className="dreaming-card" aria-label={pl ? "Wynik próby na sucho" : "Dry run result"}>
          <div className="dreaming-card-heading"><ShieldCheck size={19} aria-hidden="true" /><div><h3>{pl ? "Gotowość do Start" : "Readiness"}</h3><p>{preview.blockers.length ? (pl ? "Wymagana uwaga przed rozpoczęciem." : "Review the blockers before starting.") : (pl ? "Warunki przygotowania spełnione." : "Preparation checks passed.")}</p></div><span className={`dreaming-status is-${preview.blockers.length ? "warning" : "success"}`}>{preview.blockers.length ? (pl ? "Sprawdź" : "Review") : (pl ? "Gotowe" : "Ready")}</span></div>
          <div className="dreaming-metrics">
            <div><small>{pl ? "Wybrane sesje" : "Selected sessions"}</small><strong>{preview.selection.selected.length}<span> / {count}</span></strong></div>
            <div><small>{pl ? "Partie źródeł" : "Source batches"}</small><strong>{preview.preparation.resources.sourceBatches.length}</strong></div>
            <div><small>{pl ? "Maks. wywołań" : "Max. calls"}</small><strong>{preview.preparation.resources.maxDispatches}</strong></div>
            {previewState?.variant === 2 && <div><small>{pl ? "Aktywne hipotezy" : "Active hypotheses"}</small>
              <strong>{previewState.data.snapshot.hypotheses.active.length}</strong></div>}
          </div>
          {sourceStatuses.some(Boolean) && <div className="dreaming-source-counts"><span>{pl ? "Źródła:" : "Sources:"}</span>{(["new", "repeated", "changed"] as const).map(status => <span key={status} className={`dreaming-source-${status}`}><strong>{sourceStatuses.filter(value => value === status).length}</strong> {({ new: pl ? "nowe" : "new", repeated: pl ? "powtórzone" : "repeated", changed: pl ? "zmienione" : "changed" })[status]}</span>)}</div>}
          <div className="dreaming-memory-cards">
            <div className="dreaming-document"><BookOpen size={20} aria-hidden="true" /><div><strong>Field Guide · {preview.choice.language.toUpperCase()}</strong><small>{number(preview.preparation.memory.fieldGuide.capacityTokens)} {pl ? "tokenów pojemności" : "token capacity"}</small></div></div>
            <div className="dreaming-document"><NotebookPen size={20} aria-hidden="true" /><div><strong>Viewer Notes</strong><small>{number(preview.preparation.memory.viewerNotes.capacityTokens)} {pl ? "tokenów pojemności" : "token capacity"}</small></div></div>
          </div>
          {preview.blockers.length > 0 && <ul className="dreaming-blockers" role="status">{preview.blockers.map(blocker => <li key={blocker}><AlertTriangle size={15} aria-hidden="true" />{blockers[blocker]}</li>)}</ul>}
          {previewState?.variant === 2
            && previewState.data.snapshot.preparation.route.provider === "custom_openai"
            && previewState.data.snapshot.preparation.resources.customCapacityPolicyVersion === 1 && <p role="status">
            {pl ? "Custom OpenAI-compatible (np. Venice): brak części danych o limitach lub niezgodność z pesymistyczną prognozą ponowienia nie blokują rozpoczęcia. Budżet wyjścia ograniczono do deklarowanego maksimum albo do 16 384 tokenów, gdy maksimum jest nieznane. Rzeczywiste żądanie jest sprawdzane przed każdą próbą; znany zbyt mały kontekst może zatrzymać konkretny krok bez wysyłki. Możesz kontynuować na własnym serwerze."
              : "Custom OpenAI-compatible (e.g. Venice): missing capability fields or an oversized hypothetical retry do not block Start. Output is capped at the reported maximum, or 16,384 tokens when unknown. Each actual request is checked before dispatch; a known insufficient context may stop a specific step without sending it. You can proceed with your endpoint."}
          </p>}
          {!(previewState?.variant === 2
            && previewState.data.snapshot.preparation.route.provider === "custom_openai"
            && previewState.data.snapshot.preparation.resources.customCapacityPolicyVersion === 1)
            && preview.preparation.resources.budgets.some(budget => budget.unconfirmedOutput) && <p role="status">
            {pl ? "Provider podał pojemność kontekstu. Limit odpowiedzi pozostaje nieznany i provider może odrzucić żądanie."
              : "The provider reported its context window. The output limit is unknown and the provider may reject the request."}
          </p>}
          {preview.choice.needsChoice && <div className="dreaming-guide-comparison" aria-label={pl ? "Porównanie przewodników PL i EN" : "Compare PL and EN guides"}>
            {(["pl", "en"] as const).map(item => <section key={item} className="dreaming-guide-choice">
              <h4>Field Guide {item.toUpperCase()}</h4><div className="dreaming-guide-content">{preview.guides[item]?.content}</div>
              <button className="secondary-button" disabled={busy || running} onClick={() => void prepare(false, item)}>{pl ? "Użyj przewodnika" : "Use guide"} {item.toUpperCase()}</button>
            </section>)}
          </div>}
          <details className="dreaming-disclosure"><summary>{pl ? "Wybrane sesje" : "Selected sessions"} ({preview.selection.selected.length}/{count})</summary>
            <ol className="dreaming-evidence-list">{preview.selection.selected.map(id => <li key={id}><code>{id}</code>
              {preview.snapshot.sources?.filter(source => source.sessionId === id).map(source => {
                const status = preview.preparation.resources.sourceHistory?.[source.eventId];
                return status && <small key={source.eventId}> · {{ new: pl ? "nowe" : "new", repeated: pl ? "powtórzone" : "repeated", changed: pl ? "zmienione" : "changed" }[status]}</small>;
              })}</li>)}</ol>
          </details>
          {preview.selection.excluded.length > 0 && <details className="dreaming-disclosure"><summary>{pl ? "Wykluczenia" : "Exclusions"} ({preview.selection.excluded.length})</summary>
            <ul className="dreaming-evidence-list">{preview.selection.excluded.map(({ sessionId, reason }) => <li key={sessionId}><code>{sessionId}</code> · {exclusions[reason]}</li>)}</ul></details>}
          <details className="dreaming-disclosure"><summary>{pl ? "Diagnostyka przygotowania" : "Preparation diagnostics"}</summary>
            <dl className="dreaming-technical"><dt>{pl ? "Trasa" : "Route"}</dt><dd>{preview.snapshot.modelRoute}</dd><dt>Field Guide ID</dt><dd>{preview.preparation.memory.fieldGuide.versionId ?? "—"}</dd><dt>Viewer Notes ID</dt><dd>{preview.preparation.memory.viewerNotes.versionId ?? "—"}</dd><dt>{pl ? "Maks. tur" : "Max. turns"}</dt><dd>{preview.preparation.resources.maxReviewTurns}</dd></dl>
            <ul className="dreaming-evidence-list">{preview.preparation.resources.budgets.map(budget => <li key={`${"phasePath" in budget ? budget.phasePath ?? budget.operation : budget.operation}:${budget.slot}`}><strong>{operationLabel(budget.operation)} · {pl ? "próba" : "attempt"} {budget.slot + 1}</strong><br />{pl ? "Wyjście żądane / efektywne" : "Requested / effective output"} {number(budget.requestedOutputTokens)} / {budget.effectiveOutputTokens == null ? "—" : number(budget.effectiveOutputTokens)} · {pl ? "kontekst" : "context"} {number(budget.requiredContext)}{budget.unconfirmedOutput && (pl ? " (ostrzegawczo: niepotwierdzony)" : " (advisory: unconfirmed)")}{!budget.verified && !budget.unconfirmedOutput && (pl ? " (niepotwierdzony)" : " (unverified)")} · {pl ? "limit czasu" : "timeout"} {Math.round((preview.preparation.route.streamingMode === "streaming" ? budget.timeout.absoluteEmergencyTimeoutMs : budget.timeout.nonStreamingTimeoutMs) / 1000)} s</li>)}</ul>
            <details className="dreaming-disclosure"><summary>{pl ? "Kontrakt przebiegu" : "Run contract"}</summary><pre>{preview.preparation.resources.controllerInstruction}</pre></details>
          </details>
        </section>}

        {(v2Detail || v2Running) && <DreamingV2Results repository={repository} detail={v2Detail} live={v2Running} pl={pl} busy={busy}
          retryReason={retryReason} setRetryReason={setRetryReason} operationLabel={operationLabel} statusLabels={statusLabels}
          onResume={() => { if (v2Detail) void runV2(v2Detail.run); }}
          onCancel={() => { if (v2Detail) void savedV2Action("cancel", v2Detail); }}
          onApprove={() => { if (v2Detail) void savedV2Action("approve", v2Detail); }} />}
        {activeRun && <section className="dreaming-card dreaming-result-card" aria-label={pl ? "Przebieg i wyniki" : "Run and results"}>
          <div className="dreaming-card-heading"><Activity size={19} aria-hidden="true" /><div><h3>{pl ? "Przebieg i wyniki" : "Run and results"}</h3><p>{reviewRun ? new Date(reviewRun.createdAt).toLocaleString(interfaceLanguage) : (pl ? "Bieżący przebieg" : "Current run")}</p></div>
            {running ? <span className="dreaming-status is-active" role="status">{statusLabels.running}</span> : detail && <span className={`dreaming-status is-${detail.state === "complete" ? "success" : detail.state === "failed" ? "error" : detail.state === "cancelled" || detail.state === "legacy" ? "idle" : "warning"}`} role="status">{statusLabels[detail.state]}</span>}
          </div>
          {!running && reviewRun && detail && (detail.state === "paused" || detail.canCancel) && <div className="dreaming-actions dreaming-run-actions">
            {detail.state === "paused" && <button className="secondary-button" disabled={busy} onClick={() => void runReview(reviewRun)}><Play size={16} aria-hidden="true" />{pl ? "Wznów" : "Resume"}</button>}
            {detail.canCancel && <button className="secondary-button" disabled={busy} onClick={() => void savedAction("cancel", reviewRun)}>{pl ? "Anuluj przebieg" : "Cancel run"}</button>}
          </div>}
          {detail?.retry && !running && <div className="dreaming-attention"><strong><AlertTriangle size={16} aria-hidden="true" />{pl ? "Niepewny wynik wywołania" : "Uncertain dispatch"}</strong>
            <p>{pl ? "Provider mógł wykonać poprzednie żądanie. Po zatwierdzeniu Wznów może wysłać jedno dodatkowe płatne wywołanie." : "The provider may have processed the previous request. After approval, Resume may make one additional billable call."}</p>
            <label>{pl ? "Powód zatwierdzenia" : "Reason for approval"}<input value={retryReason} maxLength={2048} onChange={event => setRetryReason(event.target.value)} /></label>
            <button className="secondary-button" disabled={busy || !retryReason.trim()} onClick={() => void savedAction("approve", detail.run)}>{pl ? "Zatwierdź jedną dodatkową próbę" : "Approve one additional attempt"}</button>
          </div>}
          {detail?.memory?.conflict && <div className="dreaming-attention"><strong>{pl ? "Pamięć zmieniła się od przygotowania. Ten przebieg nie może zostać wznowiony." : "Memory changed after preparation. This run cannot resume."}</strong>
            <details className="dreaming-disclosure"><summary>{pl ? "Zmiany od przygotowania" : "Changes since preparation"}</summary><ul className="dreaming-evidence-list">{detail.memory.conflict.changes.map(change => <li key={change.field}>{{ guideId: "Field Guide", notesId: "Viewer Notes", guideCapacity: pl ? "Pojemność Field Guide" : "Field Guide capacity", notesCapacity: pl ? "Pojemność Viewer Notes" : "Viewer Notes capacity" }[change.field]} · {change.expected ?? "—"} → {change.observed ?? "—"}</li>)}</ul></details>
          </div>}
          {review && <section className="dreaming-review-section" aria-label={pl ? "Postęp przeglądu" : "Review progress"}>
            <div className="dreaming-subheading"><strong>{pl ? "Przegląd doświadczeń" : "Experience review"}</strong><span>{pl ? "Tura" : "Turn"} {Math.min(review.turn + (review.state === "done" ? 0 : 1), 4)}/4</span></div>
            <p role="status" className="dreaming-stage-message">{review.state === "done" ? (pl ? "Gotowy" : "Complete") : review.state === "failed" ? (pl ? "Brak poprawnego wyniku" : "No valid result") : review.state === "uncertain" ? (pl ? "Niepewny wynik wywołania" : "Uncertain dispatch") : running ? (pl ? "W toku" : "Running") : (pl ? "Wstrzymany" : "Paused")}{review.failureReason && ` · ${failureLabel(review.failureReason)}`} · {review.state === "failed" ? (pl ? "Wykorzystane próby" : "Attempts used") : (pl ? "Próba" : "Attempt")} {review.slot + 1}/2</p>
            {review.failureReason && <details className="dreaming-disclosure"><summary>{pl ? "Kod błędu" : "Error code"}</summary><code>{review.failureReason} · {review.state === "failed" ? (pl ? "Wykorzystane próby" : "Attempts used") : (pl ? "Próba" : "Attempt")} {review.slot + 1}/2</code></details>}
            {review.reads.length > 0 && <details className="dreaming-disclosure"><summary>{pl ? "Odczyty słownika" : "Lexicon reads"} ({review.reads.flatMap(read => read.results).length})</summary><ul className="dreaming-evidence-list">{review.reads.flatMap(read => read.results.map(item => <li key={`${read.turn}:${item.id}`}>{read.turn} · {item.id} · {{ read: pl ? "odczytano" : "read", already_read: pl ? "wcześniej odczytano" : "already read", unknown_id: pl ? "nieznane ID" : "unknown ID", too_large: pl ? "przekroczony limit odczytu" : "read limit exceeded" }[item.status]}</li>))}</ul></details>}
            {review.result && <><div className="dreaming-review-summary"><SafeMarkdown content={review.result.summary} /></div><details className="dreaming-disclosure"><summary>{pl ? "Sesje uwzględnione w przeglądzie" : "Reviewed sessions"} ({review.result.sourceIds.length})</summary><ul className="dreaming-evidence-list">{review.result.sourceIds.map(id => <li key={id}><code>{id}</code></li>)}</ul></details></>}
          </section>}
          {memory && <section aria-label={pl ? "Rozliczenie pamięci" : "Memory settlement"}>
            <div className="dreaming-subheading"><strong>{pl ? "Pamięć Viewera" : "Viewer memory"}</strong></div>
            <p role="status" className="dreaming-stage-message">{{ pending: running ? (pl ? "Aktualizacja pamięci…" : "Updating memory…") : (pl ? "Aktualizacja wstrzymana" : "Memory update paused"), uncertain: pl ? "Niepewny wynik wywołania" : "Uncertain dispatch", conflict: pl ? "Konflikt wersji lub pojemności" : "Version or capacity conflict", complete: pl ? "Pamięć rozliczona" : "Memory settled", partial: pl ? "Zakończono częściowo" : "Partially complete", failed: pl ? "Zachowano oba dokumenty po nieudanych próbach" : "Both documents preserved after failed attempts" }[memory.state]}{memory.stage && ` · ${operationLabel(memory.stage)}`}</p>
            <div className="dreaming-memory-cards">{(["field_guide", "viewer_notes"] as const).map(stage => {
              const result = memory.results[stage];
              const rationale = settledRationale(stage);
              return <div key={stage} className={`dreaming-document is-${phaseState(stage)}`}>
                {stage === "field_guide" ? <BookOpen size={20} aria-hidden="true" /> : <NotebookPen size={20} aria-hidden="true" />}<div><strong>{operationLabel(stage)}</strong><small>{result ? resultLabels[result.status] : memory.conflict?.stage === stage ? resultLabels.conflict : memory.stage === stage && running ? (pl ? "W toku" : "In progress") : (pl ? "Oczekuje" : "Pending")}</small>{rationale && <p className="dreaming-rationale"><small>{pl ? "Uzasadnienie Viewera" : "Viewer rationale"}</small>{rationale}</p>}</div>
              </div>;
            })}</div>
          </section>}
          {detail && !running && <details className="dreaming-disclosure"><summary>{pl ? "Zapisane próby i zużycie" : "Recorded attempts and usage"} ({detail.run.attempts.length})</summary>
            <dl className="dreaming-technical"><div><dt>{pl ? "ID przebiegu" : "Run ID"}</dt><dd>{detail.run.id}</dd></div><div><dt>{pl ? "Rewizja" : "Revision"}</dt><dd>{detail.run.revision}</dd></div>{(["field_guide", "viewer_notes"] as const).map(stage => memory?.results[stage]?.versionId && <div key={stage}><dt>{operationLabel(stage)} ID</dt><dd>{memory?.results[stage]?.versionId}</dd></div>)}</dl>
            <ul className="dreaming-evidence-list">{detail.run.attempts.map(attempt => {
              const outcome = attempt.outcome;
              const receipt = outcome?.kind === "response_received" ? outcome.receipt : undefined;
              const evidence = outcome?.kind === "failed" ? outcome.evidence : receipt?.evidence;
              const decision = outcome?.kind === "resolved_unknown" ? outcome.decision : undefined;
              const rejection = outcome?.kind === "response_received" && outcome.validation?.kind === "rejected" ? outcome.validation.reason : outcome?.kind === "failed" ? outcome.reason : undefined;
              return <li key={`${attempt.operation}:${attempt.turn}:${attempt.slot}`}><strong>{operationLabel(attempt.operation)} · {attempt.turn + 1}/{attempt.slot + 1}</strong> · {rejection ? `${failureLabel(rejection)} (${rejection})` : outcome ? attemptLabels[outcome.kind] : (pl ? "Zarezerwowana" : "Reserved")}
                {attempt.operation !== "review" && outcome?.kind === "response_received" && outcome.validation?.kind === "rejected" && review?.result && <p className="dreaming-diagnostic-text"><small>{pl ? "Weryfikacja obecnym walidatorem: " : "Current validator diagnostic: "}{dreamingMemoryRejectionDetail(detail.run, attempt.operation, outcome.receipt.text, review.result.sourceIds)}</small></p>}
                <br />{pl ? "Wejście / wyjście" : "Input / output"} {evidence?.usage?.inputTokens ?? receipt?.inputTokens ?? "—"} / {evidence?.usage?.outputTokens ?? receipt?.outputTokens ?? "—"}{decision && <small> · {decision.reason}</small>}</li>;
            })}</ul>
          </details>}
        </section>}
        {saved && <details className="dreaming-card dreaming-disclosure"><summary>{pl ? "Zapisano przygotowany przebieg" : "Prepared run saved"}</summary><code>{saved}</code></details>}
      {repository.dreamingV2 && selectedViewerId && selectedModelRoute && !v2Error && hypotheses && <DreamingHypotheses repository={repository} scope={{ profileId: profile.id, viewerId: selectedViewerId, modelRoute: selectedModelRoute, language }}
        key={JSON.stringify([profile.id, selectedViewerId, selectedModelRoute, language])}
        pl={pl} catalogue={hypotheses.catalog} rows={hypotheses.rows} detail={v2Detail} variant={showingV2 ? 2 : 1} />}
      </div>

      <aside className="dreaming-card dreaming-history" aria-label={pl ? "Historia Dreaming" : "Dreaming history"}>
        <div className="dreaming-card-heading"><History size={19} aria-hidden="true" /><div><h3>{pl ? "Historia Dreaming" : "Dreaming history"}</h3><p>{pl ? "Zapisane przebiegi Viewera" : "Saved runs for this Viewer"}</p></div><span className="dreaming-history-count">{visibleHistory.length}</span></div>
        {v2Error && <p role="alert">{pl ? "Historia V2 jest niedostępna lub niespójna. Start V2 został zablokowany." : "V2 history is unavailable or inconsistent. V2 Start is blocked."}</p>}
        {historyError && <p role="alert">{pl ? "Nie udało się odczytać historii." : "Could not load Dreaming history."}</p>}
        {!visibleHistory.length && !historyError && <div className="dreaming-empty"><History size={26} aria-hidden="true" /><p>{pl ? "Brak zapisanych przebiegów." : "No saved runs."}</p><small>{pl ? "Historia pojawi się po rozpoczęciu Dreaming." : "History appears after starting Dreaming."}</small></div>}
        {visibleHistory.length > 0 && <ul className="dreaming-history-list">{visibleHistory.map(row => <li key={`${row.variant}:${row.run.id}`} className={openedRunId === row.run.id ? "is-selected" : undefined}>
          <div className="dreaming-history-top"><strong>{new Date(row.run.createdAt).toLocaleString(interfaceLanguage)}</strong><span className={`dreaming-status is-${row.state === "complete" ? "success" : row.state === "failed" ? "error" : row.state === "running" ? "active" : row.state === "cancelled" || row.state === "legacy" ? "idle" : "warning"}`}>{statusLabels[row.state]}</span></div>
          <small>V{row.variant} · {row.run.snapshot.language.toUpperCase()} · {new Set(row.run.snapshot.sources.map(source => source.sessionId)).size} {pl ? "sesji" : "sessions"} · {row.run.snapshot.preparation?.lexicon.mode === "full" ? (pl ? "Pełny słownik" : "Full lexicon") : row.run.snapshot.preparation?.lexicon.mode === "concepts" ? (pl ? "Pojęcia" : "Concepts") : (pl ? "Starszy format" : "Legacy format")}</small>
          <div className="dreaming-history-actions"><button className="secondary-button" disabled={busy || running} onClick={() => void runAction("open", row)}>{pl ? "Otwórz" : "Open"}</button><button className="secondary-button" disabled={busy || running} onClick={() => void runAction("export", row)}><Download size={15} aria-hidden="true" />{pl ? "Eksportuj" : "Export"}</button></div>
        </li>)}</ul>}
      </aside>

    </div>
  </section>;
}
