import { useLayoutEffect, useRef } from "react";
import { BlindTranscriptRecord } from "../../components/BlindTranscriptRecord";
import { SafeMarkdown } from "../../components/SafeMarkdown";
import type { SessionEventRecord } from "../../sessions/types";
import type { PublishedMonitorInstruction, SessionStreamPreview } from "../../sessions/streamingPreview";
import type { InterfaceLanguage } from "../../types";

/** A stable scroll viewport for both accepted blind evidence and live deltas. */
export function LiveBlindTranscript({ sessionId, events, transcript, preview, publishedStreamInvocationId, pendingMonitorInstruction, running, interfaceLanguage, sessionLanguage, waitLabel }: {
  sessionId: string;
  events: SessionEventRecord[];
  transcript: string;
  preview: SessionStreamPreview | null;
  publishedStreamInvocationId?: string;
  pendingMonitorInstruction?: PublishedMonitorInstruction;
  running: boolean;
  interfaceLanguage: InterfaceLanguage;
  sessionLanguage: InterfaceLanguage;
  waitLabel: string;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const followTail = useRef(true);
  const currentSession = useRef(sessionId);
  const currentMonitorInstruction = pendingMonitorInstruction?.sessionId === sessionId ? pendingMonitorInstruction : undefined;
  const currentPreview = preview && (!preview.sessionId || preview.sessionId === sessionId) ? preview : null;
  const exactPublication = Boolean(currentPreview?.publicationRequired && currentPreview.invocationId && currentPreview.invocationId === publishedStreamInvocationId);
  // An asynchronous event read may already include the accepted event, while
  // the controller has not published that transcript revision. Do not display
  // both the pending stream and its own event. Never filter by response text.
  const currentEvents = events.filter((event) => event.sessionId === sessionId && !(
    currentMonitorInstruction && event.metadata?.streamInvocationId === currentMonitorInstruction.invocationId
  ) && !(
    currentPreview?.publicationRequired && currentPreview.invocationId && !exactPublication &&
    event.metadata?.streamInvocationId === currentPreview.invocationId
  ));
  const invocation = useRef<{ key: string; transcriptBefore: string } | null>(null);
  if (!currentPreview?.content.trim()) {
    invocation.current = null;
  } else {
    const key = `${sessionId}:${currentPreview.invocationId ?? `${currentPreview.role}:${currentPreview.phase ?? ""}:${currentPreview.exchangeNumber ?? ""}:${currentPreview.source ?? ""}`}`;
    if (invocation.current?.key !== key) invocation.current = { key, transcriptBefore: transcript };
  }
  // Only an accepted addition AFTER this invocation began can commit its preview.
  // Identical words in a previous phase are not evidence of this call's completion.
  const before = invocation.current?.transcriptBefore ?? transcript;
  const acceptedDelta = transcript.startsWith(before) ? transcript.slice(before.length) : "";
  const previewCommitted = currentPreview?.publicationRequired ? exactPublication : Boolean(currentPreview?.content.trim() && acceptedDelta.trim()
    && acceptedDelta.trimEnd().endsWith(currentPreview.content.trimEnd()));
  const visiblePreview = currentPreview?.content && !previewCommitted ? currentPreview : null;
  const hasEvidence = Boolean(transcript || currentEvents.length);

  // React may replace the *inner* legacy PRE with event blocks, but never
  // replaces this viewport. The user's reading position remains owned here.
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node) return;
    if (currentSession.current !== sessionId) {
      currentSession.current = sessionId;
      followTail.current = true;
      node.scrollTop = 0;
    }
    if (followTail.current) node.scrollTop = node.scrollHeight;
  }, [sessionId, transcript, events, preview?.content, visiblePreview, currentMonitorInstruction]);

  return <div
    ref={viewport}
    className="live-transcript"
    data-session-id={sessionId}
    onScroll={(event) => {
      const target = event.currentTarget;
      followTail.current = target.scrollHeight - target.clientHeight - target.scrollTop < 36;
    }}
  >
    {hasEvidence && <BlindTranscriptRecord events={currentEvents} fallbackTranscript={transcript} interfaceLanguage={interfaceLanguage} sessionLanguage={sessionLanguage} liveSnapshot={running} />}
    {currentMonitorInstruction && <section className="blind-transcript-block monitor" key={currentMonitorInstruction.invocationId}>
      <small>{interfaceLanguage === "pl" ? "Interwencja Monitora" : "Monitor intervention"}</small>
      <SafeMarkdown content={currentMonitorInstruction.content} />
    </section>}
    {visiblePreview && <section className={`session-stream-preview ${visiblePreview.role}`} aria-live="polite">
      <small>{visiblePreview.role === "monitor"
        ? (interfaceLanguage === "pl" ? "AI Monitor · odpowiedź w toku" : "AI Monitor · streaming")
        : (interfaceLanguage === "pl" ? "AI Viewer · odpowiedź w toku" : "AI Viewer · streaming")}</small>
      <SafeMarkdown content={visiblePreview.content} />
    </section>}
    {!hasEvidence && !visiblePreview && !currentMonitorInstruction && <div className="session-wait"><span className="loader-orb" /><p>{waitLabel}</p></div>}
  </div>;
}
