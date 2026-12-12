import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AiIdentity } from "../../aiCenter/types";
import type { AppRepository } from "../../storage/repository";
import { createId } from "../../storage/repository";
import type { Profile } from "../../types";
import type { SingleDreamingRecord, SingleDreamingLegacySummary } from "../../storage/repository";
import { saveLegacyDreamingExport } from "../../exports/dreaming";
import type { DreamingSourceCount } from "../../dreaming/sources";
import { prepareSingleDreaming053, type SingleDreaming053Preview } from "../../dreaming/prepareSingleDreaming053";
import { startSingleDreaming053 } from "../../dreaming/startSingleDreaming053";
import { executeSingleDreaming053, type SingleDreaming053ExecutionResult } from "../../dreaming/executeSingleDreaming053";

/** FG-4 final contract-2 workspace. Legacy runs are always read-only. New V1/V2
 * runs use one canonical Field Guide, durable 053 attempts and the mature
 * protocol engines through the fixed-operation compatibility bridge. */
export function SingleDreaming053Panel({ repository, profile, viewers, initialViewerId, sessionLanguage, interfaceLanguage, timeoutMs }: {
  repository: AppRepository; profile: Profile; viewers: AiIdentity[];
  initialViewerId?: string; sessionLanguage: "pl" | "en"; interfaceLanguage: "pl" | "en"; timeoutMs: number;
}) {
  const pl = interfaceLanguage === "pl";
  const [viewerId, setViewerId] = useState(initialViewerId ?? viewers[0]?.id ?? "");
  const [language, setLanguage] = useState<"pl"|"en">(sessionLanguage);
  const [version, setVersion] = useState<1|2>(1);
  const [count, setCount] = useState<DreamingSourceCount>(10);
  const [lexiconMode, setLexiconMode] = useState<"full"|"concepts">("concepts");
  const [rows, setRows] = useState<SingleDreamingRecord[]>([]);
  const [legacyRows, setLegacyRows] = useState<SingleDreamingLegacySummary[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [preview, setPreview] = useState<SingleDreaming053Preview>();
  const [result, setResult] = useState<SingleDreaming053ExecutionResult>();
  const [error, setError] = useState("");
  const [historyRevision, setHistoryRevision] = useState(0);
  const [historyError, setHistoryError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const stop = useRef<AbortController | undefined>(undefined);
  const selected = rows.find(row => row.id === selectedId);
  const viewer = viewers.find(item => item.id === viewerId);

  const readHistory = useCallback(async (): Promise<[SingleDreamingRecord[], SingleDreamingLegacySummary[]]> => {
    if (!viewerId) return [[], []];
    if (!repository.listSingleDreaming053 || !repository.listLegacyDreaming053) {
      throw new Error("Native 053 Dreaming history is unavailable.");
    }
    const scope = { profileId: profile.id, viewerId };
    return Promise.all([
      repository.listSingleDreaming053(scope),
      repository.listLegacyDreaming053(scope),
    ]);
  }, [repository, profile.id, viewerId]);

  useLayoutEffect(() => {
    setRows([]);
    setLegacyRows([]);
    setSelectedId(undefined);
    setPreview(undefined);
    setResult(undefined);
    setError("");
    setHistoryError("");
    setLoading(true);
  }, [readHistory]);

  useEffect(() => {
    if (busy) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const [current, historical] = await readHistory();
        if (!active) return;
        setRows(current);
        setLegacyRows(historical);
        setHistoryError("");
      } catch (cause) {
        if (active) setHistoryError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (active) {
          setLoading(false);
          timer = setTimeout(() => { void load(); }, 5000);
        }
      }
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [readHistory, busy, historyRevision]);

  const preparation = useCallback(async () => {
    if (!viewer) throw Error(pl?"Wybierz dostępnego Viewera.":"Select an available Viewer.");
    if (viewer.profileId!==profile.id || viewer.role!=="viewer" || viewer.routeStatus!=="available")
      throw Error(pl?"Trasa wybranego Viewera jest niedostępna.":"The selected Viewer route is unavailable.");
    return prepareSingleDreaming053({repository,profile,identity:viewer,language,version,requestedSessions:count,lexiconMode,timeoutMs});
  },[viewer,pl,profile,repository,language,version,count,lexiconMode,timeoutMs]);

  async function dryRun() {
    if (busy) return; setBusy(true);setError("");setResult(undefined);
    try { setPreview(await preparation()); }
    catch(cause){setPreview(undefined);setError(cause instanceof Error?cause.message:String(cause));}
    finally{setBusy(false);}
  }

  async function execute(runId:string, legacy?: SingleDreamingLegacySummary) {
    if (busy || (legacy && (legacy.scope.profileId !== profile.id || legacy.scope.viewerId !== viewerId))) return;
    const controller=new AbortController(); stop.current=controller; setBusy(true);setError("");setResult(undefined);
    try {
      const value=await executeSingleDreaming053({repository,scope:{profileId:profile.id,viewerId},runId,signal:controller.signal,...(legacy ? { legacy } : {})});
      setResult(value); setSelectedId(runId);
    } catch(cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error?cause.message:String(cause));
    } finally {
      stop.current=undefined; setBusy(false);
      setHistoryRevision(current => current + 1);
    }
  }

  async function start() {
    if (busy || !viewer) return; setBusy(true);setError("");setResult(undefined);
    try {
      // Never Start from a stale preview. Repeat source selection, capacities,
      // route and canonical-memory proof immediately before immutable insert.
      const fresh=await preparation(); setPreview(fresh);
      if (fresh.blockers.length) throw Error(`${pl?"Dreaming zablokowany":"Dreaming blocked"}: ${fresh.blockers.join(", ")}`);
      const runId=createId("dreaming");
      const run=await startSingleDreaming053({repository,profile,identity:viewer,language,runId,candidate:fresh.snapshot});
      await execute(run.id);
    } catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
    finally{setBusy(false);}
  }

  const reclaimable = (run:SingleDreamingRecord) => run.progress.phase==="paused"
    || run.progress.phase==="running" && run.progress.expiresAt<=Date.now();
  const canResume = (run:SingleDreamingRecord) => reclaimable(run)
    && !run.progress.memoryConflict && !run.progress.preflightRefusal;
  const canCancel = (run:SingleDreamingRecord) => reclaimable(run);

  async function resume(run:SingleDreamingRecord) {
    if (busy || !canResume(run)) return;
    await execute(run.id);
  }

  async function cancel(run:SingleDreamingRecord) {
    if (busy || !canCancel(run)) return;
    setBusy(true);setError("");
    try {
      await repository.withWorkflowOwnership({profileId:profile.id,entity:{kind:"profile",id:profile.id,profileId:profile.id}},async owned=>{
        const writer=owned.singleDreaming053;
        if (!writer) throw Error("Native 053 Dreaming writer unavailable.");
        const current=await writer.read({profileId:profile.id,viewerId},run.id);
        if (!current || !canCancel(current)) throw Error("Dreaming run is no longer recoverable.");
        await writer.cancel(current.scope,current.id,current.revision);
      });
    } catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
    finally {
      setBusy(false);
      setHistoryRevision(current => current + 1);
    }
  }

  async function exportLegacy(run: SingleDreamingLegacySummary) {
    if (busy || run.scope.profileId !== profile.id || run.scope.viewerId !== viewerId) return;
    setBusy(true);
    setError("");
    try {
      await saveLegacyDreamingExport(repository, run,
        pl ? "Wybierz folder eksportu Dreaming" : "Choose Dreaming export folder");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  const resetPreview=()=>{setPreview(undefined);setResult(undefined);setError("");};
  const resultText = result?.version===1
    ? `${result.review.state}${result.memory?` · memory ${result.memory.state}`:""}`
    : result?.version===2 ? String(result.result.state) : "";

  return <section className="dreaming-workspace" aria-label="Dreaming 053">
    <div className="dreaming-card">
      <h2>Dreaming V1 / V2 · Field Guide 053</h2>
      <p>{pl?"Nowe przebiegi korzystają z jednej kanonicznej pamięci Viewera. Przebiegi 052 można wznowić, gdy ich zapisana pamięć jest zgodna.":"New runs use one canonical Viewer memory. Historical 052 runs can resume when their frozen memory still matches."}</p>
      <div className="dreaming-config-grid">
        <label>Viewer<select value={viewerId} disabled={busy} onChange={event=>{setViewerId(event.target.value);resetPreview();}}>{viewers.map(item=><option key={item.id} value={item.id}>{item.id}</option>)}</select></label>
        <label>{pl?"Wersja":"Version"}<select value={version} disabled={busy} onChange={event=>{setVersion(Number(event.target.value) as 1|2);resetPreview();}}><option value={1}>V1</option><option value={2}>V2</option></select></label>
        <label>{pl?"Język sesji":"Session language"}<select value={language} disabled={busy} onChange={event=>{setLanguage(event.target.value as "pl"|"en");resetPreview();}}><option value="pl">PL</option><option value="en">EN</option></select></label>
        <label>{pl?"Liczba sesji":"Sessions"}<select value={count} disabled={busy} onChange={event=>{setCount(Number(event.target.value) as DreamingSourceCount);resetPreview();}}>{[10,20,30].map(value=><option key={value}>{value}</option>)}</select></label>
        <label>{pl?"Słownik":"Lexicon"}<select value={lexiconMode} disabled={busy} onChange={event=>{setLexiconMode(event.target.value as "full"|"concepts");resetPreview();}}><option value="concepts">{pl?"Pojęcia":"Concepts"}</option><option value="full">{pl?"Pełny":"Full"}</option></select></label>
      </div>
      <div className="dreaming-actions">
        <button className="secondary-button" type="button" disabled={busy||!viewer} onClick={()=>void dryRun()}>{pl?"Dry Run":"Dry Run"}</button>
        <button className="primary-button" type="button" disabled={busy||!viewer} onClick={()=>void start()}>{pl?"Start":"Start"}</button>
        <button className="secondary-button" type="button" disabled={!busy||!stop.current} onClick={()=>stop.current?.abort(Error("Dreaming stopped by user."))}>{pl?"STOP":"STOP"}</button>
      </div>
      {preview&&<section aria-label="Dreaming preflight"><h3>{pl?"Preflight":"Preflight"}</h3>
        <p>{pl?"Wybrane sesje":"Selected sessions"}: {preview.selection.selected.length} · {pl?"blokady":"blockers"}: {preview.blockers.length?preview.blockers.join(", "):(pl?"brak":"none")}</p>
        <p><code>{preview.diagnostics.route}</code> · {preview.diagnostics.budgets.length} {pl?"budżetów":"budgets"}{preview.diagnostics.hypothesisContextTokens!==undefined&&` · V2 context ${preview.diagnostics.hypothesisContextTokens}`}</p>
      </section>}
      {resultText&&<p role="status">{pl?"Wynik":"Result"}: {resultText}</p>}
      {loading&&<p role="status">{pl?"Odczyt historii…":"Loading history…"}</p>}
      {error&&<p role="alert">{error}</p>}
    </div>

    <aside className="dreaming-card dreaming-history" aria-label={pl?"Historia Dreaming":"Dreaming history"}>
      <h3>{pl?"Historia 053":"053 history"} <span className="dreaming-history-count">{rows.length}</span></h3>
      {historyError&&<p role="alert">{historyError}</p>}
      {!loading&&!historyError&&!rows.length&&<p>{pl?"Brak nowych przebiegów.":"No contract-2 runs yet."}</p>}
      <ul className="dreaming-history-list">{rows.map(run=><li key={run.id} className={selectedId===run.id?"is-selected":undefined}>
        <button className="secondary-button" type="button" onClick={()=>setSelectedId(run.id)}>V{String(run.snapshot.version)} · {run.snapshot.language as string} · {run.progress.phase} · {run.createdAt}</button>
        {canResume(run)&&<button className="primary-button" disabled={busy} onClick={()=>void resume(run)}>{pl?"Resume":"Resume"}</button>}
        {canCancel(run)&&<button className="secondary-button" disabled={busy} onClick={()=>void cancel(run)}>{pl?"Anuluj":"Cancel"}</button>}
      </li>)}</ul>
      {legacyRows.length>0&&<section aria-label={pl?"Historyczne przebiegi":"Historical runs"}><h3>{pl?"Historyczne V1/V2":"Historical V1/V2"}</h3>
        <p>{pl ? "Jeśli zapisanej pamięci nie można zweryfikować, rozpocznij nowy Dry Run." : "Start a new Dry Run if the saved memory cannot be verified."}</p>
        <ul className="dreaming-evidence-list">{legacyRows.map(row=><li key={row.id}>V{row.version} · {row.language} · {row.phase} · {row.createdAt} · <code>{row.id}</code>
          {row.resumeCandidate && <button type="button" className="primary-button" disabled={busy}
            onClick={() => { if (!busy) void execute(row.id, row); }}>
            {pl ? "Sprawdź i wznów" : "Check and resume"}
          </button>}
          <button type="button" className="secondary-button" disabled={busy} onClick={() => void exportLegacy(row)}>
            {pl ? "Eksportuj" : "Export"}
          </button>
        </li>)}</ul></section>}
      {selected&&<section aria-label={pl?"Szczegóły przebiegu":"Run details"}><h3>{pl?"Zapisany przebieg":"Recorded run"}</h3><dl className="dreaming-technical">
        <div><dt>ID</dt><dd>{selected.id}</dd></div><div><dt>{pl?"Rewizja":"Revision"}</dt><dd>{selected.revision}</dd></div>
        <div><dt>{pl?"Epoka właściciela":"Owner epoch"}</dt><dd>{selected.progress.ownerEpoch}</dd></div><div><dt>{pl?"Próby":"Attempts"}</dt><dd>{selected.progress.attempts.length}</dd></div>
        <div><dt>Snapshot SHA-256</dt><dd><code>{selected.snapshotSha256}</code></dd></div></dl>
        {Boolean(selected.progress.memoryConflict)&&<p role="alert">{pl?"Konflikt pamięci. Resume jest zablokowany.":"Memory conflict. Resume is blocked."}</p>}
        {Boolean(selected.progress.preflightRefusal)&&<p role="alert">{pl?"Preflight został trwale odrzucony dla tego snapshotu.":"Preflight was durably refused for this snapshot."}</p>}
      </section>}
    </aside>
  </section>;
}
