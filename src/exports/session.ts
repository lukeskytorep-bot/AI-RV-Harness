import { sketches, sketchPng } from "../sessions/svgSketch";
import { thinkingAppendix } from "./thinking";
import { parsePostRevealTranscript } from "../sessions/postRevealTranscript";
import { buildBlindTranscriptBlocks } from "../sessions/blindDisplay";
import type { RvSession } from "../sessions/types";
import { focusPasses, sessionFocusLabel } from "../sessions/sessionFocus";
import type { RevealArtifactRecord, RevealInput } from "../sessions/types";
import type { AppRepository } from "../storage/repository";
import type { InterfaceLanguage } from "../types";
import { writeExportPackage, type ExportArtifactCopy, type ExportTextFile } from "./native";
import { renderCompleteSessionMarkdown } from "./sessionDocument";

export async function sessionThinkingRows(repository: AppRepository, session: RvSession, language: InterfaceLanguage) {
  if (session.researchProjectId || !["Completed","Revealed"].includes(session.state)) return [];
  const events = await repository.listSessionEvents(session.id);
  const blind = buildBlindTranscriptBlocks(events,language).flatMap((b,i) => b.thinkingId ?
    [{id:b.thinkingId,label:["Blind #"+(i+1),b.heading,b.label].filter(Boolean).join(" · ")}] : []);
  const after = parsePostRevealTranscript(session.postRevealTranscript).flatMap((turn,i) => turn.role==="user" ? [] :
    [{id:"post:"+session.id+":"+i,label:"Post-Reveal #"+(i+1)+" · "+(turn.role==="monitor"?"Monitor":"Viewer")}]);
  const drawings=sketches(events).filter(d=>d.svg).map(d=>({svg:true,id:d.thinkingId,label:"SVG "+d.pass+" / "+d.phase}));
  return [...blind,...drawings,...after];
}

