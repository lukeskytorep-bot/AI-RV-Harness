import { assertSessionTargetCodeBinding, captureSessionTargetCodeContract, validateSessionTargetCodeContract } from "./targetCodeContract";
import { assertTargetCodeAbsent, resolveTargetCodeMode, type TargetCodeMode } from "../domain/targetCodeMode";
import { freezeTelepathicTargetCode, restoreTelepathicTargetCode, telepathicTargetCodePolicy } from "./telepathicTargetCode";
import { getTelepathicProtocol } from "../resources/protocolRegistry";
import { newRunGenerationSettings } from "../providers/customCompatibility";
import { withAutomaticWorkflow, withRvWorkflow } from "../application/workflowOwnership";
import { monitorInterventionId } from "./monitorInterventions";
import { evaluateMonitor, isIncompleteMonitorResponse, type MonitorDecision } from "../monitor/engine";
import { MONITOR_PROMPT_VERSION } from "../monitor/prompt";
import { resolveGenerationSettings } from "../providers/capabilities";
import { createProviderChatExecutor, providerChatOnce } from "../providers/requestExecutor";
import type { StreamWorkflowContext } from "../providers/streamPresentation";
import type { GenerationSettings, ProviderChatResponse, ProviderConfig, ProviderMessage, ProviderModel, ProviderStreamEvent, ProviderUsage } from "../providers/types";
import type { TelepathicProtocolResource } from "../resources/protocolRegistry";
import {
  buildEffectiveTelepathicMonitorPrompt,
  lockedTelepathicMonitorExecution,
  lockedViewerIdentity,
  lockedViewerBaseVocabulary,
  LOCKED_IDENTITY_VERSION,
  LOCKED_BASE_VOCABULARY_VERSION,
  LOCKED_TELEPATHIC_MONITOR_EXECUTION_VERSION,
} from "../resources/systemPrompts";
import type { AppRepository } from "../storage/repository";
import { buildAutomaticTargetReveal, targetHasSupportedReveal, targetIsEligibleForProtocol } from "../targets/service";
import type { TargetRecord } from "../targets/types";
import type { InterfaceLanguage, ViewerSystemPromptSnapshot } from "../types";
import { APP_VERSION } from "../version";
import { sha256Text, type SessionProgress } from "./controller";
import { assertCapturedMonitorConnection, monitorConnectionIdentity } from "./monitorConnectionIdentity";
import { withEstimatedCost } from "./costGuard";
import { emptySessionRequestMetrics, recordProviderRequest, snapshotSessionMetrics, type SessionRequestMetrics } from "./metrics";
import { sanitizeRepetitiveOutput } from "./repetitionGuard";
import { callViewerWithOutputRecovery, viewerOutputAcceptedMetadata, viewerOutputAttemptMetadata, viewerDispatchOutcome, viewerFailureMetadata, VIEWER_OUTPUT_INITIAL_TOKENS, VIEWER_OUTPUT_POLICY_VERSION, VIEWER_OUTPUT_RECOVERY_TOKENS } from "./viewerOutputRecovery";
import { buildViewerStepId, resolveViewerResumeStart, viewerRequestFingerprintInput } from "./viewerResumeLedger";
import { createSessionCode } from "./sessionCode";
import {
  TELEPATHIC_CONTROLLER_PROMPT_ID,
  TELEPATHIC_CONTROLLER_PROMPT_VERSION,
  TELEPATHIC_STEP_MAPPING,
  telepathicFixedDeepeningPrompt,
  telepathicQuestionPrompt,
  telepathicStepPrompt,
} from "./telepathicControllerPrompts";
import type { RvSession, RvSessionState, SessionContinuationRouteSnapshot, SessionEventRecord, SessionSnapshot } from "./types";
import { politeRevealTransition, politeSessionGreeting } from "./courtesy";
import { viewerNotesSystemBlock } from "../aiCenter/viewerNotes";
import { createSessionStreamPreviewHandler, type SessionStreamPreview } from "./streamingPreview";
import { isStreamingRepetitionRunawayError, runWithStreamingRepetitionGuard } from "./streamingRepetitionGuard";
import type { ViewerNotesSessionSnapshot } from "../aiCenter/types";
import { ANTHROPIC_SANITIZED_TURN_AUTO_STOP_REASON, appendAssistantMessageWithContinuation, captureSessionContinuationRoute, hydrateSessionMessageContinuation, persistSessionAssistantResponse, requiresAnthropicContinuationStopAfterContentMutation, SessionContinuationError, validateFrozenSessionContinuationRoute, validateSessionContinuationBudget } from "./providerContinuation";

type TelepathicSessionRepository = Pick<
  AppRepository,
  | "createRvSession"
  | "updateRvSessionState"
  | "appendSessionEvent"
  | "listSessionEvents"
  | "updatePreRevealTranscript"
  | "saveSessionSnapshot"
  | "sealPreReveal"
  | "acceptReveal"
  | "recordTargetUsage"
  | "createMonitorRun"
  | "appendMonitorIntervention"
> & Partial<Pick<AppRepository, "appendSessionEventWithProviderState" | "getSessionSnapshot">>;

type TelepathicResumeRepository = TelepathicSessionRepository & Pick<AppRepository, "getSessionSnapshot" | "listSessionEvents" | "getSessionEventProviderState">;

export type TelepathicQuestionMode = "predefined" | "manual" | "monitor";

export interface TelepathicManualQuestionHandle {
  sessionId: string;
  ask(question: string): Promise<void>;
  finish(): void;
}

export interface AutomaticTelepathicRunInput {
  targetCodeMode?: TargetCodeMode;
  repository: TelepathicSessionRepository;
  workspaceId: string;
  profileId: string;
  aiIsBeDisplayName?: string;
  humanIsBeDisplayName?: string;
  providerConfig: ProviderConfig;
  model: ProviderModel;
  protocol: TelepathicProtocolResource;
  sessionLanguage: InterfaceLanguage;
  requestedSettings: GenerationSettings;
  rvSystemPrompt?: ViewerSystemPromptSnapshot;
  viewerNotes?: ViewerNotesSessionSnapshot;
  resumeSession?: RvSession;
  resumeContinuationRoute?: SessionContinuationRouteSnapshot;
  automaticTarget?: TargetRecord;
  step8Questions: {
    mode: TelepathicQuestionMode;
    questions?: string[];
  };
  monitor?: {
    providerConfig: ProviderConfig;
    model: ProviderModel;
    editablePrompt?: string;
    effectivePrompt?: string;
    selectionProfileId?: string;
    selectionProfileName?: string;
  };
  signal?: AbortSignal;
  maxRetries?: number;
  requestTimeoutMs?: number;
  streamWorkflowContext?: StreamWorkflowContext;
  onStreamPreview?: (preview: SessionStreamPreview | null) => void;
  sessionCodePrefix?: string;
  chat?: (input: {
    config: ProviderConfig;
    modelId: string;
    messages: ProviderMessage[];
    settings: ReturnType<typeof resolveGenerationSettings>;
    timeoutMs?: number;
    signal?: AbortSignal;
    onStreamEvent?: (event: ProviderStreamEvent) => void;
  }) => Promise<ProviderChatResponse>;
  onManualQuestionStage?: (handle: TelepathicManualQuestionHandle | null) => void;
  onProgress?: (progress: SessionProgress) => void;
}

export interface AutomaticTelepathicRunResult {
  sessionId: string;
  sessionCode: string;
  state: "AwaitingReveal" | "Revealed" | "Interrupted";
  transcript: string;
  stopReason?: string;
}

export type TelepathicManualRecoveryState = "questions" | "step9" | "seal";

export interface ResumeTelepathicManualStageInput {
  repository: TelepathicResumeRepository;
  session: RvSession;
  providerConfig: ProviderConfig;
  model: ProviderModel;
  automaticTarget?: TargetRecord;
  signal?: AbortSignal;
  maxRetries?: number;
  requestTimeoutMs?: number;
  streamWorkflowContext?: StreamWorkflowContext;
  onStreamPreview?: (preview: SessionStreamPreview | null) => void;
  chat?: AutomaticTelepathicRunInput["chat"];
  onManualQuestionStage: (handle: TelepathicManualQuestionHandle | null) => void;
  onProgress?: (progress: SessionProgress) => void;
}

class TelepathicRunStop extends Error {}

