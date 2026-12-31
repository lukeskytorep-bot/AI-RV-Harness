import { Check, LockKeyhole } from "lucide-react";
import type { ReactNode } from "react";
import { SafeMarkdown } from "../../components/SafeMarkdown";
import { TelepathicTranscript, TelepathicTranscriptMessage } from "../../components/TelepathicTranscript";
import type { TelepathicConversationRoundView } from "../../telepathicExchange/conversationView";
import { ThinkingBlock } from "../../components/ThinkingBlock";
import { uniqueTelepathicEvents } from "../../telepathicExchange/displayProjection";
import type { TelepathicCallPresentation } from "../../telepathicExchange/executionPresentation";
import { telepathicStageLabel } from "../../telepathicExchange/stageLabels";
import type { TelepathicParticipant, TelepathicTranscriptEvent } from "../../telepathicExchange/types";

type Participant = Pick<TelepathicParticipant, "id" | "kind" | "displayName">;
type Round = TelepathicConversationRoundView;
type Calls = Readonly<Record<string, TelepathicCallPresentation>>;

const postRevealStage = /^(reveal|receiver_reveal|sender_reveal|reflection|sharing_consent|shared_answers|shared_answers_comment)(:|$)/;

function recordedRoundEvents(seriesId: string, round: Round, events: TelepathicTranscriptEvent[]) {
  const { roundId } = round.assignment;
  const matchesRound = (event: TelepathicTranscriptEvent) => event.seriesId === seriesId && event.roundId === roundId;
  const recorded = uniqueTelepathicEvents(events).filter(matchesRound);
  if (!round.revealedAt) return recorded.filter(event =>
    !["reveal", "reflection", "consent"].includes(event.kind) && !postRevealStage.test(event.stage));

  // Some saved rounds have results but no transcript entry for them.
  // Fill the view from the same authorized round snapshot, without rewriting the transcript.
  let sequence = recorded.at(-1)?.sequence ?? 0;
  const append = (authorId: string, stage: string, text: string | undefined, alternatives: string[] = []) => {
    if (text === undefined || recorded.some(event => event.authorId === authorId &&
      event.kind !== "materials" && [stage, ...alternatives].includes(event.stage))) return;
    recorded.push({ id: JSON.stringify(["snapshot", roundId, authorId, stage]), seriesId, roundId, authorId, stage,
      text, recipientIds: [], sequence: ++sequence, createdAt: round.revealedAt!, kind: "response" });
  };
  for (const [id, blind] of Object.entries(round.blindByParticipant)) {
    append(id, "receiver_first", blind.first);
    append(id, "receiver_second", blind.second);
    for (const { cycle, response } of blind.guidanceResponses ?? []) {
      append(id, `receiver_guidance:cycle:${cycle}:recipient:${id}`, response);
    }
  }
  for (const [id, result] of Object.entries(round.reflectionsByParticipant)) {
    append(id, "reflection", result.reflection, ["receiver_reveal", "sender_reveal"]);
    append(id, "sharing_consent", result.shareOthersConsent);
    append(id, "shared_answers_comment", result.sharedAnswersComment);
  }
  return recorded;
}