export async function exportSessionRecord(
  repository: AppRepository,
  workspaceId: string,
  sessionId: string,
  language: InterfaceLanguage,
  baseDirectory: string,
  exportedAt = new Date(),
  withThinking = false,
  format:"svg"|"png"="svg",
): Promise<string> {
  const [sessions, reveal, scores, clarifications, snapshot, workspaces, profiles] = await Promise.all([
    repository.listRvSessions(workspaceId),
    repository.getReveal(sessionId),
    repository.listJudgeScores(sessionId),
    repository.listTargetClarifications(sessionId),
    repository.getSessionSnapshot(sessionId),
    repository.listWorkspaces(),
    repository.listProfiles(),
  ]);
  const session = sessions.find((item) => item.id === sessionId);
  if (!session) throw new Error(language === "pl" ? "Nie znaleziono sesji do zapisania." : "The session to save was not found.");

  const workspace = workspaces.find((item) => item.id === session.workspaceId);
  const profile = profiles.find((item) => item.id === session.profileId);
  const drawings=snapshot?.svgSketches?sketches(await repository.listSessionEvents(session.id))
    .filter(d=>d.svg && d.offset<=session.preRevealTranscript.length).sort((a,b)=>b.offset-a.offset):[];
  let illustrated=session.preRevealTranscript;
  const images:ExportTextFile[]=[];
  for(const d of drawings){
    const title=(language==="pl"?"Szkic po fazie ":"Sketch after phase ")+d.phase;
    const relativePath="drawings/phase-"+d.phase+"-"+d.pass+".png";
    if(format==="png") images.push({relativePath,content:await sketchPng(d.svg)});
    const figure=format==="png"?"!["+title+"]("+relativePath+")":"```svg\n"+d.svg+"\n```";
    illustrated=illustrated.slice(0,d.offset)+"\n\n### "+title+"\n\n"+figure+"\n\n"+illustrated.slice(d.offset);
  }
  const exportId = `RV_Session_${safePart(session.sessionCode)}_${timestampPart(exportedAt)}${images.length?"_PNG":""}${withThinking?"_Thinking":""}`;
  const artifactCopies = revealArtifactCopies(reveal);
  const mode = session.runType === "automatic_monitor"
    ? (language === "pl" ? "RV z Monitorem" : "Monitored RV")
    : session.runType === "automatic"
      ? (language === "pl" ? "Automatyczna sesja RV" : "Automatic RV")
      : "Manual RV";
  const completeSession = renderCompleteSessionMarkdown({
    title: `${session.sessionCode} — ${language === "pl" ? "pełny zapis sesji" : "complete session record"}`,
    language,
    session:{...session,preRevealTranscript:illustrated},
    illustrated:drawings.length>0,
    ...(snapshot?.protocol?.id === "telepathic-protocol" ? { events: await repository.listSessionEvents(session.id), sessionLanguage: snapshot.sessionLanguage } : {}),
    revealText: reveal?.text ?? "",
    revealFilesMarkdown: revealFilesMarkdown(reveal),
    scores,
    clarifications,
    metadata: {
      workspace: workspace?.name ?? session.workspaceId,
      profile: profile?.name ?? snapshot?.identities?.aiIsBeDisplayName ?? session.profileId,
      mode,
      protocol: snapshot ? `${snapshot.protocol.id} ${snapshot.protocol.version}${snapshot.sessionFocus?` · ${focusPasses(snapshot.sessionFocus).length} ${language==="pl"?"sesje":"sessions"}: ${sessionFocusLabel(snapshot.sessionFocus.first,language)}${snapshot.sessionFocus.second?` → ${sessionFocusLabel(snapshot.sessionFocus.second,language)}`:""}`:""}` : undefined,
      viewerModel: snapshot?.modelRoute ?? snapshot?.modelId,
      monitorModel: snapshot?.monitor?.modelRoute ?? snapshot?.monitor?.modelId,
      judgeModels: scores.map((score) => score.modelRoute),
      state: session.state,
      createdAt: session.createdAt,
      completedAt: session.completedAt,
      exportedAt,
    },
  }) + (withThinking ? await thinkingAppendix(await sessionThinkingRows(repository,session,language),language==="pl") : "");
  const files: ExportTextFile[] = [
    ...images,
    { relativePath: "complete_session.md", content: completeSession },
  ];
  const manifestHash = await sha256Text(completeSession);

  const directory = await writeExportPackage({
    exportId,
    files,
    artifactCopies,
    destination: "external",
    baseDirectory: baseDirectory.trim(),
    overwriteExisting: false,
  });
  await repository.recordExport(workspaceId, session.researchProjectId, "complete_session", directory, manifestHash);
  return directory;
}

function revealFilesMarkdown(reveal: RevealInput | null): string {
  if (!reveal?.artifactManifest?.length) return "—";
  return reveal.artifactManifest.map((artifact, index) => {
    const relativePath = `reveal_files/${String(index + 1).padStart(2, "0")}_${safePart(artifact.originalFileName)}`;
    return artifact.mimeType.startsWith("image/")
      ? `![${artifact.originalFileName}](${relativePath})\n\n- ${artifact.originalFileName} (${artifact.mimeType}, SHA-256: ${artifact.sha256})`
      : `- [${artifact.originalFileName}](${relativePath}) (${artifact.mimeType}, SHA-256: ${artifact.sha256})`;
  }).join("\n\n");
}

function revealArtifactCopies(reveal: RevealInput | null): ExportArtifactCopy[] {
  return (reveal?.artifactManifest ?? []).map((artifact: RevealArtifactRecord, index) => ({
    sourcePath: artifact.path,
    relativePath: `reveal_files/${String(index + 1).padStart(2, "0")}_${safePart(artifact.originalFileName)}`,
  }));
}

function safePart(value: string): string {
  const safe = value.normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  return safe || "session";
}

function timestampPart(date: Date): string {
  return date.toISOString().replace(/[:.]/g, "-");
}

async function sha256Text(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
}