async function runAutomaticTelepathicSessionOwned(input: AutomaticTelepathicRunInput): Promise<AutomaticTelepathicRunResult> {
  validate(input);
  const effectiveSettings = resolveGenerationSettings(input.model.capabilities, input.requestedSettings, { provider: input.model.provider });
  if (effectiveSettings.omitted.length) throw new Error(`Unsupported generation settings: ${effectiveSettings.omitted.join(", ")}`);
  const continuationRoute = input.resumeSession ? input.resumeContinuationRoute : captureSessionContinuationRoute(input.providerConfig, input.model);

  const sessionId = input.resumeSession?.id ?? `session_${crypto.randomUUID()}`;
  const sessionCode = input.resumeSession?.sessionCode ?? createSessionCode(input.sessionCodePrefix);
  const storedSnapshot = input.resumeSession && input.repository.getSessionSnapshot ? await input.repository.getSessionSnapshot(sessionId) : null;
  if (storedSnapshot) {
    await validateSessionTargetCodeContract(storedSnapshot);
    assertSessionTargetCodeBinding(storedSnapshot, { id: sessionId, sessionCode });
  }
  if (input.resumeSession && !storedSnapshot) throw new Error("Telepathic Resume requires a saved Session Snapshot.");
  if (input.resumeSession && storedSnapshot?.monitor && !input.monitor) throw new Error("The captured Telepathic Monitor route is unavailable; Resume cannot skip the saved Monitor.");
  if (input.resumeSession && !storedSnapshot?.monitor && input.monitor) throw new Error("Resume cannot add a Monitor absent from the saved Session Snapshot.");
  if (storedSnapshot?.monitor && input.monitor) {
    await assertCapturedMonitorConnection(storedSnapshot.monitor, input.monitor.providerConfig, input.monitor.model);
  }
  const frozenCode = storedSnapshot && input.resumeSession ? await restoreTelepathicTargetCode(storedSnapshot, input.resumeSession) : undefined;
  if (input.resumeSession && input.targetCodeMode !== undefined && !frozenCode) throw new Error("Telepathic target-code Resume requires its saved policy.");
  const profilePolicy = frozenCode?.policy ?? (!input.resumeSession && input.targetCodeMode !== undefined ? telepathicTargetCodePolicy(resolveTargetCodeMode(input.targetCodeMode)) : undefined);
  if (profilePolicy) {
    const approved = getTelepathicProtocol(input.sessionLanguage);
    if (input.protocol.id !== approved.id || input.protocol.version !== approved.version || input.protocol.language !== approved.language || input.protocol.contentSha256 !== approved.contentSha256 || input.protocol.content !== approved.content) throw new Error("Telepathic profile target-code protocol drift.");
    if (storedSnapshot && (storedSnapshot.protocol.version !== approved.version || storedSnapshot.protocol.contentSha256 !== approved.contentSha256 || storedSnapshot.protocol.fullContent !== approved.content || storedSnapshot.sessionLanguage !== input.sessionLanguage)) throw new Error("Frozen Telepathic protocol or session mismatch.");
  }
  const telepathicProfileTargetCode = frozenCode ?? (profilePolicy ? await freezeTelepathicTargetCode(input.sessionLanguage, sessionCode, profilePolicy) : undefined);
  const viewerCodeMode = profilePolicy?.mode ?? "with_code";
  const maxRetries = Math.max(0, Math.min(input.maxRetries ?? 2, 5));
  let activeViewerAttemptId: string | undefined;
  let activeViewerManualRetry = false;
  const chat = createProviderChatExecutor({ configuredRetries: () => activeViewerManualRetry ? 0 : maxRetries, operationId: "session.telepathic", operationKind: "rv_session_viewer", streamWorkflowContext: input.streamWorkflowContext ?? "rv_session", attempt: input.chat, onAttemptFailure: (cause, context) => input.repository.appendSessionEvent(sessionId, { eventType: "PROVIDER_ATTEMPT_FAILED", role: "controller", content: cause.message, metadata: { operationId: context.operationId, logicalRequestId: context.logicalRequestId, physicalAttempt: context.physicalAttempt, errorCode: cause.details.code, ...(activeViewerAttemptId ? { attemptId: activeViewerAttemptId } : {}), ...viewerFailureMetadata(cause) } }) });
  const rawChat = (request: Parameters<typeof chat>[0]) => providerChatOnce(request, input.chat);
  const messages: ProviderMessage[] = [
    { role: "system", content: input.protocol.content },
    ...(input.rvSystemPrompt?.content.trim() ? [{ role: "system" as const, content: input.rvSystemPrompt.content.trim() }] : []),
    ...(viewerNotesSystemBlock(input.viewerNotes, input.sessionLanguage) ? [{ role: "system" as const, content: viewerNotesSystemBlock(input.viewerNotes, input.sessionLanguage)! }] : []),
  ];
  const startedAtMs = Date.now();
  let metrics = emptySessionRequestMetrics();
  let transcript = "";
  const cleanQuestions = normalizeQuestions(input.step8Questions.questions);
  const effectiveMonitorPrompt = input.monitor
    ? input.monitor.effectivePrompt?.trim() || buildEffectiveTelepathicMonitorPrompt(input.sessionLanguage, input.monitor.editablePrompt)
    : undefined;

  await input.repository.createRvSession({
    id: sessionId,
    workspaceId: input.workspaceId,
    profileId: input.profileId,
    sessionCode,
    runType: input.monitor ? "automatic_monitor" : "automatic",
    targetId: input.automaticTarget?.id,
  });
  await input.repository.appendSessionEvent(sessionId, { eventType: "SESSION_CREATED", role: "controller", metadata: { sessionCode, protocolFamily: "telepathic" } });
  await input.repository.updateRvSessionState(sessionId, "Preflight");

  const monitorGenerationSettings = input.monitor ? (input.resumeSession
    ? (input.repository.getSessionSnapshot ? (await input.repository.getSessionSnapshot(input.resumeSession.id))?.monitor?.generationSettings : undefined) ?? {}
    : newRunGenerationSettings(input.monitor.providerConfig, {})) : undefined;
  const snapshot: SessionSnapshot = {
    schemaVersion: 4,
    sessionId,
    sessionCode,
    profileId: input.profileId,
    workspaceId: input.workspaceId,
    identities: {
      aiIsBeDisplayName: input.aiIsBeDisplayName?.trim() || "AI IS-BE",
      humanIsBeDisplayName: input.humanIsBeDisplayName?.trim() || "Human IS-BE",
    },
    providerConfigId: input.providerConfig.id,
    credentialId: input.providerConfig.credentialId,
    ...(input.providerConfig.credentialHint ? { credentialHint: input.providerConfig.credentialHint } : {}),
    provider: input.providerConfig.provider,
    modelId: input.model.modelId,
    modelRoute: input.model.route,
    ...(continuationRoute ? { continuationRoute } : {}),
    capabilitySnapshot: JSON.parse(JSON.stringify(input.model.capabilities)) as Record<string, unknown>,
    capabilityCapturedAt: input.model.capabilities.capturedAt,
    generationSettings: effectiveSettings,
    viewerOutputPolicy: { version: VIEWER_OUTPUT_POLICY_VERSION, initialTokens: VIEWER_OUTPUT_INITIAL_TOKENS, recoveryTokens: VIEWER_OUTPUT_RECOVERY_TOKENS, preserveConfiguredBudget: false },
    sessionLanguage: input.sessionLanguage,
    protocol: {
      id: input.protocol.id,
      version: input.protocol.version,
      language: input.protocol.language,
      contentSha256: input.protocol.contentSha256,
      fullContent: input.protocol.content,
    },
    controllerPrompt: { id: TELEPATHIC_CONTROLLER_PROMPT_ID, version: TELEPATHIC_CONTROLLER_PROMPT_VERSION, language: input.sessionLanguage },
    ...(telepathicProfileTargetCode ? { telepathicProfileTargetCode } : {}),
    telepathic: {
      controllerStepCount: 9,
      step8QuestionMode: input.step8Questions.mode,
      predefinedQuestions: cleanQuestions,
      fixedDeepeningAfterSteps: [3, 4, 5],
      stepMapping: TELEPATHIC_STEP_MAPPING.map((entry) => ({ controllerStep: entry.controllerStep, protocolSections: [...entry.protocolSections] })),
      targetKind: input.automaticTarget ? "telepathic" : "external",
    },
    ...(input.monitor ? {
      monitor: {
        generationSettings: monitorGenerationSettings,
        providerConfigId: input.monitor.providerConfig.id,
        provider: input.monitor.providerConfig.provider,
        modelId: input.monitor.model.modelId,
        modelRoute: input.monitor.model.route,
        ...(!storedSnapshot?.monitor ? { connectionIdentitySha256: await monitorConnectionIdentity(input.monitor.providerConfig) }
          : storedSnapshot.monitor.connectionIdentitySha256 ? { connectionIdentitySha256: storedSnapshot.monitor.connectionIdentitySha256 } : {}),
        ...(input.resumeSession && storedSnapshot?.monitor?.selectionProfileId
          ? { selectionProfileId: storedSnapshot.monitor.selectionProfileId, selectionProfileName: storedSnapshot.monitor.selectionProfileName }
          : input.monitor.selectionProfileId ? { selectionProfileId: input.monitor.selectionProfileId, selectionProfileName: input.monitor.selectionProfileName } : {}),
        promptVersion: MONITOR_PROMPT_VERSION,
        libraryVersion: "telepathic-natural-language-v1",
        maxInterventions: 5,
        effectivePrompt: effectiveMonitorPrompt,
        effectivePromptSha256: await sha256Text(effectiveMonitorPrompt!),
        lockedBlocks: [
          { id: "locked-telepathic-monitor-execution", version: LOCKED_TELEPATHIC_MONITOR_EXECUTION_VERSION, contentSha256: await sha256Text(lockedTelepathicMonitorExecution(input.sessionLanguage)), fullContent: lockedTelepathicMonitorExecution(input.sessionLanguage) },
        ],
      },
    } : {}),
    ...(input.rvSystemPrompt ? {
      rvSystemPrompt: {
        id: input.rvSystemPrompt.id,
        version: input.rvSystemPrompt.version,
        language: input.sessionLanguage,
        contentSha256: input.rvSystemPrompt.contentSha256,
        fullContent: input.rvSystemPrompt.content,
        lockedBlocks: [
          { id: "locked-viewer-identity", version: LOCKED_IDENTITY_VERSION, contentSha256: await sha256Text(lockedViewerIdentity(input.sessionLanguage)), fullContent: lockedViewerIdentity(input.sessionLanguage) },
          ...(input.rvSystemPrompt.baseVocabularyEnabled === false ? [] : [
            { id: "locked-viewer-base-vocabulary", version: LOCKED_BASE_VOCABULARY_VERSION, contentSha256: await sha256Text(lockedViewerBaseVocabulary(input.sessionLanguage)), fullContent: lockedViewerBaseVocabulary(input.sessionLanguage) },
          ]),
        ],
        ...(input.rvSystemPrompt.baseVocabularyEnabled === false ? { baseVocabularyEnabled: false as const } : {}),
        ...(input.rvSystemPrompt.fieldGuide ? { fieldGuide: input.rvSystemPrompt.fieldGuide } : {}),
      },
    } : {}),
    ...(input.viewerNotes ? { viewerNotes: input.viewerNotes } : {}),
    revealSource: input.automaticTarget ? "automatic" : "external",
    ...(input.automaticTarget ? { targetId: input.automaticTarget.id } : {}),
    applicationVersion: APP_VERSION,
    createdAt: new Date().toISOString(),
  };
  if (!storedSnapshot) await captureSessionTargetCodeContract(snapshot);
  else if (storedSnapshot.targetCodeContract) {
    snapshot.schemaVersion = storedSnapshot.schemaVersion;
    snapshot.targetCodeContract = structuredClone(storedSnapshot.targetCodeContract);
    await validateSessionTargetCodeContract(snapshot);
  }
  await input.repository.saveSessionSnapshot(sessionId, snapshot, await sha256Text(JSON.stringify(snapshot)));
  await input.repository.appendSessionEvent(sessionId, { eventType: "PREFLIGHT_COMPLETE", role: "controller", metadata: { controllerSteps: 9, fixedDeepeningAfterSteps: [3, 4, 5], monitorAfterSteps: input.monitor ? [2, 3, 4, 5, 6, 7, 8] : [] } });
  notify(input, sessionId, sessionCode, "Preflight", transcript, undefined, metrics, startedAtMs);
  await input.repository.updateRvSessionState(sessionId, "BlindRunning");
  notify(input, sessionId, sessionCode, "BlindRunning", transcript, undefined, metrics, startedAtMs);

  const monitorRunId = input.monitor
    ? await input.repository.createMonitorRun({ sessionId, modelRoute: input.monitor.model.route, promptVersionId: `ai-monitor-telepathic:${MONITOR_PROMPT_VERSION}`, libraryVersion: "telepathic-natural-language-v1", maxInterventions: 5 })
    : null;

  const stopRun = async (reason: string): Promise<AutomaticTelepathicRunResult> => {
    input.onManualQuestionStage?.(null);
    await input.repository.updateRvSessionState(sessionId, "Interrupted");
    await input.repository.appendSessionEvent(sessionId, { eventType: "SESSION_STOPPED", role: "controller", content: reason, metadata: { metrics: snapshotSessionMetrics(metrics, startedAtMs) } });
    notify(input, sessionId, sessionCode, "Interrupted", transcript, undefined, metrics, startedAtMs, reason);
    return { sessionId, sessionCode, state: "Interrupted", transcript, stopReason: reason };
  };
  let pendingAnthropicSanitizedTurnStop = false;
  let deferredManualAnthropicSanitizedTurnStop = false;

  const viewerCall = async (prompt: string, metadata: Record<string, unknown>): Promise<ProviderChatResponse> => {
    if (input.signal?.aborted) throw new TelepathicRunStop("USER STOP");
    const stepId = buildViewerStepId("telepathic", metadata);
    try { assertTargetCodeAbsent(viewerCodeMode, sessionCode, [...messages, { role: "user", content: prompt }]); }
    catch (cause) { throw new TelepathicRunStop(cause instanceof Error ? cause.message : String(cause)); }
    messages.push({ role: "user", content: prompt });
    const fingerprint = viewerRequestFingerprintInput(messages);
    const requestSha256 = await sha256Text(profilePolicy ? JSON.stringify({ fingerprint, telepathicProfileTargetCode: profilePolicy }) : fingerprint);
    const durable = input.resumeSession ? await resolveViewerResumeStart({ repository: input.repository, sessionId, stepKey: stepId, requestSha256 }) : { startRecoveryLevel: 0 as const };
    const durableMetadata = { ...metadata, stepId, requestSha256, ...(durable.resumeAuthorizationId ? { resumeAuthorizationId: durable.resumeAuthorizationId } : {}) };
    await input.repository.appendSessionEvent(sessionId, { eventType: "CONTROLLER_STEP", role: "controller", content: prompt, metadata: { protocolFamily: "telepathic", ...metadata, stepId } });
    let response: ProviderChatResponse;
    let responseDurationMs = 0;
    let responseAcceptedMetadata: Record<string, unknown> = {};
    try {
      const recovered = await callViewerWithOutputRecovery({
        model: input.model, baseSettings: effectiveSettings, operationKind: "rv_session_viewer", messages: [...messages],
        startRecoveryLevel: durable.startRecoveryLevel, priorEffectiveMaxOutputTokens: durable.priorEffectiveMaxOutputTokens, priorIncompleteReason: durable.priorIncompleteReason, sessionLanguage: input.sessionLanguage,
        abortSignal: input.signal,
        call: async (settings, semanticAttempt, dispatchAttempt) => {
          assertTargetCodeAbsent(viewerCodeMode, sessionCode, messages);
          validateSessionContinuationBudget(messages);
          await input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_ATTEMPT_STARTED", role: "controller", metadata: { ...durableMetadata, ...dispatchAttempt } });
          activeViewerAttemptId = dispatchAttempt.attemptId;
        activeViewerManualRetry = Boolean(durable.resumeAuthorizationId);
          const requestStartedAt = Date.now();
          try {
            const phase = typeof metadata.step === "number" ? metadata.step : undefined;
            let next = await runWithStreamingRepetitionGuard({ parentSignal: input.signal, language: input.sessionLanguage, execute: (signal, internalOnStreamEvent) => chat({ config: input.providerConfig, modelId: input.model.modelId, messages: [...messages], settings, timeoutMs: input.requestTimeoutMs, signal, onStreamEvent: createSessionStreamPreviewHandler({ sessionId, role: "viewer", phase, source: typeof metadata.source === "string" ? metadata.source : undefined, emit: input.onStreamPreview }), internalOnStreamEvent }) });
            next = { ...next, usage: withEstimatedCost(next.usage, input.model) };
            const elapsed = Date.now() - requestStartedAt; responseDurationMs += elapsed; metrics = recordProviderRequest(metrics, next.usage, elapsed);
            activeViewerAttemptId = undefined;
          activeViewerManualRetry = false;
            return next;
          } catch (cause) {
           
            if (!input.signal?.aborted) metrics = recordProviderRequest(metrics, undefined, Date.now() - requestStartedAt);
            if (!isStreamingRepetitionRunawayError(cause)) {
              const dispatchOutcome = viewerDispatchOutcome(cause);
              if (dispatchOutcome === "not_dispatched") await input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_ATTEMPT_NOT_DISPATCHED", role: "controller", metadata: { ...durableMetadata, ...dispatchAttempt } });
              await input.repository.appendSessionEvent(sessionId, { eventType: "PROVIDER_ERROR", role: "controller", content: cause instanceof Error ? cause.message : String(cause), metadata: { ...durableMetadata, attemptId: dispatchAttempt.attemptId, semanticAttempt, dispatchOutcome, ...viewerFailureMetadata(cause), requestDurationMs: Date.now() - requestStartedAt } });
            }
            activeViewerAttemptId = undefined;
          activeViewerManualRetry = false;
            input.onStreamPreview?.(null);
            throw cause;
          }
        },
        onRecoveryBlocked: (reason) => input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_RECOVERY_BLOCKED", role: "controller", metadata: { ...durableMetadata, reason } }),
      onIncompleteAttempt: (attempt) => input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_INCOMPLETE", role: "assistant", content: attempt.content, metadata: { ...durableMetadata, ...viewerOutputAttemptMetadata(attempt) } }),
      });
      response = recovered.response;
      responseAcceptedMetadata = { stepId, ...viewerOutputAcceptedMetadata(recovered) };
    } catch (cause) {
      if (input.signal?.aborted) throw new TelepathicRunStop("USER STOP");
      const message = cause instanceof Error ? cause.message : String(cause);
      throw new TelepathicRunStop(`AUTO-STOP: Viewer step incomplete or provider failure${message ? ` — ${message}` : ""}`);
    }
    const raw = response.content;
    const sanitized = sanitizeRepetitiveOutput(raw, input.sessionLanguage);
    response = { ...response, content: sanitized.content };
    const stopAfterSanitizedAnthropicTurn = requiresAnthropicContinuationStopAfterContentMutation(continuationRoute, raw, response.content);
    if (sanitized.truncated) {
      const rawOutputSha256 = await sha256Text(raw);
      await input.repository.appendSessionEvent(sessionId, { eventType: "OUTPUT_TRUNCATED_LOOP", role: "controller", content: sanitized.finding?.fragment, metadata: { ...metadata, rule: sanitized.finding?.rule, originalLength: sanitized.originalLength, retainedLength: sanitized.retainedLength, rawOutputSha256 } });
      await input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_INCOMPLETE", role: "assistant", content: sanitized.content, metadata: { ...metadata, ...responseAcceptedMetadata, accepted: false, reason: "repetition_runaway", originalLength: sanitized.originalLength, retainedLength: sanitized.retainedLength, rawOutputSha256 } });
      throw new TelepathicRunStop("AUTO-STOP: Viewer output entered a clear repetition runaway; the partial result was not accepted.");
    }
    try {
      const persisted = await persistSessionAssistantResponse({ repository: input.repository, sessionId, response, providerConfig: input.providerConfig, model: input.model, route: stopAfterSanitizedAnthropicTurn ? undefined : continuationRoute, event: { eventType: "VIEWER_RESPONSE", role: "assistant", content: response.content, metadata: { ...metadata, ...responseAcceptedMetadata, finishReason: response.finishReason, actualModel: response.actualModel ?? "unavailable", actualProvider: response.actualProvider ?? "unknown", providerRequestId: response.providerRequestId ?? "unavailable", usage: response.usage, usageAccuracy: response.usage.totalTokens !== undefined ? "reported" : "unavailable", requestDurationMs: responseDurationMs, ...(stopAfterSanitizedAnthropicTurn ? { continuationState: { status: "suppressed", code: "signed_turn_content_modified" } } : {}) } } });
      appendAssistantMessageWithContinuation(messages, response.content, persisted.state);
      if (stopAfterSanitizedAnthropicTurn) pendingAnthropicSanitizedTurnStop = true;
    } catch (cause) {
      if (cause instanceof SessionContinuationError) throw new TelepathicRunStop(`AUTO-STOP: ${cause.message}`);
      throw cause;
    }
    input.onStreamPreview?.(null);
    return response;
  };

  const persist = async (nextTranscript: string, step: number, awaitingStep8Questions = false, questionCount?: number): Promise<void> => {
    transcript = nextTranscript;
    await input.repository.updatePreRevealTranscript(sessionId, transcript);
    notify(input, sessionId, sessionCode, "BlindRunning", transcript, step, metrics, startedAtMs, undefined, awaitingStep8Questions, questionCount);
    if (pendingAnthropicSanitizedTurnStop) {
      pendingAnthropicSanitizedTurnStop = false;
      throw new TelepathicRunStop(ANTHROPIC_SANITIZED_TURN_AUTO_STOP_REASON);
    }
  };

  const runQuestion = async (question: string, questionNumber: number, source: "operator" | "monitor", interventionId?: string): Promise<void> => {
    const prompt = telepathicQuestionPrompt(input.sessionLanguage, question, questionNumber);
    const response = await viewerCall(prompt, { step: 8, telepathicPhase: "T9", questionNumber, source, ...(interventionId ? { interventionId } : {}) });
    await persist(appendTelepathicQuestionTranscript(transcript, questionNumber, prompt, response.content, input.sessionLanguage, source), 8, input.step8Questions.mode === "manual", questionNumber);
  };

  const runMonitorCycle = async (step: number, forcedQuestions?: string[]): Promise<void> => {
    if (!input.monitor || !monitorRunId || step < 2 || step > 8) return;
    if (forcedQuestions) {
      for (let index = 0; index < Math.min(5, forcedQuestions.length); index += 1) {
        const command = forcedQuestions[index];
        const viewerStepId = buildViewerStepId("telepathic", { step, telepathicPhase: "T9", questionNumber: index + 1, source: "monitor" });
        const interventionId = monitorInterventionId(sessionId, viewerStepId);
        await input.repository.appendMonitorIntervention(monitorRunId, { decision: "INTERVENE", commandText: command, rationale: JSON.stringify({ step, exchangeNumber: index + 1, source: "operator_predefined_t9" }) });
        await input.repository.appendSessionEvent(sessionId, { eventType: "MONITOR_INTERVENTION", role: "controller", content: command, metadata: { step, exchangeNumber: index + 1, source: "operator_predefined_t9", interventionId, viewerStepId } });
        await runQuestion(command, index + 1, "monitor", interventionId);
      }
      return;
    }
    for (let exchangeNumber = 1; exchangeNumber <= 5; exchangeNumber += 1) {
      let decision: MonitorDecision | null = null;
      let monitorError = "";
      {
        const attempt = 0;
        try {
          decision = await evaluateMonitor({
              requestedSettings: monitorGenerationSettings,
          providerConfig: input.monitor.providerConfig,
          model: input.monitor.model,
          language: input.sessionLanguage,
          phase: step,
          blindTranscript: transcript,
          exchangeNumber,
          attempt,
          effectiveSystemPrompt: effectiveMonitorPrompt,
          packetOptions: { stageKind: "step", protocolName: "Telepathic Protocol v1.1", wholeSessionScope: step === 8 },
          requestTimeoutMs: input.requestTimeoutMs,
          maxRetries,
          signal: input.signal,
          streamWorkflowContext: input.streamWorkflowContext ?? "rv_session",
          onStreamEvent: createSessionStreamPreviewHandler({ sessionId, role: "monitor", phase: step, exchangeNumber, source: "live_monitor", emit: input.onStreamPreview }),
          onOutputRecovery: async (cause) => {
            await input.repository.appendSessionEvent(sessionId, { eventType: "MONITOR_PROVIDER_ERROR", role: "controller", content: cause.message, metadata: { step, exchangeNumber, attempt: 1, recovery: "output_budget" } });
          },
          onTransportAttemptFailure: async (cause, context) => {
            await input.repository.appendSessionEvent(sessionId, { eventType: "MONITOR_PROVIDER_ERROR", role: "controller", content: cause.message, metadata: { step, exchangeNumber, attempt: context.physicalAttempt, logicalRequestId: context.logicalRequestId, recovery: "transport" } });
          },
          chat: async (request) => {
            const requestStartedAt = Date.now();
            try {
              assertTargetCodeAbsent(viewerCodeMode, sessionCode, request.messages);
              const raw = await rawChat({ ...request, signal: input.signal });
              const response = { ...raw, usage: withEstimatedCost(raw.usage, input.monitor!.model) };
              const requestDurationMs = Date.now() - requestStartedAt;
              metrics = recordProviderRequest(metrics, response.usage, requestDurationMs);
              await input.repository.appendSessionEvent(sessionId, { eventType: "MONITOR_TELEMETRY", role: "controller", content: raw.content, metadata: { step, exchangeNumber, actualModel: response.actualModel ?? "unavailable", providerRequestId: response.providerRequestId ?? "unavailable", usage: response.usage, usageAccuracy: response.usage.totalTokens !== undefined ? "reported" : "unavailable", requestDurationMs, reasoningSource: raw.reasoningSource, reasoningCharacterCount: raw.reasoningContent?.length ?? 0, failed: isIncompleteMonitorResponse(raw) } });
              return response;
            } catch (cause) {
             
              metrics = recordProviderRequest(metrics, undefined, Date.now() - requestStartedAt);
              throw cause;
            }
          },
          });
          input.onStreamPreview?.(null);
        } catch (cause) {
          if (cause instanceof TelepathicRunStop) throw cause;
          if (input.signal?.aborted) throw new TelepathicRunStop("USER STOP");
          monitorError = cause instanceof Error ? cause.message : String(cause);
          await input.repository.appendSessionEvent(sessionId, { eventType: "MONITOR_PROVIDER_ERROR", role: "controller", content: monitorError, metadata: { step, exchangeNumber, attempt: attempt + 1 } });
          input.onStreamPreview?.(null);
        }
      }
      if (!decision) throw new TelepathicRunStop(`AUTO-STOP: Monitor provider failure — ${monitorError}`);
      await input.repository.appendSessionEvent(sessionId, { eventType: "MONITOR_DECISION", role: "monitor", content: decision.decision === "INTERVENE" ? decision.commandText : "CONTINUE_PROTOCOL", metadata: { step, exchangeNumber, decision: decision.decision } });
      if (decision.decision === "CONTINUE_PROTOCOL") {
        await input.repository.appendMonitorIntervention(monitorRunId, { decision: "CONTINUE_PROTOCOL", rationale: JSON.stringify({ step, exchangeNumber }) });
        break;
      }
      await input.repository.appendMonitorIntervention(monitorRunId, { decision: "INTERVENE", commandText: decision.commandText, rationale: JSON.stringify({ step, exchangeNumber, rawResponse: decision.rawResponse }) });
      const viewerStepId = buildViewerStepId("telepathic", { step, exchangeNumber, source: "monitor_intervention" });
      const interventionId = monitorInterventionId(sessionId, viewerStepId);
      await input.repository.appendSessionEvent(sessionId, { eventType: "MONITOR_INTERVENTION", role: "controller", content: decision.commandText, metadata: { step, exchangeNumber, rawResponse: decision.rawResponse, interventionId, viewerStepId } });
      const viewerPrompt = step === 8 ? telepathicQuestionPrompt(input.sessionLanguage, decision.commandText, exchangeNumber) : decision.commandText;
      const response = await viewerCall(viewerPrompt, { step, exchangeNumber, source: "monitor_intervention", interventionId, ...(step === 8 ? { telepathicPhase: "T9" } : {}) });
      await persist(appendTelepathicMonitorTranscript(transcript, step, decision.commandText, response.content, input.sessionLanguage), step);
    }
  };

  try {
    for (let step = 1; step <= 9; step += 1) {
      const stepPrompt = telepathicProfileTargetCode?.renderedPrompts[step - 1].content ?? telepathicStepPrompt(input.sessionLanguage, step, sessionCode);
      const prompt = step === 1 ? `${politeSessionGreeting(input.sessionLanguage, input.aiIsBeDisplayName)}\n\n${stepPrompt}` : stepPrompt;
      notify(input, sessionId, sessionCode, "BlindRunning", transcript, step, metrics, startedAtMs);
      const response = await viewerCall(prompt, { step, telepathicPhase: step === 1 ? "T0-T1" : step === 2 ? "T2" : step === 9 ? "T10" : `T${step}` });
      await persist(appendTelepathicStepTranscript(transcript, step, prompt, response.content, input.sessionLanguage), step);

      if (step === 3 || step === 4 || step === 5) {
        const deepeningPrompt = telepathicFixedDeepeningPrompt(input.sessionLanguage, step);
        const deepening = await viewerCall(deepeningPrompt, { step, source: "mandatory_fixed_deepening" });
        await persist(appendTelepathicFixedDeepeningTranscript(transcript, step, deepeningPrompt, deepening.content, input.sessionLanguage), step);
      }

      if (input.monitor && step >= 2 && step <= 8) {
        await runMonitorCycle(step, step === 8 && input.step8Questions.mode === "predefined" ? cleanQuestions : undefined);
      } else if (!input.monitor && step === 8) {
        if (input.step8Questions.mode === "predefined") {
          for (let index = 0; index < cleanQuestions.length; index += 1) await runQuestion(cleanQuestions[index], index + 1, "operator");
        } else if (input.step8Questions.mode === "manual") {
          let finished = false;
          let resolveFinished!: () => void;
          const waiting = new Promise<void>((resolve) => { resolveFinished = resolve; });
          let inFlight = false;
          let finishRequested = false;
          let questionCount = 0;
          const finish = () => {
            if (finished) return;
            if (inFlight) { finishRequested = true; return; }
            finished = true;
            resolveFinished();
          };
          const handle: TelepathicManualQuestionHandle = {
            sessionId,
            ask: async (question) => {
              if (finished) throw new Error("The Step 8 question stage is already closed.");
              if (inFlight) throw new Error("Wait for the current answer before asking another question.");
              inFlight = true;
              try {
                assertTargetCodeAbsent(viewerCodeMode, sessionCode, [...messages, { role: "user", content: question }]);
                questionCount += 1;
                await runQuestion(question, questionCount, "operator");
              } catch (cause) {
                if (cause instanceof TelepathicRunStop && cause.message === ANTHROPIC_SANITIZED_TURN_AUTO_STOP_REASON) {
                  deferredManualAnthropicSanitizedTurnStop = true;
                  finishRequested = true;
                }
                throw cause;
              } finally {
                inFlight = false;
                if (finishRequested) finish();
              }
            },
            finish,
          };
          notify(input, sessionId, sessionCode, "BlindRunning", transcript, 8, metrics, startedAtMs, undefined, true, 0);
          await input.repository.appendSessionEvent(sessionId, { eventType: "TELEPATHIC_QUESTIONS_AWAITING_OPERATOR", role: "controller", metadata: { step: 8 } });
          input.onManualQuestionStage?.(handle);
          const abort = () => finish();
          input.signal?.addEventListener("abort", abort, { once: true });
          await waiting;
          input.signal?.removeEventListener("abort", abort);
          input.onManualQuestionStage?.(null);
          if (deferredManualAnthropicSanitizedTurnStop) throw new TelepathicRunStop(ANTHROPIC_SANITIZED_TURN_AUTO_STOP_REASON);
          if (input.signal?.aborted) throw new TelepathicRunStop("USER STOP");
          await input.repository.appendSessionEvent(sessionId, { eventType: "TELEPATHIC_QUESTIONS_COMPLETED", role: "controller", metadata: { step: 8, questionCount } });
          notify(input, sessionId, sessionCode, "BlindRunning", transcript, 8, metrics, startedAtMs, undefined, false, questionCount);
        }
      }
    }
  } catch (cause) {
    if (cause instanceof TelepathicRunStop) return stopRun(cause.message);
    throw cause;
  }

  if (input.signal?.aborted) return stopRun("USER STOP");
  const transcriptHash = await sha256Text(transcript);
  await input.repository.sealPreReveal(sessionId, transcript, transcriptHash);
  await input.repository.appendSessionEvent(sessionId, { eventType: "PRE_REVEAL_SEALED", role: "controller", metadata: { sha256: transcriptHash, metrics: snapshotSessionMetrics(metrics, startedAtMs) } });
  notify(input, sessionId, sessionCode, "AwaitingReveal", transcript, undefined, metrics, startedAtMs);
  if (input.signal?.aborted) return stopRun("USER STOP");
  if (!input.automaticTarget) return { sessionId, sessionCode, state: "AwaitingReveal", transcript };

  await input.repository.appendSessionEvent(sessionId, { eventType: "REVEAL_TRANSITION", role: "controller", content: politeRevealTransition(input.sessionLanguage) });
  const reveal = await buildAutomaticTargetReveal(input.automaticTarget, input.sessionLanguage);
  await input.repository.acceptReveal(sessionId, reveal);
  await input.repository.recordTargetUsage({ targetId: input.automaticTarget.id, profileId: input.profileId, sessionId });
  await input.repository.appendSessionEvent(sessionId, { eventType: "REVEAL_ACCEPTED", role: "controller", metadata: { source: "automatic_target", targetId: input.automaticTarget.id } });
  notify(input, sessionId, sessionCode, "Revealed", transcript, undefined, metrics, startedAtMs);
  return { sessionId, sessionCode, state: "Revealed", transcript };
}

