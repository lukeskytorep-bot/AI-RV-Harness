// @vitest-environment jsdom
import { telepathicThinkingRows } from "../../telepathicExchange/export";
import { rememberThinking, clearDisplayThinking } from "../../providers/displayThinking";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildTelepathicConversationView } from "../../telepathicExchange/conversationView";
import { createTelepathicSeriesState } from "../../telepathicExchange/engine";
import { visibleTranscript } from "../../telepathicExchange/transcript";
import type { TelepathicMode, TelepathicParticipant, TelepathicSeriesConfig, TelepathicTranscriptEvent } from "../../telepathicExchange/types";
import { TelepathicRound } from "./TelepathicRound";

const time = "2026-12-07T10:00:00Z";
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  clearDisplayThinking();
});

it.each(["conversation_exchange", "ai_ai_training"] as const)("%s keeps private material out of the DOM before Reveal", async (mode: TelepathicMode) => {
  const ai = (id: string, displayName: string): TelepathicParticipant => ({
    id, kind: "ai", displayName,
    ai: { profileId: id, profileName: displayName, workspaceId: "w", aiIdentityId: id, providerConfigId: "c",
      credentialId: "k", credentialFingerprint: "f", modelId: "m", route: "m" },
  });
  const receiver = mode === "conversation_exchange"
    ? { id: "receiver", kind: "human" as const, displayName: "Receiver" }
    : ai("receiver", "Receiver");
  const participants = [receiver, ai("sender", "Sender"), ai("observer", "Other receiver")];
  const config: TelepathicSeriesConfig = {
    schemaVersion: 1, seriesId: "round-test", seriesWorkspaceId: "w", mode, language: "en", participants,
    protocolVersion: "fixed_lead_v1", leadInstructionVersion: "fixed_lead_guidance_v2", maxGuidanceCycles: 3,
    roundCount: 2, topic: "location", discloseTopicToReceivers: false, senderPolicy: { kind: "fixed_ai", participantId: "sender" },
  };
  const state = createTelepathicSeriesState(config, time);
  const round = state.rounds[0];
  const { roundId } = round.assignment;
  round.status = "blind";
  round.target = {
    schemaVersion: 1, roundId, senderParticipantId: "sender", content: "TARGET_PRIVATE",
    contentSha256: "hash", lockedAt: time, status: "transmission_ready", transmissionReadyAt: time,
    assets: [{ artifactId: "image", kind: "image", originalFileName: "IMAGE_PRIVATE.png",
      mimeType: "image/png", size: 12, sha256: "hash", path: "/private/IMAGE_PRIVATE.png" }],
  };
  round.blindByParticipant.observer = { participantId: "observer", status: "sealed", first: "BLIND_PRIVATE", providerAttemptCount: 1 };
  const event = (id: string, authorId: string, stage: string, text: string, recipientIds: string[] = []): TelepathicTranscriptEvent => ({
    id, seriesId: config.seriesId, roundId, authorId, stage, kind: "response", recipientIds, sequence: Number(id), text, createdAt: time,
  });
  const reply = event("2", "receiver", "receiver_first", "OWN_PERCEPTION", ["receiver"]);
  state.transcript = [event("1", "sender", "sender_target", "TARGET_PRIVATE"), reply, reply,
    event("3", "observer", "receiver_first", "BLIND_PRIVATE"), event("4", "observer", "receiver_reveal", "REFLECTION_PRIVATE")];
  for (const [index,key] of [[0,"target"],[3,"receiver"]] as const) {
    state.transcript[index].providerCallId=key;
    rememberThinking("tel:"+key,"openrouter",{content:"visible",reasoningContent:"PRIVATE_"+key});
  }
  const onRoundChange = vi.fn();
  const render = () => act(async () => {
    const view = mode === "conversation_exchange" ? buildTelepathicConversationView(state) : undefined;
    const viewedRound = view?.rounds[0] ?? round;
    root.render(<TelepathicRound pl={false} seriesId={config.seriesId} round={viewedRound} rounds={view?.rounds ?? state.rounds}
      activeRoundIndex={0} seriesCancelled={false} participants={participants} events={view?.transcript ?? visibleTranscript(state)} locked={false}
      onRoundChange={onRoundChange} topic={view?.rounds[0].topic && "Location"} />);
  });

  await render();
  expect(host.innerHTML).not.toMatch(/TARGET_PRIVATE|IMAGE_PRIVATE|BLIND_PRIVATE|REFLECTION_PRIVATE/);
  expect(host.innerHTML).not.toMatch(/PRIVATE_target|PRIVATE_receiver/);
  expect(telepathicThinkingRows(state)).toEqual([]);
  expect(host.textContent).toContain("Topic hidden");
  expect(host.querySelector('[aria-current="step"]')?.textContent).toContain("Reception");
  expect(host.textContent).not.toContain("Reveal without images");
  expect(host.querySelector(".telepathic-reveal")).toBeNull();
  expect([...host.querySelectorAll(".telepathic-participant-card h3")].map(node => node.textContent)).toEqual([
    "Sender", mode === "conversation_exchange" ? "Receiver · You" : "Receiver", "Other receiver",
  ]);
  expect(host.querySelector<HTMLButtonElement>('[aria-label="Round 2"]')?.disabled).toBe(true);
  if (mode === "conversation_exchange") expect(host.innerHTML.match(/OWN_PERCEPTION/g)).toHaveLength(1);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Round 1"]')?.click());
  expect(onRoundChange).toHaveBeenCalledWith(roundId);
  expect(state.currentRoundIndex).toBe(0);

  round.status = "completed";
  round.revealedAt = time;
  round.reflectionsByParticipant.observer = { participantId: "observer", role: "receiver", revealImageReadFailed: true };
  state.transcript[4].kind="reflection";
  state.transcript[4].providerCallId="review";
  expect(telepathicThinkingRows(state).map(row=>row.id)).toEqual(["tel:target","tel:receiver","tel:review"]);
  await render();
  expect(host.textContent).toContain("Reveal without images");
  const finalEvent={...state.transcript[4],id:"final",roundId:undefined,stage:"series_reflection",providerCallId:"final",sequence:6};
  const withFinal={...state,transcript:[...state.transcript,finalEvent]};
  expect(telepathicThinkingRows(withFinal).some(row=>row.id==="tel:final")).toBe(false);
  expect(telepathicThinkingRows({...withFinal,rounds:[round]}).some(row=>row.id==="tel:final")).toBe(true);
  expect(host.querySelector(".telepathic-reveal")?.textContent).toContain("TARGET_PRIVATE");
  expect(host.querySelector(".telepathic-reveal")?.textContent).toContain("IMAGE_PRIVATE.png");
  expect(host.innerHTML).not.toContain("/private/");
  expect(host.textContent).toContain("BLIND_PRIVATE");
  expect(host.textContent).toContain("PRIVATE_receiver");
  expect(host.querySelector(".telepathic-reveal")?.textContent).toContain("PRIVATE_target");
  expect(host.querySelector(".telepathic-reveal details[open]")).toBeNull();
  expect(host.textContent).toContain("REFLECTION_PRIVATE");
  expect(host.querySelectorAll(".telepathic-chronology li")).toHaveLength(4);

  // A terminal cursor legitimately points after the last round. The UI must
  // still describe a selected saved round as historical, in both languages.
  for (const language of [false, true]) {
    const view = mode === "conversation_exchange" ? buildTelepathicConversationView(state) : undefined;
    await act(async () => root.render(<TelepathicRound pl={language} seriesId={config.seriesId}
      round={view?.rounds[0] ?? state.rounds[0]} rounds={view?.rounds ?? state.rounds}
      activeRoundIndex={state.rounds.length} seriesCancelled={false} participants={participants}
      events={view?.transcript ?? visibleTranscript(state)} locked={false} onRoundChange={onRoundChange} />));
    expect(host.textContent).toContain(language ? "Przeglądasz zapisane rundy serii." : "Viewing recorded series rounds.");

    await act(async () => root.render(<TelepathicRound pl={language} seriesId={config.seriesId}
      round={view?.rounds[0] ?? state.rounds[0]} rounds={view?.rounds ?? state.rounds}
      activeRoundIndex={1} seriesCancelled={false} participants={participants}
      events={view?.transcript ?? visibleTranscript(state)} locked={false} onRoundChange={onRoundChange} />));
    expect(host.textContent).toContain(language
      ? "Oglądasz wcześniejszą rundę. Aktywna runda · 2"
      : "Viewing an earlier round. Active round · 2");

    await act(async () => root.render(<TelepathicRound pl={language} seriesId={config.seriesId}
      round={view?.rounds[0] ?? state.rounds[0]} rounds={view?.rounds ?? state.rounds}
      activeRoundIndex={1} seriesCancelled participants={participants}
      events={view?.transcript ?? visibleTranscript(state)} locked={false} onRoundChange={onRoundChange} />));
    expect(host.textContent).toContain(language ? "Przeglądasz zapisane rundy serii." : "Viewing recorded series rounds.");
    expect(host.textContent).not.toMatch(/Aktywna runda|Active round/);
    const buttons = host.querySelectorAll<HTMLButtonElement>(".telepathic-round-picker button");
    expect(buttons[0].getAttribute("aria-pressed")).toBe("true");
    expect(buttons[1].disabled).toBe(false);
  }

  delete round.revealedAt;
  round.status = "cancelled";
  await render();
  expect(host.textContent).not.toContain("Reveal without images");
  expect(host.querySelector(".telepathic-reveal")).toBeNull();
  expect(host.querySelector('[aria-current="step"]')).toBeNull();
  expect(host.innerHTML).not.toMatch(/TARGET_PRIVATE|IMAGE_PRIVATE|BLIND_PRIVATE|REFLECTION_PRIVATE/);
});
