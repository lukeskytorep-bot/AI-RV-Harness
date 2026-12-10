// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { LiveBlindTranscript } from "./LiveBlindTranscript";
import type { SessionEventRecord } from "../../sessions/types";

const accepted = "## Phase 1\n\n### Exact controller instruction\n\nP1 instruction\n\n### Viewer response\n\nUNIQUE_VIEWER_REPLY";
const event = (id: string, sequenceNumber: number, eventType: string, content: string): SessionEventRecord => ({ id, sessionId: "s", sequenceNumber, eventType, content, createdAt: "t", metadata: { phase: 1, accepted: true } });

describe("live transcript viewport", () => {
  it("preserves the scrolling element while streaming becomes accepted evidence and SQLite catches up", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement("div"); document.body.append(host);
    const root = createRoot(host);
    const common = { sessionId: "s", running: true, interfaceLanguage: "en" as const, sessionLanguage: "en" as const, waitLabel: "Waiting" };
    const events = [event("a", 1, "CONTROLLER_STEP", "P1 instruction"), event("b", 2, "VIEWER_RESPONSE", "UNIQUE_VIEWER_REPLY")];
    try {
      await act(async () => root.render(<LiveBlindTranscript {...common} events={[]} transcript="" preview={{ role: "viewer", content: "UNIQUE_VIEWER_REPLY", phase: 1 }} />));
      const viewport = host.querySelector<HTMLElement>(".live-transcript")!;
      expect(viewport.querySelector(".session-stream-preview")?.textContent).toContain("UNIQUE_VIEWER_REPLY");
      await act(async () => root.render(<LiveBlindTranscript {...common} events={[]} transcript={accepted} preview={{ role: "viewer", content: "UNIQUE_VIEWER_REPLY", phase: 1 }} />));
      expect(host.querySelector(".live-transcript")).toBe(viewport);
      expect((viewport.textContent!.match(/UNIQUE_VIEWER_REPLY/g) ?? [])).toHaveLength(1);
      await act(async () => root.render(<LiveBlindTranscript {...common} events={events} transcript={accepted} preview={null} />));
      expect(host.querySelector(".live-transcript")).toBe(viewport);
      expect((viewport.textContent!.match(/UNIQUE_VIEWER_REPLY/g) ?? [])).toHaveLength(1);
      await act(async () => root.render(<LiveBlindTranscript {...common} events={events} transcript={accepted} preview={null} running={false} />));
      expect(host.querySelector(".live-transcript")).toBe(viewport);
    } finally { await act(async () => root.unmount()); host.remove(); }
  });

  it("does not hide a new invocation that repeats the previous phase's final words", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement("div"); document.body.append(host);
    const root = createRoot(host);
    const common = { sessionId: "s", running: true, interfaceLanguage: "en" as const, sessionLanguage: "en" as const, waitLabel: "Waiting" };
    try {
      await act(async () => root.render(<LiveBlindTranscript {...common} events={[]} transcript="Phase 1: Cold stone" preview={{ sessionId: "s", invocationId: "call-p2", role: "viewer", phase: 2, content: "Cold stone" }} />));
      const viewport = host.querySelector<HTMLElement>(".live-transcript")!;
      expect(viewport.querySelector(".session-stream-preview")?.textContent).toContain("Cold stone");
      await act(async () => root.render(<LiveBlindTranscript {...common} events={[]} transcript="Phase 1: Cold stone\nPhase 2: Cold stone" preview={{ sessionId: "s", invocationId: "call-p2", role: "viewer", phase: 2, content: "Cold stone" }} />));
      expect(viewport.querySelector(".session-stream-preview")).toBeNull();
      expect(host.querySelector(".live-transcript")).toBe(viewport);
    } finally { await act(async () => root.unmount()); host.remove(); }
  });

  it("keeps a managed preview visible until the same invocation is published, not a matching text or early event", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement("div"); document.body.append(host);
    const root = createRoot(host);
    const common = { sessionId: "s", running: true, interfaceLanguage: "en" as const, sessionLanguage: "en" as const, waitLabel: "Waiting" };
    const preview = { sessionId: "s", invocationId: "current-attempt", logicalStepId: "p1", attemptId: "a", publicationRequired: true, role: "viewer" as const, phase: 1, content: "UNIQUE_VIEWER_REPLY" };
    const events = [event("a", 1, "CONTROLLER_STEP", "P1 instruction"), { ...event("b", 2, "VIEWER_RESPONSE", preview.content), metadata: { phase: 1, streamInvocationId: preview.invocationId } }];
    try {
      await act(async () => root.render(<LiveBlindTranscript {...common} events={[]} transcript="" preview={preview} />));
      const viewport = host.querySelector<HTMLElement>(".live-transcript")!;
      // An earlier invocation or a prematurely reloaded event does not publish this one.
      await act(async () => root.render(<LiveBlindTranscript {...common} events={events} transcript="" preview={preview} publishedStreamInvocationId="old-attempt" />));
      expect(viewport.querySelector(".session-stream-preview")?.textContent).toContain(preview.content);
      expect((viewport.textContent!.match(/UNIQUE_VIEWER_REPLY/g) ?? [])).toHaveLength(1);
      // The exact published progress replaces the preview even before SQLite readback.
      await act(async () => root.render(<LiveBlindTranscript {...common} events={[]} transcript={accepted} preview={preview} publishedStreamInvocationId={preview.invocationId} />));
      expect(viewport.querySelector(".session-stream-preview")).toBeNull();
      expect((viewport.textContent!.match(/UNIQUE_VIEWER_REPLY/g) ?? [])).toHaveLength(1);
      await act(async () => root.render(<LiveBlindTranscript {...common} events={events} transcript={accepted} preview={null} />));
      expect(host.querySelector(".live-transcript")).toBe(viewport);
      expect((viewport.textContent!.match(/UNIQUE_VIEWER_REPLY/g) ?? [])).toHaveLength(1);
      // A new physical attempt can contain the same words without being hidden.
      await act(async () => root.render(<LiveBlindTranscript {...common} events={events} transcript={accepted} preview={{ ...preview, invocationId: "next-attempt", phase: 2, logicalStepId: "p2", attemptId: "b" }} publishedStreamInvocationId={preview.invocationId} />));
      expect(viewport.querySelector(".session-stream-preview")).not.toBeNull();
      expect((viewport.textContent!.match(/UNIQUE_VIEWER_REPLY/g) ?? [])).toHaveLength(2);
    } finally { await act(async () => root.unmount()); host.remove(); }
  });

  it("shows one persisted Monitor instruction while the Viewer deepens it, including delayed readback", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement("div"); document.body.append(host);
    const root = createRoot(host);
    const common = { sessionId: "s", running: true, interfaceLanguage: "en" as const, sessionLanguage: "en" as const, waitLabel: "Waiting" };
    const command = "MONITOR_COMMAND_123";
    const instruction = { sessionId: "s", invocationId: "monitor-1", phase: 2, exchangeNumber: 1, content: command };
    const monitorPreview = { sessionId: "s", invocationId: instruction.invocationId, role: "monitor" as const, publicationRequired: true, content: command };
    const deepening = { sessionId: "s", invocationId: "viewer-1", role: "viewer" as const, publicationRequired: true, content: "DEEPENING_REPLY" };
    const events = [event("a", 1, "CONTROLLER_STEP", "P1 instruction"), event("b", 2, "VIEWER_RESPONSE", "UNIQUE_VIEWER_REPLY"), { ...event("m", 3, "MONITOR_INTERVENTION", command), metadata: { phase: 2, exchangeNumber: 1, streamInvocationId: instruction.invocationId } }];
    try {
      await act(async () => root.render(<LiveBlindTranscript {...common} events={[]} transcript={accepted} preview={monitorPreview} />));
      const viewport = host.querySelector<HTMLElement>(".live-transcript")!;
      await act(async () => root.render(<LiveBlindTranscript {...common} events={[]} transcript={accepted} preview={monitorPreview} publishedStreamInvocationId={instruction.invocationId} pendingMonitorInstruction={instruction} />));
      expect(viewport.querySelector(".session-stream-preview")).toBeNull();
      expect((viewport.textContent!.match(/MONITOR_COMMAND_123/g) ?? [])).toHaveLength(1);
      await act(async () => root.render(<LiveBlindTranscript {...common} events={events} transcript={accepted} preview={deepening} pendingMonitorInstruction={instruction} />));
      expect((viewport.textContent!.match(/MONITOR_COMMAND_123/g) ?? [])).toHaveLength(1);
      expect(viewport.textContent).toContain(deepening.content);
      const published = `${accepted}\n\n### AI Monitor deepening after Phase 2\n\n#### Exact Monitor instruction\n\n${command}\n\n#### Viewer response\n\n${deepening.content}`;
      await act(async () => root.render(<LiveBlindTranscript {...common} events={events} transcript={published} preview={deepening} publishedStreamInvocationId={deepening.invocationId} />));
      expect(host.querySelector(".live-transcript")).toBe(viewport);
      expect((viewport.textContent!.match(/MONITOR_COMMAND_123/g) ?? [])).toHaveLength(1);
      expect((viewport.textContent!.match(/DEEPENING_REPLY/g) ?? [])).toHaveLength(1);
      await act(async () => root.render(<LiveBlindTranscript {...common} sessionId="other" events={events} transcript="" preview={null} pendingMonitorInstruction={instruction} />));
      expect(viewport.textContent).not.toContain(command);
    } finally { await act(async () => root.unmount()); host.remove(); }
  });

  it("filters late events and stream previews from a previous session", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement("div"); document.body.append(host);
    const root = createRoot(host);
    const common = { running: true, interfaceLanguage: "en" as const, sessionLanguage: "en" as const, waitLabel: "Waiting" };
    try {
      await act(async () => root.render(<LiveBlindTranscript {...common} sessionId="old" events={[{ ...event("old-evt", 1, "VIEWER_RESPONSE", "SECRET_OLD_SESSION"), sessionId: "old" }]} transcript="" preview={{ sessionId: "old", invocationId: "old-call", role: "viewer", content: "OLD_PREVIEW" }} />));
      const viewport = host.querySelector<HTMLElement>(".live-transcript")!;
      await act(async () => root.render(<LiveBlindTranscript {...common} sessionId="new" events={[{ ...event("old-evt", 1, "VIEWER_RESPONSE", "SECRET_OLD_SESSION"), sessionId: "old" }]} transcript="" preview={{ sessionId: "old", invocationId: "old-call", role: "viewer", content: "OLD_PREVIEW" }} />));
      expect(host.querySelector(".live-transcript")).toBe(viewport);
      expect(host.textContent).not.toContain("SECRET_OLD_SESSION");
      expect(host.textContent).not.toContain("OLD_PREVIEW");
      expect(viewport.dataset.sessionId).toBe("new");
    } finally { await act(async () => root.unmount()); host.remove(); }
  });

});