export function telepathicManualRecoveryState(events: SessionEventRecord[]): TelepathicManualRecoveryState | null {
  const waitingSequence = Math.max(0, ...events.filter((event) => event.eventType === "TELEPATHIC_QUESTIONS_AWAITING_OPERATOR").map((event) => event.sequenceNumber));
  if (!waitingSequence || events.some((event) => event.sequenceNumber > waitingSequence && event.eventType === "PRE_REVEAL_SEALED")) return null;
  const step9Response = events.some((event) => event.sequenceNumber > waitingSequence
    && event.eventType === "VIEWER_RESPONSE"
    && event.metadata?.step === 9);
  if (step9Response) return "seal";
  const questionsCompleted = events.some((event) => event.sequenceNumber > waitingSequence && event.eventType === "TELEPATHIC_QUESTIONS_COMPLETED");
  return questionsCompleted ? "step9" : "questions";
}

async function resumeTelepathicManualQuestionStageOwned(input: ResumeTelepathicManualStageInput): Promise<AutomaticTelepathicRunResult> {
  const snapshot = await input.repository.getSessionSnapshot(input.session.id);
  if (!snapshot?.telepathic || snapshot.protocol.id !== "telepathic-protocol" || snapshot.telepathic.step8QuestionMode !== "manual" || snapshot.monitor) {
    throw new Error("This session is not a resumable manual Step 8 Telepathic Protocol session.");
  }
  const frozenCode = await restoreTelepathicTargetCode(snapshot, input.session);
  const profilePolicy = frozenCode?.policy;
  if (profilePolicy) {
    const approved = getTelepathicProtocol(snapshot.sessionLanguage);
    if (snapshot.protocol.version !== approved.version || snapshot.protocol.contentSha256 !== approved.contentSha256 || snapshot.protocol.fullContent !== approved.content || snapshot.protocol.language !== approved.language) throw new Error("Frozen Telepathic protocol or session mismatch.");
  }
  const viewerCodeMode = profilePolicy?.mode ?? "with_code";
  const sessionCode = input.session.sessionCode;
  if (input.session.state !== "BlindRunning" && input.session.state !== "Preflight") throw new Error("Only an incomplete blind telepathic session can be resumed.");
  if (snapshot.providerConfigId !== input.providerConfig.id || snapshot.provider !== input.providerConfig.provider) throw new Error("The captured Viewer provider is unavailable or has changed.");
  if (snapshot.modelId !== input.model.modelId || snapshot.modelRoute !== input.model.route) throw new Error("The captured Viewer model route is unavailable or has changed.");
  if (snapshot.revealSource === "automatic" && (!input.automaticTarget || input.automaticTarget.id !== snapshot.targetId)) throw new Error("The captured telepathic target is unavailable.");
  if (input.automaticTarget && !targetIsEligibleForProtocol(input.automaticTarget, "telepathic")) throw new Error("The captured target is not classified as telepathic.");

  const events = await input.repository.listSessionEvents(input.session.id);
  validateFrozenSessionContinuationRoute(snapshot, input.providerConfig, input.model);
  const recoveryState = telepathicManualRecoveryState(events);
  if (!recoveryState) throw new Error("No durable Step 8 telepathic recovery checkpoint was found.");

  const maxRetries = Math.max(0, Math.min(input.maxRetries ?? 2, 5));
  let activeResumeViewerAttemptId: string | undefined;
  let activeViewerManualRetry = false;
  const chat = createProviderChatExecutor({ configuredRetries: () => activeViewerManualRetry ? 0 : maxRetries, operationId: "session.telepathic-resume", operationKind: "rv_session_viewer", streamWorkflowContext: input.streamWorkflowContext ?? "rv_session", attempt: input.chat, onAttemptFailure: (cause, context) => input.repository.appendSessionEvent(input.session.id, { eventType: "PROVIDER_ATTEMPT_FAILED", role: "controller", content: cause.message, metadata: { operationId: context.operationId, logicalRequestId: context.logicalRequestId, physicalAttempt: context.physicalAttempt, errorCode: cause.details.code, ...(activeResumeViewerAttemptId ? { attemptId: activeResumeViewerAttemptId } : {}), ...viewerFailureMetadata(cause), resumed: true } }) });
  const messages = await rebuildViewerMessages(input.repository, snapshot, events, input.providerConfig, input.model);
  assertTargetCodeAbsent(viewerCodeMode, sessionCode, messages);
  const startedAtMs = Date.now();
  let metrics = rebuildViewerMetrics(events);
  let transcript = recoverTelepathicTranscript(input.session.preRevealTranscript, events, snapshot.sessionLanguage);
  let questionCount = Math.max(0, ...events
    .filter((event) => event.eventType === "VIEWER_RESPONSE" && event.metadata?.telepathicPhase === "T9")
    .map((event) => Number(event.metadata?.questionNumber ?? 0))
    .filter(Number.isFinite));

  const notifyResume = (state: RvSessionState, phase?: number, stopReason?: string, awaitingQuestions = false): void => {
    input.onProgress?.({
      sessionId: input.session.id,
      sessionCode: input.session.sessionCode,
      state,
      transcript,
      phase,
      ...(stopReason ? { stopReason } : {}),
      metrics: snapshotSessionMetrics(metrics, startedAtMs),
      ...(awaitingQuestions ? { awaitingStep8Questions: true } : {}),
      telepathicQuestionCount: questionCount,
    });
  };
  const stop = async (reason: string): Promise<AutomaticTelepathicRunResult> => {
    input.onManualQuestionStage(null);
    await input.repository.updateRvSessionState(input.session.id, "Interrupted");
    await input.repository.appendSessionEvent(input.session.id, { eventType: "SESSION_STOPPED", role: "controller", content: reason, metadata: { resumed: true, metrics: snapshotSessionMetrics(metrics, startedAtMs) } });
    notifyResume("Interrupted", undefined, reason);
    return { sessionId: input.session.id, sessionCode: input.session.sessionCode, state: "Interrupted", transcript, stopReason: reason };
  };
  let pendingAnthropicSanitizedTurnStop = false;
  let deferredManualAnthropicSanitizedTurnStop = false;
  const persist = async (nextTranscript: string, phase: number, awaitingQuestions = false): Promise<void> => {
    transcript = nextTranscript;
    await input.repository.updatePreRevealTranscript(input.session.id, transcript);
    notifyResume("BlindRunning", phase, undefined, awaitingQuestions);
    if (pendingAnthropicSanitizedTurnStop) {
      pendingAnthropicSanitizedTurnStop = false;
      throw new TelepathicRunStop(ANTHROPIC_SANITIZED_TURN_AUTO_STOP_REASON);
    }
  };
  const viewerCall = async (prompt: string, metadata: Record<string, unknown>): Promise<ProviderChatResponse> => {
    if (input.signal?.aborted) throw new TelepathicRunStop("USER STOP");
    const stepId = buildViewerStepId("telepathic", metadata);
    try { assertTargetCodeAbsent(viewerCodeMode, sessionCode, [...messages, { role: "user", content: prompt }]); }
    catch (cause) { throw new TelepathicRunStop(cause instanceof Error ? cause.message : String(cause)); }
    messages.push({ role: "user", content: prompt });
    const fingerprint = viewerRequestFingerprintInput(messages);
    const requestSha256 = await sha256Text(profilePolicy ? JSON.stringify({ fingerprint, telepathicProfileTargetCode: profilePolicy }) : fingerprint);
    const durable = await resolveViewerResumeStart({ repository: input.repository, sessionId: input.session.id, stepKey: stepId, requestSha256 });
    const durableMetadata = { ...metadata, stepId, requestSha256, ...(durable.resumeAuthorizationId ? { resumeAuthorizationId: durable.resumeAuthorizationId } : {}) };
    await input.repository.appendSessionEvent(input.session.id, { eventType: "CONTROLLER_STEP", role: "controller", content: prompt, metadata: { protocolFamily: "telepathic", resumed: true, ...metadata } });
    let response: ProviderChatResponse;
    let responseDurationMs = 0;
    let responseAcceptedMetadata: Record<string, unknown> = {};
    try {
      const recovered = await callViewerWithOutputRecovery({
        model: input.model, baseSettings: snapshot.generationSettings, operationKind: "rv_session_viewer", messages: [...messages],
        startRecoveryLevel: durable.startRecoveryLevel, priorEffectiveMaxOutputTokens: durable.priorEffectiveMaxOutputTokens, priorIncompleteReason: durable.priorIncompleteReason, sessionLanguage: snapshot.sessionLanguage,
        abortSignal: input.signal,
        call: async (settings, semanticAttempt, dispatchAttempt) => {
          assertTargetCodeAbsent(viewerCodeMode, sessionCode, messages);
          validateSessionContinuationBudget(messages);
          await input.repository.appendSessionEvent(input.session.id, { eventType: "VIEWER_OUTPUT_ATTEMPT_STARTED", role: "controller", metadata: { ...durableMetadata, ...dispatchAttempt, resumed: true } });
          activeResumeViewerAttemptId = dispatchAttempt.attemptId;
          activeViewerManualRetry = Boolean(durable.resumeAuthorizationId);
          const requestStartedAt = Date.now();
          try {
            const phase = typeof metadata.step === "number" ? metadata.step : undefined;
            let next = await runWithStreamingRepetitionGuard({ parentSignal: input.signal, language: snapshot.sessionLanguage, execute: (signal, internalOnStreamEvent) => chat({ config: input.providerConfig, modelId: input.model.modelId, messages: [...messages], settings, timeoutMs: input.requestTimeoutMs, signal, onStreamEvent: createSessionStreamPreviewHandler({ sessionId: input.session.id, role: "viewer", phase, source: typeof metadata.source === "string" ? metadata.source : "resume", emit: input.onStreamPreview }), internalOnStreamEvent }) });
            next = { ...next, usage: withEstimatedCost(next.usage, input.model) };
            const elapsed = Date.now() - requestStartedAt; responseDurationMs += elapsed; metrics = recordProviderRequest(metrics, next.usage, elapsed);
            activeResumeViewerAttemptId = undefined;
            activeViewerManualRetry = false;
            return next;
          } catch (cause) {
           
            if (!input.signal?.aborted) metrics = recordProviderRequest(metrics, undefined, Date.now() - requestStartedAt);
            if (!isStreamingRepetitionRunawayError(cause)) {
              const dispatchOutcome = viewerDispatchOutcome(cause);
              if (dispatchOutcome === "not_dispatched") await input.repository.appendSessionEvent(input.session.id, { eventType: "VIEWER_OUTPUT_ATTEMPT_NOT_DISPATCHED", role: "controller", metadata: { ...durableMetadata, ...dispatchAttempt, resumed: true } });
              await input.repository.appendSessionEvent(input.session.id, { eventType: "PROVIDER_ERROR", role: "controller", content: cause instanceof Error ? cause.message : String(cause), metadata: { ...durableMetadata, attemptId: dispatchAttempt.attemptId, resumed: true, semanticAttempt, dispatchOutcome, ...viewerFailureMetadata(cause), requestDurationMs: Date.now() - requestStartedAt } });
            }
            activeResumeViewerAttemptId = undefined;
            activeViewerManualRetry = false;
            input.onStreamPreview?.(null);
            throw cause;
          }
        },
        onRecoveryBlocked: (reason) => input.repository.appendSessionEvent(input.session.id, { eventType: "VIEWER_OUTPUT_RECOVERY_BLOCKED", role: "controller", metadata: { ...durableMetadata, reason } }),
      onIncompleteAttempt: (attempt) => input.repository.appendSessionEvent(input.session.id, { eventType: "VIEWER_OUTPUT_INCOMPLETE", role: "assistant", content: attempt.content, metadata: { ...durableMetadata, resumed: true, ...viewerOutputAttemptMetadata(attempt) } }),
      });
      response = recovered.response;
      responseAcceptedMetadata = { stepId, ...viewerOutputAcceptedMetadata(recovered) };
    } catch (cause) {
      if (input.signal?.aborted) throw new TelepathicRunStop("USER STOP");
      const message = cause instanceof Error ? cause.message : String(cause);
      throw new TelepathicRunStop(`AUTO-STOP: Viewer resumed step incomplete or provider failure${message ? ` — ${message}` : ""}`);
    }
    const raw = response.content;
    const sanitized = sanitizeRepetitiveOutput(raw, snapshot.sessionLanguage);
    response = { ...response, content: sanitized.content };
    const stopAfterSanitizedAnthropicTurn = requiresAnthropicContinuationStopAfterContentMutation(snapshot.continuationRoute, raw, response.content);
    if (sanitized.truncated) {
      const rawOutputSha256 = await sha256Text(raw);
      await input.repository.appendSessionEvent(input.session.id, { eventType: "OUTPUT_TRUNCATED_LOOP", role: "controller", content: sanitized.finding?.fragment, metadata: { ...metadata, resumed: true, rule: sanitized.finding?.rule, originalLength: sanitized.originalLength, retainedLength: sanitized.retainedLength, rawOutputSha256 } });
      await input.repository.appendSessionEvent(input.session.id, { eventType: "VIEWER_OUTPUT_INCOMPLETE", role: "assistant", content: sanitized.content, metadata: { ...metadata, resumed: true, ...responseAcceptedMetadata, accepted: false, reason: "repetition_runaway", originalLength: sanitized.originalLength, retainedLength: sanitized.retainedLength, rawOutputSha256 } });
      throw new TelepathicRunStop("AUTO-STOP: Viewer output entered a clear repetition runaway; the partial resumed result was not accepted.");
    }
    try {
      const persisted = await persistSessionAssistantResponse({ repository: input.repository, sessionId: input.session.id, response, providerConfig: input.providerConfig, model: input.model, route: stopAfterSanitizedAnthropicTurn ? undefined : snapshot.continuationRoute, event: { eventType: "VIEWER_RESPONSE", role: "assistant", content: response.content, metadata: { ...metadata, resumed: true, ...responseAcceptedMetadata, finishReason: response.finishReason, actualModel: response.actualModel ?? "unavailable", actualProvider: response.actualProvider ?? "unknown", providerRequestId: response.providerRequestId ?? "unavailable", usage: response.usage, usageAccuracy: response.usage.totalTokens !== undefined ? "reported" : "unavailable", requestDurationMs: responseDurationMs, ...(stopAfterSanitizedAnthropicTurn ? { continuationState: { status: "suppressed", code: "signed_turn_content_modified" } } : {}) } } });
      appendAssistantMessageWithContinuation(messages, response.content, persisted.state);
      if (stopAfterSanitizedAnthropicTurn) pendingAnthropicSanitizedTurnStop = true;
    } catch (cause) {
      if (cause instanceof SessionContinuationError) throw new TelepathicRunStop(`AUTO-STOP: ${cause.message}`);
      throw cause;
    }
    input.onStreamPreview?.(null);
    return response;
  };
  const runQuestion = async (question: string): Promise<void> => {
    assertTargetCodeAbsent(viewerCodeMode, sessionCode, [...messages, { role: "user", content: question }]);
    questionCount += 1;
    const prompt = telepathicQuestionPrompt(snapshot.sessionLanguage, question, questionCount);
    const response = await viewerCall(prompt, { step: 8, telepathicPhase: "T9", questionNumber: questionCount, source: "operator" });
    await persist(appendTelepathicQuestionTranscript(transcript, questionCount, prompt, response.content, snapshot.sessionLanguage, "operator"), 8, true);
  };

  try {
    await input.repository.updateRvSessionState(input.session.id, "BlindRunning");
    await input.repository.appendSessionEvent(input.session.id, { eventType: "TELEPATHIC_SESSION_RESUMED", role: "controller", metadata: { recoveryState, questionCount } });
    await input.repository.updatePreRevealTranscript(input.session.id, transcript);

    if (recoveryState === "questions") {
      let finished = false;
      let inFlight = false;
      let finishRequested = false;
      let resolveFinished!: () => void;
      const waiting = new Promise<void>((resolve) => { resolveFinished = resolve; });
      const finish = () => {
        if (finished) return;
        if (inFlight) { finishRequested = true; return; }
        finished = true;
        resolveFinished();
      };
      const handle: TelepathicManualQuestionHandle = {
        sessionId: input.session.id,
        ask: async (question) => {
          if (finished) throw new Error("The Step 8 question stage is already closed.");
          if (inFlight) throw new Error("Wait for the current answer before asking another question.");
          inFlight = true;
          try {
            await runQuestion(question);
          } catch (cause) {
            if (cause instanceof TelepathicRunStop && cause.message === ANTHROPIC_SANITIZED_TURN_AUTO_STOP_REASON) {
              deferredManualAnthropicSanitizedTurnStop = true;
              finishRequested = true;
            }
            throw cause;
          } finally {
            inFlight = false;
            if (finishRequested) finish();
          }
        },
        finish,
      };
      notifyResume("BlindRunning", 8, undefined, true);
      input.onManualQuestionStage(handle);
      const abort = () => finish();
      input.signal?.addEventListener("abort", abort, { once: true });
      await waiting;
      input.signal?.removeEventListener("abort", abort);
      input.onManualQuestionStage(null);
      if (deferredManualAnthropicSanitizedTurnStop) throw new TelepathicRunStop(ANTHROPIC_SANITIZED_TURN_AUTO_STOP_REASON);
      if (input.signal?.aborted) throw new TelepathicRunStop("USER STOP");
      await input.repository.appendSessionEvent(input.session.id, { eventType: "TELEPATHIC_QUESTIONS_COMPLETED", role: "controller", metadata: { step: 8, questionCount, resumed: true } });
    }

    if (recoveryState !== "seal") {
      const step9Prompt = frozenCode?.renderedPrompts[8].content ?? telepathicStepPrompt(snapshot.sessionLanguage, 9, input.session.sessionCode);
      notifyResume("BlindRunning", 9);
      const step9Response = await viewerCall(step9Prompt, { step: 9, telepathicPhase: "T10" });
      await persist(appendTelepathicStepTranscript(transcript, 9, step9Prompt, step9Response.content, snapshot.sessionLanguage), 9);
    }
  } catch (cause) {
    if (cause instanceof TelepathicRunStop) return stop(cause.message);
    throw cause;
  }

  const transcriptHash = await sha256Text(transcript);
  await input.repository.sealPreReveal(input.session.id, transcript, transcriptHash);
  await input.repository.appendSessionEvent(input.session.id, { eventType: "PRE_REVEAL_SEALED", role: "controller", metadata: { sha256: transcriptHash, resumed: true, metrics: snapshotSessionMetrics(metrics, startedAtMs) } });
  notifyResume("AwaitingReveal");
  if (!input.automaticTarget) return { sessionId: input.session.id, sessionCode: input.session.sessionCode, state: "AwaitingReveal", transcript };
  await input.repository.appendSessionEvent(input.session.id, { eventType: "REVEAL_TRANSITION", role: "controller", content: politeRevealTransition(snapshot.sessionLanguage), metadata: { resumed: true } });
  const reveal = await buildAutomaticTargetReveal(input.automaticTarget, snapshot.sessionLanguage);
  await input.repository.acceptReveal(input.session.id, reveal);
  await input.repository.recordTargetUsage({ targetId: input.automaticTarget.id, profileId: input.session.profileId, sessionId: input.session.id });
  await input.repository.appendSessionEvent(input.session.id, { eventType: "REVEAL_ACCEPTED", role: "controller", metadata: { source: "automatic_target", targetId: input.automaticTarget.id, resumed: true } });
  notifyResume("Revealed");
  return { sessionId: input.session.id, sessionCode: input.session.sessionCode, state: "Revealed", transcript };
}

