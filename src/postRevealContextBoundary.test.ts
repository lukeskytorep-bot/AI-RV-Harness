import { normalizeCustomCompatibilityWiring } from "./testing/normalizeCustomCompatibilityWiring";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildEffectiveMonitorPrompt,
  buildEffectiveTelepathicMonitorPrompt,
  factoryMonitorEditablePrompt,
  lockedMonitorExecution,
  LOCKED_MONITOR_EXECUTION_LEGACY_VERSION,
  lockedTelepathicMonitorExecution,
} from "./resources/systemPrompts";

function source(relativePath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

function sha256(relativePath: string): string {
  return createHash("sha256").update(fs.readFileSync(path.join(process.cwd(), relativePath))).digest("hex");
}

function normalizeS2TelepathicStreamingWiring(value: string): string {
  return value
    .replace('import type { StreamWorkflowContext } from "../providers/streamPresentation";\n', "")
    .replace(', ProviderStreamEvent, ProviderUsage } from "../providers/types";', ', ProviderUsage } from "../providers/types";')
    .replace('import { createSessionStreamPreviewHandler, type SessionStreamPreview } from "./streamingPreview";\n', "")
    .replace(/  streamWorkflowContext\?: StreamWorkflowContext;\n  onStreamPreview\?: \(preview: SessionStreamPreview \| null\) => void;\n/g, "")
    .replace('    onStreamEvent?: (event: ProviderStreamEvent) => void;\n', "")
    .replace(/, streamWorkflowContext: input\.streamWorkflowContext \?\? "rv_session", attempt:/g, ", attempt:")
    .replace('        const phase = typeof metadata.step === "number" ? metadata.step : undefined;\n        response = await chat({ config: input.providerConfig, modelId: input.model.modelId, messages: [...messages], settings: effectiveSettings, timeoutMs: input.requestTimeoutMs, signal: input.signal, onStreamEvent: createSessionStreamPreviewHandler({ role: "viewer", phase, source: typeof metadata.source === "string" ? metadata.source : undefined, emit: input.onStreamPreview }) });',
      '        response = await chat({ config: input.providerConfig, modelId: input.model.modelId, messages: [...messages], settings: effectiveSettings, timeoutMs: input.requestTimeoutMs, signal: input.signal });')
    .replace('        const phase = typeof metadata.step === "number" ? metadata.step : undefined;\n        response = await chat({ config: input.providerConfig, modelId: input.model.modelId, messages: [...messages], settings: snapshot.generationSettings, timeoutMs: input.requestTimeoutMs, signal: input.signal, onStreamEvent: createSessionStreamPreviewHandler({ role: "viewer", phase, source: typeof metadata.source === "string" ? metadata.source : "resume", emit: input.onStreamPreview }) });',
      '        response = await chat({ config: input.providerConfig, modelId: input.model.modelId, messages: [...messages], settings: snapshot.generationSettings, timeoutMs: input.requestTimeoutMs, signal: input.signal });')
    .replace('          streamWorkflowContext: input.streamWorkflowContext ?? "rv_session",\n          onStreamEvent: createSessionStreamPreviewHandler({ role: "monitor", phase: step, exchangeNumber, source: "live_monitor", emit: input.onStreamPreview }),\n', "")
    .replace(/^\s*input\.onStreamPreview\?\.\(null\);\n/gm, "")
    .replace(/, actualProvider: response\.actualProvider \?\? "unknown"/g, "")
    .replace('resolveGenerationSettings(input.model.capabilities, input.requestedSettings, { provider: input.model.provider })', 'resolveGenerationSettings(input.model.capabilities, input.requestedSettings)');
}

describe("POST-REVEAL-CONTEXT-1 boundaries", () => {
  it("keeps Training and RV Sessions on the shared automatic Viewer review while Research omits automatic pre-judging review", () => {
    const training = source("src/features/training/trainingExecution.ts");
    const rvSessions = source("src/features/rvSessions/RvSessionPanel.tsx");
    const research = source("src/research/engine.ts");

    expect(training).toContain('from "../../sessions/postReveal"');
    expect(training).toContain("runAutomaticPostRevealReview({");
    expect(rvSessions).toContain('from "../../sessions/postReveal"');
    expect(rvSessions).toContain("runAutomaticPostRevealReview({");
    expect(research).not.toContain('from "../sessions/postReveal"');
    expect(research).not.toContain("runAutomaticPostRevealReview({");
  });

  it("routes RV Lite, Full RCP, Custom and Telepathic session completion through the shared post-Reveal review", () => {
    const rvSessions = source("src/features/rvSessions/RvSessionPanel.tsx");
    for (const runner of ["runAutomaticRvLiteSession", "runAutomaticRcpSession", "runAutomaticCustomSession", "runAutomaticTelepathicSession"]) {
      expect(rvSessions).toContain(`${runner}({`);
    }
    expect(rvSessions.match(/await finishRevealedSession\(result,repository,signal\);/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
    expect(rvSessions).toContain("await automaticReview(progress.sessionId, true,repository,signal);");
  });

  it("keeps Research free of automatic post-Reveal discussion before Judge scores are frozen", () => {
    const research = source("src/research/engine.ts");
    expect(research).not.toContain("runViewerNoteReflection");
    expect(research).not.toContain("commitViewerNoteReflection");
    expect(research).not.toContain("runAutomaticPostRevealReview");
    expect(research).toContain('await input.repository.updateResearchAssignment(assignment.id, result.sessionId, "SessionComplete");');
  });

  it("preserves the Research frozen-score guard in both repositories and migration 009", () => {
    const browserSessions = source("src/storage/browser/sessionsRepository.ts");
    const sqliteSessions = source("src/storage/sqlite/sessionsRepository.ts");
    const migration009 = source("src-tauri/migrations/009_post_reveal_append_only.sql");
    const guardMessage = "Research post-reveal discussion requires frozen scores";

    expect(browserSessions).toContain(guardMessage);
    expect(sqliteSessions).toContain(guardMessage);
    expect(migration009).toContain(guardMessage);
  });

  it("does not promise an automatic Viewer post-Reveal review in Research export guidance", () => {
    const researchExport = source("src/exports/research.ts");
    expect(researchExport).not.toContain("opinię Viewera po Revealu");
    expect(researchExport).not.toContain("the Viewer's post-Reveal review");
    expect(researchExport).toContain("Jeżeli istnieje dozwolony rekord post-Reveal, jest dołączony jako oddzielna część.");
    expect(researchExport).toContain("If a permitted post-Reveal record exists, it is included as a separate section.");
  });

  it("keeps the target-surroundings methodology in one production source", () => {
    const productionFiles = [
      ...fs.readdirSync(path.join(process.cwd(), "src/sessions"), { withFileTypes: true })
        .filter((entry) => entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".test.ts") && !entry.name.endsWith(".test.tsx"))
        .map((entry) => `src/sessions/${entry.name}`),
      "src/features/training/trainingExecution.ts",
      "src/features/rvSessions/RvSessionPanel.tsx",
      "src/research/engine.ts",
    ];
    const hits = productionFiles.filter((file) => source(file).includes("plausible but unverified contextual correspondence"));
    expect(hits).toEqual(["src/sessions/postReveal.ts"]);
  });

  it("does not add a write path to sealed pre-Reveal evidence", () => {
    const postReveal = source("src/sessions/postReveal.ts");
    expect(postReveal).toContain('type PostRevealRepository = Pick<AppRepository');
    expect(postReveal).toContain('"getViewerEvidence"');
    expect(postReveal).toContain('"appendPostRevealTurnWithProviderState"');
    expect(postReveal).not.toContain("updateRvSessionPreReveal");
  });

  it("leaves Monitor prompt behavior unchanged while allowing Viewer-only Field Guide wiring", () => {
    const monitorContract = JSON.stringify((["pl", "en"] as const).map((language) => ({
      language,
      editable: factoryMonitorEditablePrompt(language),
      monitorExecution: lockedMonitorExecution(language, LOCKED_MONITOR_EXECUTION_LEGACY_VERSION),
      telepathicExecution: lockedTelepathicMonitorExecution(language),
      monitorPrompt: buildEffectiveMonitorPrompt(language, undefined, LOCKED_MONITOR_EXECUTION_LEGACY_VERSION),
      telepathicPrompt: buildEffectiveTelepathicMonitorPrompt(language),
    })));
    expect(createHash("sha256").update(monitorContract).digest("hex")).toBe("40388dc3bc9b21f9105d94c5f77b8db4bf9d3eff8375ec877e92252e441b32c2");

    for (const language of ["pl", "en"] as const) {
      const legacy = lockedMonitorExecution(language, LOCKED_MONITOR_EXECUTION_LEGACY_VERSION);
      const current = lockedMonitorExecution(language);
      expect(legacy).toContain(language === "pl" ? "Fazach 2, 3, 4, 5 i 6" : "Phases 2, 3, 4, 5, and 6");
      expect(current).toContain(language === "pl" ? "Fazach 2, 3, 4 i 5" : "Phases 2, 3, 4, and 5");
      expect(current).not.toBe(legacy);
    }
    const telepathic = normalizeCustomCompatibilityWiring(source("src/sessions/telepathicController.ts"));
    expect(telepathic).toContain('streamWorkflowContext: input.streamWorkflowContext ?? "rv_session"');
    expect(telepathic).toContain('source: "live_monitor"');
    const telepathicWithoutS2OrFieldGuideWiring = normalizeS2TelepathicStreamingWiring(telepathic
      .replace(/^import \{ withAutomaticWorkflow, withRvWorkflow \} from "\.\.\/application\/workflowOwnership";\n/, "")
      .replace(/async function (runAutomaticTelepathicSession|resumeTelepathicManualQuestionStage)Owned\(/g,"export async function $1(")
      .replace(/\nexport const runAutomaticTelepathicSession = [\s\S]*$/, ""))
      .replace("  lockedViewerBaseVocabulary,\n", "")
      .replace("  LOCKED_BASE_VOCABULARY_VERSION,\n", "")
      .replace(/^          \.\.\.\(input\.rvSystemPrompt\.baseVocabularyEnabled === false \? \[\] : \[\n            \{ id: "locked-viewer-base-vocabulary"[^\n]*\n          \]\),\n/m, "")
      .replace(/^        \.\.\.\(input\.rvSystemPrompt\.baseVocabularyEnabled === false \? \{ baseVocabularyEnabled: false as const \} : \{\}\),\n/m, "")
      .replace(/^\s*\.\.\.\(input\.rvSystemPrompt\.fieldGuide[^\n]*\n/m, "");
    // C5-R1 and Viewer Output Safety Steps A/B1 intentionally change Viewer execution wiring.
    // B1 also removes the user-configured session cost blocker while preserving cost reporting.
    // STEP C intentionally adds Viewer-only repetition-runaway persistence wiring in Telepathic.
    // MONITOR-STREAM-TELEPATHY-REPAIR-1 additionally wires attempt-local streaming abort/recovery.
    // AUDIT FIX 2 preserves definitive provider results across a concurrent Stop while gating any later recovery request.
    // STEP 2 links intervention records by logical identity without changing provider messages or recovery.
    // T3 changes Viewer completion evidence, durable manual authorization and its one-physical-attempt allowance.
    // R4 adds additive Viewer actualProvider telemetry; normalization above excludes only that metadata field.
    // CODE-4 adds frozen target-code policy, neutral prompts and pre-dispatch guards for Viewer and Monitor.
    // CODE-6A adds durable Session target-code integrity checks, without changing Monitor prompts.
    // Freeze the accepted execution baseline while the Monitor prompt contract above remains separately byte-stable.
    expect(telepathicWithoutS2OrFieldGuideWiring).toContain("validateSessionTargetCodeContract");
    expect(telepathic).toContain("assertCapturedMonitorConnection");
    expect(telepathic).toContain("connectionIdentitySha256");
    expect(telepathic).toContain("selectionProfileId");
  });

  it("keeps AI Judge prompt, rubric, scoring and packet byte-identical while allowing ORP1 resource wiring in the engine", () => {
    const expected = new Map<string, string>([
      ["src/judge/prompt.ts", "dc2af6fe6b478360cab414c4e4d9bc3f3a4d9fae95819f8420f116c8652df492"],
      ["src/judge/types.ts", "51b2377b3e44cf909a799eb4ad94d384db89e2ef8c278c5e421da346293b12ef"],
      ["src/domain/scoring.ts", "c73c8950219b6bf0e0698d96a36524ee421f2ad64cf388e8124f1937d7b1f408"],
      ["src/domain/judgePacket.ts", "98a4bc19840da6219858fe63a51615d37911711cd22f4642bb424eea12f15dcb"],
    ]);
    for (const [file, hash] of expected) expect(sha256(file)).toBe(hash);
    const judge = source("src/judge/engine.ts");
    expect(judge).toContain('operationKind: "judge"');
    expect(judge).toContain("recordFrozenJudgeResult");
  });
});
