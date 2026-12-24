import { useState, type ReactNode } from "react";
import { ArrowRight, BookOpen, Database, ExternalLink, FolderOpen, LockKeyhole, Server } from "lucide-react";
import { openProjectUrl } from "../storage/native";
import { APP_VERSION } from "../version";
import "./ReleaseWelcome.css";

const seenKey = "rvh.welcome.coordinator.0.7.15";
export function needsReleaseWelcome() {
  if (APP_VERSION !== "0.7.15") return false;
  try { return localStorage.getItem(seenKey) !== "seen"; }
  catch { return true; }
}

const urls = {
  it: "https://huggingface.co/Presence-Beyond-Form/gemma-4-31B-rv-core40-itHead-BNB-NF4",
  head: "https://huggingface.co/Presence-Beyond-Form/gemma-4-31B-rv-core40-head10-BNB-NF4",
  memory: "https://presence-beyond-form.blogspot.com/2026/12/teaching-gemma-4-31b-to-remember.html",
};

function WindowFrame({ title, children, footer }: { title: string; children: ReactNode; footer: ReactNode }) {
  return <main className="rv-intro" lang="en">
    <section aria-labelledby="welcome-title">
      <header>
        <svg aria-hidden="true" viewBox="0 0 230 115" fill="none" stroke="currentColor">
          {[14,29,44,59,74,89].map(r => <circle key={r} cx="156" cy="50" r={r}/>)}
          <path d="M56 50H216M156 0V115M0 94L52 79L80 89L116 66L163 90L203 67L240 79" />
          <circle cx="156" cy="50" r="5" fill="currentColor"/>
        </svg>
        <strong>AI RV HARNESS <span>v{APP_VERSION}</span></strong>
        <h1 id="welcome-title">{title}</h1>
      </header>
      <div className="rv-intro-body" tabIndex={0}>{children}</div>
      <footer>{footer}</footer>
    </section>
  </main>;
}

export function PreviousDatabaseWelcome(props: {
  busy: boolean; error: string | null; close: () => void; fresh: () => void; folder: () => void;
}) {
  return <WindowFrame title="We found your 0.7.14 database" footer={<>
    <button disabled={props.busy} onClick={props.close}>Close AI RV Harness</button>
    <button className="intro-primary" disabled={props.busy} onClick={props.fresh}>
      {props.busy ? "Please wait…" : "Back up and start fresh"}<ArrowRight size={17}/>
    </button>
  </>}>
    <p>Thank you for installing AI RV Harness {APP_VERSION}. The way Field Guides are stored has changed. This version cannot open your existing database.</p>
    <article><LockKeyhole/><div><b>Keep working in 0.7.14</b>
      <p>Close this app to leave your database in place. Open or reinstall version 0.7.14 to continue where you left off.</p></div></article>
    <article><Database/><div><b>Start fresh in {APP_VERSION}</b>
      <p>After you confirm, we’ll keep your old database under a separate name in the same folder and create an empty one. Your conversations, sessions and AI memories will stay in the backup.</p>
      <p>You’ll need to recreate your profiles, set up providers and enter your API keys again.</p></div></article>
    <button className="intro-folder" onClick={props.folder} disabled={props.busy}><FolderOpen size={17}/> Open database folder</button>
    {props.error && <p role="alert">{props.error}</p>}
  </WindowFrame>;
}

export function CoordinatorWelcome({ done }: { done: () => void }) {
  const [failed, setFailed] = useState("");
  async function visit(url: string) {
    setFailed("");
    try { await openProjectUrl(url); } catch { setFailed(url); }
  }
  function finish() {
    try { localStorage.setItem(seenKey, "seen"); } catch { /* Let the user continue even if WebView storage is unavailable. */ }
    done();
  }
  return <WindowFrame title="A note from the project coordinator" footer={<>
    <span>Presence Beyond Form</span>
    <button className="intro-primary" onClick={finish}>Continue to AI RV Harness <ArrowRight size={17}/></button>
  </>}>
    <p>Welcome to AI RV Harness {APP_VERSION}. Thank you for exploring Remote Viewing with AI.</p>
    <h2>Run a model on your own terms</h2>
    <p>If you’d like to explore what improves your RV sessions, I recommend trying a model on your own computer or a rented GPU server. You can keep the model and settings consistent while you experiment with memory.</p>
    <p>Our project offers two experimental Gemma 4 31B models on Hugging Face.</p>
    <div className="intro-models">{(["it", "head"] as const).map(key =>
      <button key={key} onClick={() => void visit(urls[key])}><Server size={19}/><span>Gemma 4 31B<b>RV Core40 · {key === "it" ? "IT Head" : "Head10"}</b></span><ExternalLink size={16}/></button>)}</div>
    <h2>Give your AI a memory</h2>
    <p>I also encourage you to try LoRA-based memory. The article below shows how we used a single GPU to help a model carry selected experiences into later sessions.</p>
    <button className="intro-article" onClick={() => void visit(urls.memory)}><BookOpen size={21}/><span>Teaching Gemma 4 31B to Remember<b>Building Autonomous Parametric Memory on a Single GPU</b></span><ExternalLink size={16}/></button>
    {failed && <p role="alert">Couldn’t open your browser. Copy this address to continue — {failed}</p>}
    <p>These experiments are optional. You can keep using your preferred AI provider. I hope your sessions bring you a few surprises along the way.</p>
  </WindowFrame>;
}