export function appendTelepathicStepTranscript(current: string, step: number, prompt: string, content: string, language: InterfaceLanguage): string {
  const phase = step === 1 ? "T0–T1" : step === 2 ? "T2" : step === 9 ? "T10" : `T${step}`;
  const block = language === "pl"
    ? `## Protokół Telepatyczny — Krok ${step} (${phase})\n\n### Dokładne polecenie kontrolera\n\n${prompt.trim()}\n\n### Odpowiedź Viewera\n\n${content.trim()}`
    : `## Telepathic Protocol — Step ${step} (${phase})\n\n### Exact controller instruction\n\n${prompt.trim()}\n\n### Viewer response\n\n${content.trim()}`;
  return current ? `${current}\n\n${block}` : block;
}

export function appendTelepathicFixedDeepeningTranscript(current: string, step: number, prompt: string, content: string, language: InterfaceLanguage): string {
  const block = language === "pl"
    ? `### Obowiązkowe pogłębienie Kroku ${step}\n\n#### Dokładne polecenie kontrolera\n\n${prompt.trim()}\n\n#### Odpowiedź Viewera\n\n${content.trim()}`
    : `### Mandatory deepening of Step ${step}\n\n#### Exact controller instruction\n\n${prompt.trim()}\n\n#### Viewer response\n\n${content.trim()}`;
  return current ? `${current}\n\n${block}` : block;
}