export function TelepathicRound({ pl, seriesId, round, rounds, activeRoundIndex, seriesCancelled, participants, events, legacy, locked,
  topic, onRoundChange, callPresentation, humanAction }: {
  pl: boolean;
  seriesId: string;
  round: Round;
  rounds: Round[];
  activeRoundIndex: number;
  seriesCancelled: boolean;
  participants: Participant[];
  events: TelepathicTranscriptEvent[];
  legacy?: boolean;
  locked: boolean;
  topic?: string;
  onRoundChange(id: string): void;
  callPresentation?: Calls;
  humanAction?: ReactNode;
}) {
  const { roundId, roundNumber, senderParticipantId: leadId } = round.assignment;
  const revealed = Boolean(round.revealedAt);
  const targetStatus = round.targetStatus ?? round.target?.status;
  const human = participants.find(participant => participant.kind === "human");
  // Ending a series preserves its last execution cursor for the round picker.
  const activeRound = seriesCancelled ? undefined : rounds[activeRoundIndex];
  const laterActiveRound = activeRound?.assignment.roundId !== roundId ? activeRound : undefined;
  const recordedHistoryView = !activeRound && rounds.some(item => item.assignment.roundId === roundId);
  const ordered = [...participants.filter(p => p.id === leadId), ...participants.filter(p => p.id !== leadId)];
  const publicEvents = recordedRoundEvents(seriesId, round, events);
  const receiverDone = round.assignment.receiverParticipantIds.length > 0 && round.assignment.receiverParticipantIds.every(id =>
    ["sealed", "no_submission"].includes(round.blindByParticipant[id]?.status ?? ""));
  const transmitted = revealed || targetStatus === "transmission_ready";
  const progress = [
    { text: pl ? "Cel zamrożony" : "Target locked", done: transmitted || targetStatus === "locked" },
    { text: pl ? "Przekaz" : "Transmission", done: transmitted },
    { text: pl ? "Odbiór" : "Reception", done: revealed || receiverDone },
    { text: "Reveal", done: revealed },
    { text: pl ? "Refleksja" : "Reflection", done: revealed && round.status === "completed" },
  ];
  const currentStage = round.status === "cancelled" ? -1 : progress.findIndex(stage => !stage.done);
  const name = (id: string) => participants.find(p => p.id === id)?.displayName ?? id;
  const hidden = (event: TelepathicTranscriptEvent) => !revealed
    && (!human || human.id !== leadId)
    && (event.stage === "sender_target" || event.stage === "sender_transmission_confirmation"
      || (!human && (event.kind === "response" || event.kind === "instruction" || (event.kind === "notice" && event.authorId !== "controller"))));
  const privateContent = pl ? "Treść niedostępna przed Reveal" : "Content unavailable before Reveal";

  return <>
    <section className="panel telepathic-exchange-panel">
      <div className="telepathic-round-title">
        <h3>{pl ? "Runda" : "Round"} {roundNumber} / {rounds.length}</h3>
        <span className="telepathic-status-chip">{topic ?? (pl ? "Temat ukryty" : "Topic hidden")}</span>
      </div>
      {laterActiveRound && <small>{pl ? "Oglądasz wcześniejszą rundę. Aktywna runda" : "Viewing an earlier round. Active round"} · {laterActiveRound.assignment.roundNumber}</small>}
      {recordedHistoryView && <small>{pl ? "Przeglądasz zapisane rundy serii." : "Viewing recorded series rounds."}</small>}
      {round.status === "cancelled" && <small>{pl ? "Runda anulowana" : "Round cancelled"}</small>}
      <ol className="telepathic-progress" aria-label={pl ? "Etapy rundy" : "Round stages"}>
        {progress.map(({ text, done }, index) => <li key={text} data-done={done} aria-current={index === currentStage ? "step" : undefined}>
          {done ? <Check size={14} aria-hidden="true" /> : <span aria-hidden="true">{index + 1}</span>}{text}
          {done && <span className="sr-only">{pl ? "ukończono" : "complete"}</span>}
        </li>)}
      </ol>
      <nav className="telepathic-round-picker" aria-label={pl ? "Rundy" : "Rounds"}>
        {rounds.map((item, index) => {
          const selected = item.assignment.roundId === roundId;
          const available = index <= activeRoundIndex || Boolean(item.revealedAt);
          return <button type="button" className="secondary-button" key={item.assignment.roundId} aria-pressed={selected}
            aria-label={`${pl ? "Runda" : "Round"} ${item.assignment.roundNumber}`}
            disabled={locked || !available} onClick={() => onRoundChange(item.assignment.roundId)}>
            {item.status === "completed" && <Check size={13} aria-hidden="true" />}{item.assignment.roundNumber}
          </button>;
        })}
      </nav>
    </section>

    {revealed && round.target && <section className="panel telepathic-reveal">
      <h3>{pl ? "Cel ujawniony" : "Target revealed"} <span className="telepathic-status-chip">Reveal</span></h3>
      {publicEvents.filter(event => event.stage === "sender_target" && event.kind === "response"
        && event.authorId === leadId && event.providerCallId).map(event =>
          <ThinkingBlock key={event.id} id={"tel:"+event.providerCallId} />)}
      <SafeMarkdown content={round.target.content} />
      {round.target.assets.length > 0 && <ul>
        {round.target.assets.map(asset => <li key={asset.artifactId}>{asset.originalFileName}{asset.shortDescription && ` · ${asset.shortDescription}`}</li>)}
      </ul>}
    </section>}

    {!revealed && human && human.id !== leadId && <p className="telepathic-visibility-note">
      <LockKeyhole size={15} aria-hidden="true" />
      {pl ? "Jesteś odbiorcą. Cel i opisy innych odbiorców pozostają ukryte do Reveal." : "You are a receiver. The target and other receivers’ descriptions stay hidden until Reveal."}
    </p>}

    <div className="telepathic-participant-grid" key={JSON.stringify([seriesId, roundId])}>
      {ordered.map(participant => {
        const lead = participant.id === leadId;
        const isHuman = participant.kind === "human";
        const blind = round.blindByParticipant[participant.id];
        const messages = publicEvents.filter(event => event.kind !== "reveal" && event.stage !== "reveal"
          && !(revealed && event.stage === "sender_target" && event.kind === "response")
          && (event.authorId === participant.id || event.recipientIds.includes(participant.id)));
        return <article className="telepathic-participant-card telepathic-participant-section" key={participant.id} data-role={lead ? "lead" : "receiver"}>
          <header>
            <span className="telepathic-participant-avatar" aria-hidden="true">{isHuman ? (pl ? "Ty" : "You") : participant.displayName.slice(0, 1)}</span>
            <div>
              <h3>{participant.displayName}{isHuman && <small> · {pl ? "Ty" : "You"}</small>}</h3>
              <small>{isHuman ? (pl ? "Człowiek" : "Human") : "AI"} · {lead ? (pl ? "Prowadzący / nadawca" : "Lead / sender") : (pl ? "Odbiorca" : "Receiver")}</small>
            </div>
          </header>
          <div className="telepathic-participant-body">
            {revealed && !lead && round.reflectionsByParticipant[participant.id]?.revealImageReadFailed &&
              <p className="telepathic-visibility-note" role="status">{pl
                ? "Nie udało się odczytać wszystkich zdjęć celu. Ten odbiorca otrzymał Reveal bez zdjęć."
                : "Some target images could not be read. This receiver received the Reveal without images."}</p>}
            {!revealed && lead && targetStatus && <p className="telepathic-card-state">
              {transmitted ? (pl ? "Przekaz gotowy" : "Transmission ready") : (pl ? "Cel zamrożony" : "Target locked")}
            </p>}
            {!lead && blind && blind.status !== "waiting" && <p className="telepathic-card-state">
              {blind.status === "no_submission" ? (pl ? "Brak zapisanego opisu" : "No description saved")
                : blind.status === "sealed" ? (pl ? "Opis zamknięty" : "Description sealed")
                : (pl ? "Opis rozpoczęty" : "Description started")}
            </p>}
            {!revealed && !lead && blind && ["first_complete", "second_complete", "sealed"].includes(blind.status) && !isHuman && human?.id !== leadId && messages.every(event => event.kind !== "response") &&
              <p className="telepathic-card-state">{privateContent}</p>}
            {messages.map(event => <TelepathicTranscriptMessage key={event.id} event={event}
              participants={participants} leadId={leadId} pl={pl} callPresentation={callPresentation} hidden={hidden(event)} allowThinking={revealed}
              direction={event.authorId === participant.id ? "sent" : "received"} />)}
            {legacy && <small>{pl ? "Treść wysłanego pytania nie została zapisana w tej wersji." : "The sent instruction was not recorded in this version."}</small>}
            {!messages.length && !legacy && !blind && !(lead && targetStatus) && !(isHuman && humanAction) &&
              <small>{pl ? "Brak zapisanych zdarzeń" : "No recorded events"}</small>}
            {isHuman && humanAction}
          </div>
        </article>;
      })}
    </div>


    {publicEvents.length > 0 && <details className="panel telepathic-chronology">
      <summary>{pl ? "Przebieg rundy" : "Round timeline"}</summary>
      <ol>{publicEvents.map(event => <li key={event.id}>
        <small>{event.authorId === "controller" ? (pl ? "Kontroler" : "Controller") : name(event.authorId)}</small>
        <span>{telepathicStageLabel(event.stage, pl)}</span>
      </li>)}</ol>
    </details>}
  </>;
}

export function TelepathicFinalReflections({ pl, seriesId, leadId, participants, events, callPresentation }: {
  pl: boolean;
  seriesId: string;
  leadId: string;
  participants: Participant[];
  events: TelepathicTranscriptEvent[];
  callPresentation?: Calls;
}) {
  return <details className="panel telepathic-exchange-panel telepathic-final-reflections">
    <summary>{pl ? "Końcowe refleksje serii" : "Final series reflections"}</summary>
    <TelepathicTranscript seriesId={seriesId} leadId={leadId} participants={participants} events={events} pl={pl}
      callPresentation={callPresentation} />
  </details>;
}
