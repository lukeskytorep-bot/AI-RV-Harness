import { sketches } from "../sessions/svgSketch";
import { PhaseSketch } from "./PhaseSketch";
import { ThinkingBlock } from "./ThinkingBlock";
import { buildBlindTranscriptBlocks } from "../sessions/blindDisplay";
import { hasCompleteEventCoverage } from "../sessions/blindTranscriptEvidence";
export { reconstructAcceptedBlindTranscript } from "../sessions/blindTranscriptEvidence";

import type { InterfaceLanguage } from "../types";
import type { SessionEventRecord } from "../sessions/types";
import { SafeMarkdown } from "./SafeMarkdown";

export { buildBlindTranscriptBlocks } from "../sessions/blindDisplay";
export function BlindTranscriptRecord({ events, fallbackTranscript, interfaceLanguage, sessionLanguage, className = "", liveSnapshot = false }: {
  events: SessionEventRecord[];
  fallbackTranscript: string;
  interfaceLanguage: InterfaceLanguage;
  sessionLanguage?: InterfaceLanguage;
  className?: string;
  liveSnapshot?: boolean;
}) {
  const blocks = buildBlindTranscriptBlocks(events, interfaceLanguage);
  const byKey=new Map(blocks.map(b=>[b.key,[] as ReturnType<typeof sketches>]));
  let last="";
  for(const event of events){
    if(byKey.has(event.id)) last=event.id;
    if(event.eventType==="RCP_SVG") byKey.get(last)?.push(...sketches([event]));
  }
  const hasStoredTranscript = Boolean(fallbackTranscript.trim());
  const completeEventCoverage = hasCompleteEventCoverage(events, fallbackTranscript, sessionLanguage);
  const showLegacyFallback = hasStoredTranscript && !completeEventCoverage;

  // During a live run, progress.transcript and the asynchronously reloaded event
  // ledger can briefly describe different revisions of the same session. Mixing
  // those revisions duplicates phase headings/instructions. Prefer the newer
  // accepted transcript until the event ledger catches up. History/inspection
  // keeps the legacy mixed view so incomplete historical evidence is never lost.
  if (liveSnapshot && showLegacyFallback) {
    // Keep the same root element as event-backed rendering. The SQLite ledger
    // is still behind, so show only the newer accepted transcript, not a mix.
    return <div className={`blind-transcript-record blind-transcript-live-fallback ${className}`.trim()}><SafeMarkdown content={fallbackTranscript} /></div>;
  }

  if (!blocks.length) {
    return <pre className={`blind-transcript-legacy ${className}`.trim()}>{fallbackTranscript || (interfaceLanguage === "pl" ? "Brak transkryptu." : "No transcript.")}</pre>;
  }

  return <div className={`blind-transcript-record ${className}`.trim()}>
    {showLegacyFallback && <section className="blind-transcript-fallback">
      <small>{interfaceLanguage === "pl" ? "Zapisany transkrypt (zgodność historyczna)" : "Stored transcript (legacy compatibility)"}</small>
      <pre className="blind-transcript-legacy">{fallbackTranscript}</pre>
    </section>}

    {blocks.map((block) => <section className={`blind-transcript-block ${block.kind}`} key={block.key}>
      {block.heading && <h5>{block.heading}</h5>}
      <small>{block.label}</small>
      {block.note && <p className="blind-transcript-instruction-note">{block.note}</p>}
      <ThinkingBlock id={block.thinkingId} />
      <SafeMarkdown content={block.content} />
      {byKey.get(block.key)?.map(item=><PhaseSketch key={item.key} item={item} events={events} pl={interfaceLanguage==="pl"}/>)}
    </section>)}
  </div>;
}