export function appendTelepathicQuestionTranscript(current: string, questionNumber: number, prompt: string, content: string, language: InterfaceLanguage, source: "operator" | "monitor"): string {
  const block = language === "pl"
    ? `### T9 — pytanie ${questionNumber} (${source === "monitor" ? "AI Monitor" : "operator"})\n\n#### Pytanie\n\n${prompt.trim()}\n\n#### Odpowiedź Viewera\n\n${content.trim()}`
    : `### T9 — Question ${questionNumber} (${source === "monitor" ? "AI Monitor" : "operator"})\n\n#### Question\n\n${prompt.trim()}\n\n#### Viewer response\n\n${content.trim()}`;
  return current ? `${current}\n\n${block}` : block;
}

export function appendTelepathicMonitorTranscript(current: string, step: number, command: string, content: string, language: InterfaceLanguage): string {
  const block = language === "pl"
    ? `### AI Monitor — pogłębienie po Kroku ${step}\n\n#### Dokładne polecenie Monitora\n\n${command.trim()}\n\n#### Odpowiedź Viewera\n\n${content.trim()}`
    : `### AI Monitor — deepening after Step ${step}\n\n#### Exact Monitor instruction\n\n${command.trim()}\n\n#### Viewer response\n\n${content.trim()}`;
  return current ? `${current}\n\n${block}` : block;
}

