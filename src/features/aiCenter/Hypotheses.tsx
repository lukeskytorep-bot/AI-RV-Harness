import { useEffect, useState } from "react";
import { Lightbulb } from "lucide-react";
import { estimateViewerNoteTokens as measure } from "../../aiCenter/memoryValidation";
import type { AiIdentity } from "../../aiCenter/types";
import type { Notebook } from "../../dreaming/notebook";
import type { DreamingRun } from "../../dreaming/run";
import type { AppRepository } from "../../storage/repository";

function NoteText({ content, pl }: { content: string; pl: boolean }) {
  return <div className="hypotheses-text">{content === "" ? (pl ? "Brak zapisanych hipotez" : "No hypotheses saved") : content}</div>;
}

export function Hypotheses({ repository, viewer, pl }: { repository: AppRepository; viewer: AiIdentity; pl: boolean }) {
  const { id: viewerId, profileId } = viewer;
  const [book, setBook] = useState<Notebook>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const [refresh, reload] = useState(0);
  useEffect(() => {
    let current = true;
    repository.dreaming.notebook({ profileId, viewerId }).then(value => {
      if (current) setBook(value);
    }).catch(() => { if (current) setError(true); });
    return () => { current = false; };
  }, [repository, profileId, viewerId, refresh]);

  async function resize(capacity: Notebook["capacity"]) {
    if (!book || saving || capacity === book.capacity) return;
    setSaving(true);
    try {
      setBook(await repository.dreaming.resizeNotebook({ profileId, viewerId }, capacity, book.revision));
    } catch {
      setError(true);
    } finally { setSaving(false); }
  }

  const size = book ? measure(book.content) : 0;
  return <section className="panel viewer-notes-current hypotheses-panel">
    <div className="viewer-notes-title"><div>
      <h2>{viewer.modelDisplayName}</h2>
      <p>{pl ? "Osobiste obserwacje, przypuszczenia i pomysły Viewera, do których może powrócić podczas kolejnego Dreaming."
        : "Personal observations, hypotheses and ideas the Viewer can revisit during the next Dreaming run."}</p>
    </div>
    {book && <label>{pl ? "Pojemność" : "Capacity"}
      <select value={book.capacity} disabled={saving || error} onChange={event => void resize(event.target.value === "1024" ? 1024 : 512)}>
        <option value="512">512</option><option value="1024">1024</option>
      </select>
    </label>}</div>
    {error ? <p role="alert">{pl ? "Nie udało się odczytać lub zapisać ustawienia." : "Could not read or save the setting."} <button className="secondary-button" onClick={() => {
      setError(false); setBook(undefined); reload(n => n + 1);
    }}>{pl ? "Odśwież" : "Reload"}</button></p> : book ? <>
      <div className="viewer-notes-metrics">
        <span><small>{pl ? "Szacowane tokeny" : "Estimated tokens"}</small><strong>{size} / {book.capacity}</strong></span>
        <span><small>{pl ? "Ostatnia zmiana treści" : "Last content change"}</small><strong>{book.updatedAt ? new Date(book.updatedAt).toLocaleString(pl ? "pl-PL" : "en") : "—"}</strong></span>
      </div>
      {size > book.capacity && <p role="status">{pl ? "Notes przekracza nową pojemność. Viewer otrzyma prośbę o skrócenie przy kolejnym Dreaming."
        : "The notebook exceeds its new capacity. The Viewer will be asked to shorten it during the next Dreaming run."}</p>}
      <div className="viewer-notes-document"><NoteText content={book.content} pl={pl} /></div>
    </> : <p role="status">{pl ? "Wczytywanie…" : "Loading…"}</p>}
  </section>;
}

export function notebookWarning(run: DreamingRun) {
  return !!run.notebookResult && ["conflict", "invalid", "repair_failed"].includes(run.notebookResult.status);
}

export function HypothesesResult({ run, pl }: { run: DreamingRun; pl: boolean }) {
  const base = run.snapshot.preparation?.notebook;
  const result = run.notebookResult;
  if (!base || !result) return null;
  const { document, status } = result;
  const warning = notebookWarning(run);
  const label = {
    conflict: pl ? "Zachowano nowszy notes lub ustawienie pojemności." : "Kept the newer notebook or capacity setting.",
    invalid: pl ? "Nieprawidłowy format. Zachowano poprzednią wersję." : "Invalid format. Previous version retained.",
    repair_failed: pl ? "Nie udało się skrócić notesu. Zachowano poprzednią wersję." : "Could not shorten the notebook. Previous version retained.",
    unchanged: pl ? "Bez zmian" : "Unchanged",
    omitted: pl ? "Bez zmian" : "Unchanged",
    saved: document.content === "" ? (pl ? "Wyczyszczono hipotezy" : "Hypotheses cleared")
      : (result.proposedTokens ?? 0) > base.capacity ? (pl ? "Skrócono do dostępnej pojemności" : "Shortened to fit")
        : (pl ? "Zapisano nową wersję" : "New version saved"),
  }[status];
  return <div className={warning ? "dreaming-document is-warning" : "dreaming-document is-success"}>
    <Lightbulb size={20} aria-hidden="true" /><div style={{ minWidth: 0 }}>
      <strong>{pl ? "Hipotezy" : "Hypotheses"}</strong><small>{label}</small>
      <small>{measure(base.content)} → {measure(document.content)} / {document.capacity} {pl ? "szac. tokenów" : "estimated tokens"}</small>
      <details className="dreaming-disclosure"><summary>{pl ? "Zapisana treść" : "Saved text"}</summary>
        <NoteText content={document.content} pl={pl} />
      </details>
    </div>
  </div>;
}
