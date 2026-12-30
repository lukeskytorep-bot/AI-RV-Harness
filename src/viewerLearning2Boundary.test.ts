import { normalizeCustomCompatibilityWiring } from "./testing/normalizeCustomCompatibilityWiring";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function source(relativePath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

function normalizeS2MonitorStreamingWiring(value: string): string {
  return normalizeCustomCompatibilityWiring(value)
    // B2 changes only this import to preserve the immutable live pair.
    .replace('import { FROZEN_ANALYTICAL_V1_INITIAL_TOKENS as ANALYTICAL_OUTPUT_INITIAL_TOKENS, FROZEN_ANALYTICAL_V1_RECOVERY_TOKENS as ANALYTICAL_OUTPUT_RECOVERY_TOKENS } from "../providers/outputRecovery";\n', 'import { ANALYTICAL_OUTPUT_INITIAL_TOKENS, ANALYTICAL_OUTPUT_RECOVERY_TOKENS } from "../providers/outputRecovery";\n')
    // BUDGET-0 permits exactly the shared analytical import and 16K/32K selector.
    .replace('import { ANALYTICAL_OUTPUT_INITIAL_TOKENS, ANALYTICAL_OUTPUT_RECOVERY_TOKENS } from "../providers/outputRecovery";\n', "")
    .replace('attempt > 0 ? ANALYTICAL_OUTPUT_RECOVERY_TOKENS : ANALYTICAL_OUTPUT_INITIAL_TOKENS', 'attempt > 0 ? 8192 : 4096')
    .replace(', ProviderStreamEvent } from "../providers/types";', ' } from "../providers/types";')
    .replace('import type { StreamWorkflowContext } from "../providers/streamPresentation";\n', "")
    .replace('  streamWorkflowContext?: StreamWorkflowContext;\n  onStreamEvent?: (event: ProviderStreamEvent) => void;\n', "")
    .replace('; signal?: AbortSignal; onStreamEvent?: (event: ProviderStreamEvent) => void }) => Promise<ProviderChatResponse>;', ' }) => Promise<ProviderChatResponse>;')
    .replace(', streamWorkflowContext: input.streamWorkflowContext, onStreamEvent: input.onStreamEvent, attempt:', ', attempt:');
}

function normalizeVersionedMonitorResource(value: string): string {
  return value
    .replace('export const LOCKED_MONITOR_EXECUTION_LEGACY_VERSION = "1.0.0" as const;\nexport const LOCKED_MONITOR_EXECUTION_VERSION = "1.1.0" as const;', 'export const LOCKED_MONITOR_EXECUTION_VERSION = "1.0.0" as const;')
    .replace(/\nconst MONITOR_EXECUTION_LEGACY = MONITOR_EXECUTION;\nconst MONITOR_EXECUTION_CURRENT: Record<InterfaceLanguage, string> = \{[\s\S]*?\n\};\n/, "")
    .replace('export function lockedMonitorExecution(language: InterfaceLanguage, version: typeof LOCKED_MONITOR_EXECUTION_LEGACY_VERSION | typeof LOCKED_MONITOR_EXECUTION_VERSION = LOCKED_MONITOR_EXECUTION_VERSION): string {\n  return (version === LOCKED_MONITOR_EXECUTION_LEGACY_VERSION ? MONITOR_EXECUTION_LEGACY : MONITOR_EXECUTION_CURRENT)[language];\n}', 'export function lockedMonitorExecution(language: InterfaceLanguage): string {\n  return MONITOR_EXECUTION[language];\n}')
    .replace('export function buildEffectiveMonitorPrompt(language: InterfaceLanguage, editable?: string, version: typeof LOCKED_MONITOR_EXECUTION_LEGACY_VERSION | typeof LOCKED_MONITOR_EXECUTION_VERSION = LOCKED_MONITOR_EXECUTION_VERSION): string {', 'export function buildEffectiveMonitorPrompt(language: InterfaceLanguage, editable?: string): string {')
    .replace('return `${body}\\n\\n${lockedMonitorExecution(language, version)}`;', 'return `${body}\\n\\n${MONITOR_EXECUTION[language]}`;');
}

function aggregateHash(roots: string[], normalizeMonitorStreaming = false): string {
  const files = roots.flatMap((root) => {
    const absolute = path.join(process.cwd(), root);
    if (!fs.existsSync(absolute)) return [];
    if (fs.statSync(absolute).isFile()) return [absolute];
    const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const item = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(item) : [item];
    });
    return walk(absolute);
  }).sort((a, b) => {
    const left = path.relative(process.cwd(), a).split(path.sep).join("/");
    const right = path.relative(process.cwd(), b).split(path.sep).join("/");
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const hash = createHash("sha256");
  for (const file of files) {
    const relative = path.relative(process.cwd(), file).split(path.sep).join("/");
    const bytes = fs.readFileSync(file);
    const protectedBytes = normalizeMonitorStreaming && relative === "src/monitor/engine.ts"
      ? Buffer.from(normalizeS2MonitorStreamingWiring(bytes.toString("utf8")))
      : normalizeMonitorStreaming && relative === "src/monitor/engine.test.ts"
        ? Buffer.from(bytes.toString("utf8")
          .replace('expect(settings.effective.maxOutputTokens).toBe(16384);', 'expect(settings.effective.maxOutputTokens).toBe(4096);')
          .replace('expect(monitorOutputTokenBudget(model, 0)).toBe(16384);', 'expect(monitorOutputTokenBudget(model, 0)).toBe(4096);')
          .replace('expect(monitorOutputTokenBudget(model, 1)).toBe(16384);', 'expect(monitorOutputTokenBudget(model, 1)).toBe(8192);')
          .replace('    expect(monitorOutputTokenBudget({ ...model, capabilities: { ...model.capabilities, maxOutputTokens: 32768 } }, 1)).toBe(32768);\n', ''))
      : normalizeMonitorStreaming && relative === "src/features/monitor/MonitorPanel.test.tsx"
        ? Buffer.from(bytes.toString("utf8").replace('kind: "legacy_combined", ', ""))
      : relative === "src/resources/systemPrompts.ts"
        ? Buffer.from(normalizeVersionedMonitorResource(bytes.toString("utf8"))
          // Clean start changes only Viewer composition. Keep all prompt resources pinned.
          .replace(`, includeBaseVocabulary = true): string {
  if (!includeBaseVocabulary) {
    return [VIEWER_IDENTITY[language], fieldGuide?.trim()].filter(Boolean).join("\\n\\n");
  }`, "): string {"))
        : bytes;
    hash.update(relative); hash.update("\0"); hash.update(protectedBytes); hash.update("\0");
  }
  return hash.digest("hex");
}

describe("VIEWER-LEARNING-2 boundaries", () => {
  it("orders Training post-Reveal work as Review -> Field Guide Update -> Viewer Notes Reflection", () => {
    const training = source("src/features/training/trainingExecution.ts");
    const review = training.indexOf("runAutomaticPostRevealReview({");
    const fieldGuide = training.indexOf("runFieldGuideUpdate({");
    const viewerNotes = training.indexOf("runViewerNoteReflection({");
    expect(review).toBeGreaterThan(0);
    expect(fieldGuide).toBeGreaterThan(review);
    expect(viewerNotes).toBeGreaterThan(fieldGuide);
  });

  it("never wires Field Guide Update into Research", () => {
    const research = source("src/research/engine.ts");
    expect(research).not.toContain("runFieldGuideUpdate");
    expect(research).not.toContain("fieldGuideUpdate");
  });

  it("allows frozen Field Guide snapshots in Research without any learning write path", () => {
    const builder = source("src/features/research/ResearchBuilder.tsx");
    const policy = source("src/research/fieldGuidePolicy.ts");
    expect(builder).toContain("captureCurrentResearchFieldGuide");
    expect(builder).toContain("listResearchFieldGuideHistory");
    expect(policy).toContain("getExistingFieldGuideBundle");
    expect(`${builder}\n${policy}`).not.toContain("createFieldGuideVersion(");
    expect(`${builder}\n${policy}`).not.toContain("runFieldGuideUpdate(");
  });

  it("keeps Viewer Notes base-version mechanics byte-identical to the accepted VIEWER-LEARNING-1 base", () => {
    // viewerNotes.ts is intentionally superseded by VIEWER-NOTES-FIELD-GUIDE-SEPARATION-1.
    // Keep the independent base-version mechanics frozen instead of pinning the whole Reflection implementation.
    expect(aggregateHash(["src/aiCenter/baseVersion.ts"])).toBe("442f8507a98b004a616c3327209b7317e2c0e9f057d984565c2ddef77aaee9aa");
  });

  it.each([
    ["Monitor", ["src/monitor", "src/features/monitor", "src/resources/systemPrompts.ts"], "87097f8e0db0e4b4da63a382bcb5f73656a50535a854c12d8c5c09c8e33e3f47", true],
    // RV Lite 2026-12-14 includes both frozen 2026-08-09 resources. Keep all protocol files pinned.
    // CLEAN-EXPORTS-2 removed only duplicateCustomProtocol from src/protocols/custom.ts. Protocol resources are unchanged.
    ["protocols", ["src/protocols", "src/resources/protocolRegistry.ts", "src/resources/protocols"], "7a2c5e1e2df626c14dd437cb57c6784990f9db03957ca56d437cb2ddc697ab9b", false],
  ] as const)("keeps %s byte-identical to the accepted base after normalizing allowed S2 wiring", (_label, roots, expected, normalizeMonitorStreaming) => {
    expect(aggregateHash([...roots], normalizeMonitorStreaming)).toBe(expected);
  });

  it("allows intentional ORP1 Judge resource wiring without changing the Judge prompt or score-freeze contract", () => {
    const judge = source("src/judge/engine.ts");
    const prompt = source("src/judge/prompt.ts");
    expect(judge).toContain('operationKind: "judge"');
    expect(judge).toContain("recordFrozenJudgeResult");
    expect(prompt).toContain("JUDGE");
    expect(judge).not.toContain("field_guide_update");
    expect(judge).not.toContain("viewer_notes_reflection");
  });

  it("allows intentional E1 provider evolution while preserving retry, credential and continuation invariants", () => {
    const native = source("src/providers/native.ts");
    const executor = source("src/providers/requestExecutor.ts");
    const integration = source("src/providers/effectiveRequestEnvelope.ts");
    const retry = source("src/providers/retry.ts");
    const capability = source("src/providers/openRouterEndpointCapability.ts");

    expect(native).toContain('invoke<NativeChatResponse>("provider_chat"');
    expect(native).toContain('invoke<unknown>("provider_discover_model_endpoints"');
    expect(native).toContain("credentialId: config.credentialId");
    expect(native).not.toContain("credentialSecret");
    expect(executor).toContain("providerChatAttempt");
    expect(executor).toContain("structuredClone(message.continuationState)");
    expect(executor).toContain("resolveEffectiveRequestEnvelope");
    expect(integration).toContain("resolveOpenRouterRoutingDecision");
    expect(integration).toContain("resolveOperationResourceProfile");
    expect(retry).toContain("providerRetryAllowance");
    expect(retry).toContain("context length");
    expect(capability).toContain('"PROVEN_FIT" | "PROVEN_NO" | "UNKNOWN"');
    expect(capability).toContain("ROUTING_SAFETY_MARGIN_RATIO = 0.25");
  });
});