async function rebuildViewerMessages(
  repository: Pick<AppRepository, "getSessionEventProviderState">,
  snapshot: SessionSnapshot,
  events: SessionEventRecord[],
  providerConfig: ProviderConfig,
  model: ProviderModel,
): Promise<ProviderMessage[]> {
  const messages: ProviderMessage[] = [
    { role: "system", content: snapshot.protocol.fullContent },
    ...(snapshot.rvSystemPrompt?.fullContent.trim() ? [{ role: "system" as const, content: snapshot.rvSystemPrompt.fullContent.trim() }] : []),
    ...(viewerNotesSystemBlock(snapshot.viewerNotes, snapshot.sessionLanguage) ? [{ role: "system" as const, content: viewerNotesSystemBlock(snapshot.viewerNotes, snapshot.sessionLanguage)! }] : []),
  ];
  for (const event of [...events].sort((left, right) => left.sequenceNumber - right.sequenceNumber)) {
    if (event.eventType === "CONTROLLER_STEP" && event.content?.trim()) messages.push({ role: "user", content: event.content });
    if (event.eventType === "VIEWER_RESPONSE" && event.content?.trim()) {
      messages.push(await hydrateSessionMessageContinuation({ repository, snapshot, config: providerConfig, model, event, message: { role: "assistant", content: event.content } }));
    }
  }
  return messages;
}

