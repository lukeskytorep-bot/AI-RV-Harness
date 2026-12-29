import { telepathicTrainingTargetCodeSummary } from "./trainingTargetCode";
import { readableTelepathicText, telepathicMessageTitle, uniqueTelepathicEvents } from "./displayProjection";
import { telepathicStageLabel } from "./stageLabels";
import { visibleTranscript } from "./transcript";
import type { TelepathicSeriesState } from "./types";

export function telepathicThinkingRows(state:TelepathicSeriesState) {
  const pl=state.config.language==="pl";
  const revealed=new Map(state.rounds.filter(r=>r.revealedAt).map(r=>[r.assignment.roundId,r.assignment.roundNumber]));
  return uniqueTelepathicEvents(visibleTranscript(state)).flatMap(e=>{
    if(e.seriesId!==state.config.seriesId || !e.providerCallId || !["response","reflection","consent"].includes(e.kind) || e.providerCallStatus==="failed") return [];
    const round=e.roundId ? revealed.get(e.roundId) : undefined;
    if(e.roundId ? !round : !revealed.size || revealed.size!==state.rounds.length) return [];
    const author=state.config.participants.find(p=>p.id===e.authorId);
    if(author?.kind!=="ai") return [];
    const title=round ? (pl?"Runda ":"Round ")+round : (pl?"Końcowe refleksje":"Final reflections");
    return [{id:"tel:"+e.providerCallId,label:[title,author.displayName,telepathicStageLabel(e.stage,pl),"#"+e.sequence].join(" · ")}];
  });
}

export function telepathicExportDocument(state: TelepathicSeriesState): string {
  const pl=state.config.language==="pl";
  const events=uniqueTelepathicEvents(visibleTranscript(state));
  const sections=[`# ${pl?"Seria telepatyczna":"Telepathic series"} ${state.config.seriesId}`];
  if (state.config.mode === "ai_ai_training") {
    sections.push(`${pl ? "Preferencja kodu celu (zapisy lokalne)" : "Target code preference (local record)"}: ${telepathicTrainingTargetCodeSummary(state.config, pl)}`);
  }
  for(const round of state.rounds) {
    sections.push(`## ${pl?"Runda":"Round"} ${round.assignment.roundNumber}`);
    const ordered=[...state.config.participants.filter(p=>p.id===round.assignment.senderParticipantId),...state.config.participants.filter(p=>p.id!==round.assignment.senderParticipantId)];
    for(const p of ordered) {
      sections.push(`### ${p.id===round.assignment.senderParticipantId?(pl?"Prowadzący":"Lead"):(pl?"Uczestnik":"Participant")} — ${p.displayName}`);
      for(const e of events.filter(e=>e.roundId===round.assignment.roundId&&(e.authorId===p.id||e.recipientIds.includes(p.id)))) {
        // Encode each independent record in a fenced block longer than any fence
        // it contains; malformed Markdown cannot consume another participant.
        const text=readableTelepathicText(e,pl);
        const fence="`".repeat(Math.max(3,...(text.match(/`+/g) ?? []).map(m=>m.length+1)));
        sections.push(`#### ${telepathicMessageTitle(e,state.config.participants,round.assignment.senderParticipantId,pl)} · ${telepathicStageLabel(e.stage,pl)}`,`${fence}text\n${text}\n${fence}`);
      }
      if(!state.transcript) {
        sections.push(pl?"Treść wysłanego pytania nie została zapisana w tej wersji.":"The sent instruction was not recorded in this version.");

      }
    }
  }
  sections.push(`## ${pl?"Końcowe refleksje":"Final reflections"}`);
  for(const e of events.filter(e=>e.roundId===undefined)) { const text=readableTelepathicText(e,pl);const fence="`".repeat(Math.max(3,...(text.match(/`+/g)??[]).map(m=>m.length+1)));sections.push(`### ${telepathicMessageTitle(e,state.config.participants,state.plan.rounds[0]?.senderParticipantId ?? "",pl)}`,`${fence}text\n${text}\n${fence}`); }

  return sections.join("\n\n");
}
