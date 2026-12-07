import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const screen = readFileSync(new URL("./TrainingScreen.tsx", import.meta.url), "utf8");
const conversations = readFileSync(new URL("../conversations/ConversationsScreen.tsx", import.meta.url), "utf8");
const panel = readFileSync(new URL("../conversations/TelepathicTrainingPanel.tsx", import.meta.url), "utf8");

describe("STEP 4B telepathic training UI boundary", () => {
  it("keeps classic RV in Training and mounts the AI-only panel in Conversations", () => {
    expect(screen).not.toContain("TelepathicTrainingPanel");
    expect(screen).toContain("onOpenDreaming");
    expect(conversations).toContain("<TelepathicTrainingPanel");
    expect(panel).toContain('mode: "ai_ai_training"');
    expect(panel).toContain("createTelepathicAiTrainingSeries");
  });

  it("uses 2-6 distinct Profiles, fixed lead, frozen learning and shared durable recovery", () => {
    expect(panel).toContain("selectedProfileIds.length >= 2");
    expect(panel).toContain("selectedProfileIds.length <= 6");
    expect(panel).toContain('senderPolicy: { kind: "fixed_ai"');
    expect(panel).toContain("runNextTelepathicAiRound");
    expect(panel).toContain("resumeBlockedTelepathicSeries");
    expect(panel).toContain("allowRetryForUncertainTelepathicCall");
    expect(panel).toContain("runTelepathicFinalReflections");
  });

  it("shows the operator readable round content while leaving provider isolation to the shared engine", () => {
    expect(panel).toContain("<TelepathicRound");
    expect(panel).toContain("events={events}");
    expect(panel).toContain("visibleTranscript(activeSeries)");
    expect(panel).toContain('import { visibleTranscript } from "../../telepathicExchange/transcript"');
    expect(panel).toContain("telepathicRuntimeMetrics(activeSeries)");
    expect(panel).toContain("resolveTelepathicAiRouteFromRepository");
  });
});