function rebuildViewerMetrics(events: SessionEventRecord[]): SessionRequestMetrics {
  let metrics = emptySessionRequestMetrics();
  for (const event of events) {
    if (event.eventType !== "VIEWER_RESPONSE") continue;
    const usage = event.metadata?.usage;
    const duration = Number(event.metadata?.requestDurationMs ?? 0);
    metrics = recordProviderRequest(
      metrics,
      usage && typeof usage === "object" && !Array.isArray(usage) ? usage as ProviderUsage : undefined,
      Number.isFinite(duration) ? duration : 0,
    );
  }
  return metrics;
}

function recoverTelepathicTranscript(current: string, events: SessionEventRecord[], language: InterfaceLanguage): string {
  let transcript = current;
  const ordered = [...events].sort((left, right) => left.sequenceNumber - right.sequenceNumber);
  for (const response of ordered) {
    if (response.eventType !== "VIEWER_RESPONSE" || !response.content?.trim()) continue;
    if (response.metadata?.telepathicPhase === "T9") {
      const questionNumber = Number(response.metadata.questionNumber ?? 0);
      if (!Number.isInteger(questionNumber) || questionNumber < 1) continue;
      const marker = language === "pl" ? `T9 — pytanie ${questionNumber}` : `T9 — Question ${questionNumber}`;
      if (transcript.includes(marker)) continue;
      const prompt = [...ordered]
        .reverse()
        .find((event) => event.sequenceNumber < response.sequenceNumber
          && event.eventType === "CONTROLLER_STEP"
          && event.metadata?.telepathicPhase === "T9"
          && Number(event.metadata?.questionNumber ?? 0) === questionNumber
          && event.content?.trim());
      if (prompt?.content) transcript = appendTelepathicQuestionTranscript(transcript, questionNumber, prompt.content, response.content, language, "operator");
    }
    if (response.metadata?.step === 9) {
      const marker = language === "pl" ? "Protokół Telepatyczny — Krok 9" : "Telepathic Protocol — Step 9";
      if (transcript.includes(marker)) continue;
      const prompt = [...ordered].reverse().find((event) => event.sequenceNumber < response.sequenceNumber && event.eventType === "CONTROLLER_STEP" && event.metadata?.step === 9 && event.content?.trim());
      if (prompt?.content) transcript = appendTelepathicStepTranscript(transcript, 9, prompt.content, response.content, language);
    }
  }
  return transcript;
}

function normalizeQuestions(questions: string[] | undefined): string[] {
  return [...new Set((questions ?? []).map((question) => question.trim()).filter(Boolean))].slice(0, 20);
}

function validate(input: AutomaticTelepathicRunInput): void {
  if (input.protocol.id !== "telepathic-protocol" || input.protocol.controllerStepCount !== 9) throw new Error("Telepathic sessions require the approved nine-step bundled protocol.");
  if (input.protocol.language !== input.sessionLanguage) throw new Error("Telepathic Protocol language must match Session Language.");
  if (input.model.providerConfigId !== input.providerConfig.id || input.model.provider !== input.providerConfig.provider) throw new Error("Model/provider route mismatch.");
  if (input.monitor && (input.monitor.model.providerConfigId !== input.monitor.providerConfig.id || input.monitor.model.provider !== input.monitor.providerConfig.provider)) throw new Error("Monitor model/provider route mismatch.");
  if (input.monitor && input.step8Questions.mode === "manual") throw new Error("Manual Step 8 questions are available without AI Monitor; monitored sessions use predefined questions or Monitor-selected questions.");
  if (!input.monitor && input.step8Questions.mode === "monitor") throw new Error("Monitor-selected Step 8 questions require AI Monitor mode.");
  if (input.step8Questions.mode === "manual" && !input.onManualQuestionStage) throw new Error("Manual Step 8 questions require an operator question handler.");
  if (input.step8Questions.mode === "predefined" && normalizeQuestions(input.step8Questions.questions).length === 0) throw new Error("Enter at least one Step 8 tasking question.");
  if (input.monitor && normalizeQuestions(input.step8Questions.questions).length > 5) throw new Error("AI Monitor may ask no more than five predefined Step 8 questions.");
  if (input.automaticTarget && !targetHasSupportedReveal(input.automaticTarget)) throw new Error("Automatic target requires a supported reveal description or image.");
  if (input.automaticTarget && !targetIsEligibleForProtocol(input.automaticTarget, "telepathic")) throw new Error("Telepathic sessions require a telepathic user target or an external blind target.");
}

function notify(
  input: AutomaticTelepathicRunInput,
  sessionId: string,
  sessionCode: string,
  state: RvSessionState,
  transcript: string,
  phase: number | undefined,
  metrics: SessionRequestMetrics,
  startedAtMs: number,
  stopReason?: string,
  awaitingStep8Questions?: boolean,
  telepathicQuestionCount?: number,
): void {
  input.onProgress?.({
    sessionId,
    sessionCode,
    state,
    transcript,
    phase,
    stopReason,
    metrics: snapshotSessionMetrics(metrics, startedAtMs),
    ...(awaitingStep8Questions ? { awaitingStep8Questions: true } : {}),
    ...(telepathicQuestionCount !== undefined ? { telepathicQuestionCount } : {}),
  });
}

export const runAutomaticTelepathicSession = (input: Parameters<typeof runAutomaticTelepathicSessionOwned>[0]) => withAutomaticWorkflow(input, runAutomaticTelepathicSessionOwned);
export const resumeTelepathicManualQuestionStage = (input: Parameters<typeof resumeTelepathicManualQuestionStageOwned>[0]) => withRvWorkflow(input.repository as AppRepository,input.session.id,input.signal,(repository,signal)=>resumeTelepathicManualQuestionStageOwned({...input,repository,signal}));
