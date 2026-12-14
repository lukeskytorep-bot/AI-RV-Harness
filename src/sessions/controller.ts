import { assertSessionTargetCodeBinding, captureSessionTargetCodeContract, validateSessionTargetCodeContract } from "./targetCodeContract";
import { assertTargetCodeAbsent, resolveTargetCodeMode, type TargetCodeMode } from "../domain/targetCodeMode";
import { controllerVersionFor, assertRcpTargetCodePolicy, assertRcpTargetCodeSnapshotMatches, freezeRcpTargetCode, rcpTargetCodePolicy } from "./rcpTargetCode";
import { getFullRcp } from "../resources/protocolRegistry";
import { newRunGenerationSettings } from "../providers/customCompatibility";
import { withAutomaticWorkflow, withRvWorkflow } from "../application/workflowOwnership";
import type { FrozenAnalyticalOutputPolicy } from "../providers/outputRecovery";
import { focusResumeMetrics, prepareSessionFocus, focusSnapshotFields, focusFingerprint, startFocusPass, completeFocusPass } from "./sessionFocusLifecycle";
import { assertFocusPassesComplete, focusFeedbackIntroduction, focusTranscriptContent, focusPasses, focusMetadata, focusOpening, type SessionFocusPlan } from "./sessionFocus";
import { resolveGenerationSettings } from "../providers/capabilities";
import { sha256Text } from "../application/sha256";
import { assertCapturedMonitorConnection, monitorConnectionIdentity } from "./monitorConnectionIdentity";
import { createProviderChatExecutor, providerChatOnce } from "../providers/requestExecutor";
import type { OperationKind } from "../providers/operationResourceProfiles";
import { ProviderCallError } from "../providers/providerError";
import type { StreamWorkflowContext } from "../providers/streamPresentation";
import type { GenerationSettings, ProviderChatResponse, ProviderConfig, ProviderMessage, ProviderModel, ProviderStreamEvent } from "../providers/types";
import type { ProtocolResource } from "../resources/protocolRegistry";
import type { AppRepository } from "../storage/repository";
import type { InterfaceLanguage, ViewerSystemPromptSnapshot } from "../types";
import type { TargetRecord } from "../targets/types";
import { evaluateMonitor, isIncompleteMonitorResponse, type MonitorDecision } from "../monitor/engine";
import { MONITOR_PROMPT_VERSION } from "../monitor/prompt";
import { RCP_PREVIOUS_PROMPT_VERSION, RCP_CONTROLLER_PROMPT_ID, RCP_CONTROLLER_PROMPT_LEGACY_VERSION, RCP_CONTROLLER_PROMPT_VERSION, rcpPhasePrompt } from "./controllerPrompts";
import { emptySessionRequestMetrics, recordProviderRequest, snapshotSessionMetrics, type SessionRequestMetrics, type SessionRunMetrics } from "./metrics";
import type { RevealArtifactRecord, RevealInput, RvSession, RvSessionState, SessionContinuationRouteSnapshot, SessionSnapshot } from "./types";
import { buildAutomaticTargetReveal, targetHasSupportedReveal } from "../targets/service";
import { APP_VERSION } from "../version";
import { createSessionCode } from "./sessionCode";
import { withEstimatedCost } from "./costGuard";
import { sanitizeRepetitiveOutput } from "./repetitionGuard";
import { callViewerWithOutputRecovery, viewerOutputAcceptedMetadata, viewerOutputAttemptMetadata, viewerDispatchOutcome, viewerFailureMetadata, VIEWER_OUTPUT_INITIAL_TOKENS, VIEWER_OUTPUT_POLICY_VERSION, VIEWER_OUTPUT_RECOVERY_TOKENS } from "./viewerOutputRecovery";
import { buildViewerStepId, resolveViewerResumeStart, viewerRequestFingerprintInput } from "./viewerResumeLedger";
import type { SpecialTaskInput } from "./specialTask";
import { renderSpecialTask } from "./specialTask";
import { politeRevealTransition, politeSessionGreeting } from "./courtesy";
import {
  buildEffectiveMonitorPrompt,
  lockedMonitorExecution,
  lockedViewerIdentity,
  lockedViewerBaseVocabulary,
  LOCKED_IDENTITY_VERSION,
  LOCKED_BASE_VOCABULARY_VERSION,
  LOCKED_MONITOR_EXECUTION_VERSION,
  LOCKED_MONITOR_EXECUTION_LEGACY_VERSION,
} from "../resources/systemPrompts";
import { viewerNotesSystemBlock } from "../aiCenter/viewerNotes";
import { researchContextProviderMessages, researchContextSessionEvidence } from "../research/contextRuntime";
import { buildResearchContextRequestEvidence, RESEARCH_CONTEXT_REQUEST_EVIDENCE_EVENT } from "../research/contextRequestEvidence";
import type { ResearchFrozenContextComposition } from "../research/types";
import type { ViewerNotesSessionSnapshot } from "../aiCenter/types";
import { createSessionStreamPreviewHandler, type PublishedMonitorInstruction, type SessionStreamPreview } from "./streamingPreview";
import { isStreamingRepetitionRunawayError, runWithStreamingRepetitionGuard } from "./streamingRepetitionGuard";
import { ANTHROPIC_SANITIZED_TURN_AUTO_STOP_REASON, appendAssistantMessageWithContinuation, captureSessionContinuationRoute, persistSessionAssistantResponse, requiresAnthropicContinuationStopAfterContentMutation, SessionContinuationError, validateSessionContinuationBudget } from "./providerContinuation";

export { detectRepetitiveOutput } from "./repetitionGuard";

type SessionRepository = Pick<
  AppRepository,
  | "createRvSession"
  | "updateRvSessionState"
  | "appendSessionEvent"
  | "listSessionEvents"
  | "updatePreRevealTranscript"
  | "saveSessionSnapshot"
  | "sealPreReveal"
  | "acceptReveal"
  | "createMonitorRun"
  | "appendMonitorIntervention"
  | "recordTargetUsage"
> & Partial<Pick<AppRepository, "appendSessionEventWithProviderState" | "getSessionSnapshot" | "getRvSession">>;

export interface AutomaticRcpRunInput {
  targetCodeMode?: TargetCodeMode;
  /** Frozen ordinary-Research policy from Experiment Lock; never read live from Profile. */
  researchTargetCodePolicy?: import("./rcpTargetCode").RcpTargetCodePolicy;
  sessionFocus?: SessionFocusPlan;
  repository: SessionRepository;
  workspaceId: string;
  profileId: string;
  providerConfig: ProviderConfig;
  model: ProviderModel;
  protocol: ProtocolResource;
  sessionLanguage: InterfaceLanguage;
  requestedSettings: GenerationSettings;
  viewerOutputPolicy?: { version: 1; initialTokens: number; recoveryTokens: number; preserveConfiguredBudget: boolean };
  postRevealOutputPolicy?: FrozenAnalyticalOutputPolicy;
  signal?: AbortSignal;
  maxRetries?: number;
  requestTimeoutMs?: number;
  operationKind?: OperationKind;
  streamWorkflowContext?: StreamWorkflowContext;
  onStreamPreview?: (preview: SessionStreamPreview | null) => void;
  sessionCodePrefix?: string;
  automaticTarget?: TargetRecord;
  capturedAutomaticReveal?: RevealInput;
  researchProjectId?: string;
  aiIsBeDisplayName?: string;
  humanIsBeDisplayName?: string;
  specialTask?: SpecialTaskInput;
  rvSystemPrompt?: ViewerSystemPromptSnapshot;
  viewerNotes?: ViewerNotesSessionSnapshot;
  researchConditionInstruction?: ViewerSystemPromptSnapshot;
  researchContext?: ResearchFrozenContextComposition;
  resumeSession?: RvSession;
  sessionIdentity?: { id: string; sessionCode: string };
  initializationExistingSession?: RvSession;
  resumeContinuationRoute?: SessionContinuationRouteSnapshot;
  monitor?: {
    providerConfig: ProviderConfig;
    model: ProviderModel;
    maxInterventions?: number;
    editablePrompt?: string;
    effectivePrompt?: string;
    selectionProfileId?: string;
    selectionProfileName?: string;
  };
  chat?: (input: {
    config: ProviderConfig;
    modelId: string;
    messages: ProviderMessage[];
    settings: ReturnType<typeof resolveGenerationSettings>;
    timeoutMs?: number;
    signal?: AbortSignal;
    onStreamEvent?: (event: ProviderStreamEvent) => void;
  }) => Promise<ProviderChatResponse>;
  onSessionCreated?: (sessionId: string, sessionCode: string) => Promise<void>;
  onProgress?: (progress: SessionProgress) => void;
}

export interface SessionProgress {
  sessionId: string;
  sessionCode: string;
  state: RvSessionState;
  phase?: number;
  passIndex?: 1 | 2;
  passCount?: 1 | 2;
  stepCount?: number;
  transcript: string;
  stopReason?: string;
  metrics?: SessionRunMetrics;
  awaitingStep8Questions?: boolean;
  telepathicQuestionCount?: number;
  /** Accepted stream invocation published with this exact transcript revision. */
  publishedStreamInvocationId?: string;
  pendingMonitorInstruction?: PublishedMonitorInstruction;
}

export interface AutomaticRcpRunResult {
  sessionId: string;
  sessionCode: string;
  state: "AwaitingReveal" | "Revealed" | "Interrupted";
  transcript: string;
  stopReason?: string;
}

async function runAutomaticRcpSessionOwned(input: AutomaticRcpRunInput): Promise<AutomaticRcpRunResult> {
  const sessionFocus = await prepareSessionFocus(input);
  let currentPassIndex: 1 | 2 = 1;
  const originalProgress = input.onProgress;
  if (sessionFocus) {
    input = {
      ...input,
      onProgress: (p) => originalProgress?.({
        ...p,
        passIndex: currentPassIndex,
        passCount: sessionFocus.second ? 2 : 1,
        stepCount: 6,
      }),
    };
  }
  validateRunInput(input);
  const effectiveSettings = resolveGenerationSettings(input.model.capabilities, input.requestedSettings, { provider: input.model.provider });
  if (effectiveSettings.omitted.length) {
    throw new Error(`Unsupported generation settings: ${effectiveSettings.omitted.join(", ")}`);
  }
  const continuationRoute = input.resumeSession ? input.resumeContinuationRoute : captureSessionContinuationRoute(input.providerConfig, input.model);
  const automaticReveal = input.automaticTarget
    ? input.capturedAutomaticReveal ?? await buildAutomaticTargetReveal(input.automaticTarget, input.sessionLanguage)
    : undefined;

  const sessionId = input.resumeSession?.id ?? input.sessionIdentity?.id ?? input.initializationExistingSession?.id ?? `session_${crypto.randomUUID()}`;
  const sessionCode = input.resumeSession?.sessionCode ?? input.sessionIdentity?.sessionCode ?? input.initializationExistingSession?.sessionCode ?? createSessionCode(input.sessionCodePrefix);
  const existingSession = input.resumeSession ?? input.initializationExistingSession;
  const storedSnapshot = existingSession && input.repository.getSessionSnapshot ? await input.repository.getSessionSnapshot(sessionId) : null;
  if (storedSnapshot) {
    await validateSessionTargetCodeContract(storedSnapshot);
    assertSessionTargetCodeBinding(storedSnapshot, { id: sessionId, sessionCode });
  }
  if (input.resumeSession && !storedSnapshot) throw new Error("RCP Resume requires a saved Session Snapshot.");
  if (input.resumeSession && storedSnapshot?.monitor && !input.monitor) throw new Error("The captured RCP Monitor route is unavailable; Resume cannot skip the saved Monitor.");
  if (input.resumeSession && !storedSnapshot?.monitor && input.monitor) throw new Error("Resume cannot add a Monitor absent from the saved Session Snapshot.");
  if (storedSnapshot?.monitor && input.monitor) {
    await assertCapturedMonitorConnection(storedSnapshot.monitor, input.monitor.providerConfig, input.monitor.model);
  }
  const frozenCode = storedSnapshot?.rcpProfileTargetCode;
  const researchRun = Boolean(input.researchProjectId || input.operationKind === "research_viewer" || input.researchContext || input.researchConditionInstruction);
  const researchInitialization = input.operationKind === "research_viewer" && input.initializationExistingSession && !input.resumeSession && !storedSnapshot;
  if (researchInitialization && input.researchTargetCodePolicy !== undefined) {
    const row = input.initializationExistingSession!;
    const events = await input.repository.listSessionEvents(sessionId);
    if (row.id !== sessionId || row.sessionCode !== sessionCode || row.profileId !== input.profileId || row.workspaceId !== input.workspaceId || row.targetId !== input.automaticTarget?.id || row.researchProjectId !== input.researchProjectId || !["Draft", "Preflight"].includes(row.state) || row.preRevealTranscript || row.postRevealTranscript || row.preRevealSealedAt || events.some(event => event.eventType !== "SESSION_CREATED")) throw new Error("Research RCP target-code initialization cannot prove the existing session has never dispatched.");
  }
  if (input.targetCodeMode !== undefined && researchRun) throw new Error("Profile target-code mode cannot override Research.");
  if (input.researchTargetCodePolicy !== undefined && !researchRun) throw new Error("Frozen ordinary-Research target-code policy requires a Research run.");
  if (storedSnapshot?.profileTargetCode || storedSnapshot?.researchTargetCode || storedSnapshot?.telepathicProfileTargetCode) throw new Error("Conflicting frozen target-code policies for RCP.");
  if (existingSession && (input.targetCodeMode !== undefined || input.researchTargetCodePolicy !== undefined) && !frozenCode && !researchInitialization) throw new Error("RCP target-code Resume requires its saved policy.");
  if (input.researchTargetCodePolicy) assertRcpTargetCodePolicy(input.researchTargetCodePolicy);
  if (frozenCode && input.researchTargetCodePolicy) {
    const saved = frozenCode.policy;
    const locked = input.researchTargetCodePolicy;
    if (saved.mode !== locked.mode || saved.version !== locked.version || saved.templatesSha256 !== locked.templatesSha256) throw new Error("Research RCP target-code Resume policy drift from Experiment Lock.");
  }
  const profilePolicy = frozenCode?.policy ?? (input.researchTargetCodePolicy
    ? structuredClone(input.researchTargetCodePolicy)
    : (!existingSession && input.targetCodeMode !== undefined ? rcpTargetCodePolicy(resolveTargetCodeMode(input.targetCodeMode)) : undefined));
  if (profilePolicy) {
    const approved = getFullRcp(input.sessionLanguage);
    if (input.protocol.id !== approved.id || input.protocol.version !== approved.version || input.protocol.language !== approved.language || input.protocol.contentSha256 !== approved.contentSha256 || input.protocol.content !== approved.content) throw new Error("RCP profile target-code protocol drift.");
    if (frozenCode && (storedSnapshot?.protocol.id !== approved.id || storedSnapshot.protocol.version !== approved.version || storedSnapshot.protocol.contentSha256 !== approved.contentSha256 || storedSnapshot.sessionLanguage !== input.sessionLanguage || storedSnapshot.sessionCode !== sessionCode)) throw new Error("Frozen RCP protocol or session mismatch.");
  }
  const savedVersion = storedSnapshot?.controllerPrompt?.version;
  const rcpControllerVersion = profilePolicy ? controllerVersionFor(profilePolicy.version)
    : !input.resumeSession || savedVersion === RCP_CONTROLLER_PROMPT_VERSION ? RCP_CONTROLLER_PROMPT_VERSION
    : savedVersion === RCP_PREVIOUS_PROMPT_VERSION ? RCP_PREVIOUS_PROMPT_VERSION : RCP_CONTROLLER_PROMPT_LEGACY_VERSION;
  const monitorLastBlindPhase = input.resumeSession && storedSnapshot?.monitor?.lastBlindPhase !== 5 ? 6 : 5;
  const rcpProfileTargetCode = profilePolicy ? await freezeRcpTargetCode(input.sessionLanguage, sessionCode, profilePolicy) : undefined;
  if (frozenCode) assertRcpTargetCodeSnapshotMatches(frozenCode, rcpProfileTargetCode);
  const viewerCodeMode = profilePolicy?.mode ?? "with_code";
  const createdAt = new Date().toISOString();
  const startedAtMs = Date.now();
  let transcript = "";
  let metrics = await focusResumeMetrics(input.repository, input.resumeSession, sessionFocus);
  let currentState: RvSessionState = "Draft";
  const maxRetries = Math.max(0, Math.min(input.maxRetries ?? 2, 5));
  let activeViewerAttemptId: string | undefined;
  let activeViewerManualRetry = false;
  let activeResearchEvidence: {
    messages: ProviderMessage[];
    settings: Parameters<typeof buildResearchContextRequestEvidence>[1];
    metadata: Record<string, unknown>;
  } | undefined;
  let focusedPhysicalFailures=0;
  const chat = createProviderChatExecutor({
    configuredRetries: () => activeViewerManualRetry ? 0 : maxRetries,
    operationId: "session.rcp",
    operationKind: input.operationKind,
    streamWorkflowContext: input.streamWorkflowContext ?? "rv_session",
    attempt: input.chat,
    onAttemptStart: async (context) => {
      if (!input.researchContext || !activeResearchEvidence) return;
      const requestEvidence = await buildResearchContextRequestEvidence(activeResearchEvidence.messages, activeResearchEvidence.settings);
      try {
        await input.repository.appendSessionEvent(sessionId, {
          eventType: RESEARCH_CONTEXT_REQUEST_EVIDENCE_EVENT,
          role: "controller",
          content: JSON.stringify(requestEvidence, null, 2),
          metadata: {
            ...activeResearchEvidence.metadata,
            operationId: context.operationId,
            logicalRequestId: context.logicalRequestId,
            physicalAttempt: context.physicalAttempt,
            physicalAttemptId: `${context.logicalRequestId}:${context.physicalAttempt}`,
            compositionSha256: input.researchContext.compositionSha256,
            messagesSha256: requestEvidence.messagesSha256,
          },
        });
      } catch (cause) {
        throw new ProviderCallError({
          code: "configuration",
          message: `Research request evidence persistence failed before provider dispatch: ${cause instanceof Error ? cause.message : String(cause)}`,
          phase: "before_dispatch",
        }, { cause });
      }
    },
    onAttemptFailure: async (cause, context) => {
      if (sessionFocus) {
        focusedPhysicalFailures++;
        metrics = recordProviderRequest(metrics, undefined, 0);
      }
      return input.repository.appendSessionEvent(sessionId, {
        eventType: "PROVIDER_ATTEMPT_FAILED",
        role: "controller",
        content: cause.message,
        metadata: {
          operationId: context.operationId,
          logicalRequestId: context.logicalRequestId,
          physicalAttempt: context.physicalAttempt,
          errorCode: cause.details.code,
          ...(activeViewerAttemptId ? { attemptId: activeViewerAttemptId } : {}),
          ...viewerFailureMetadata(cause),
          billingStatus: ["response_body_read", "response_body_decode", "invalid_provider_json"].includes(cause.details.code)
            ? "unknown"
            : "not_reported",
        },
      });
    },
  });
  const rawChat = (request: Parameters<typeof chat>[0]) => providerChatOnce(request, input.chat);
  const maxMonitorInterventionsPerPhase = input.monitor ? 5 : 0;
  const effectiveMonitorPrompt = input.monitor ? (input.resumeSession && storedSnapshot?.monitor?.effectivePrompt?.trim()) || input.monitor.effectivePrompt?.trim() || buildEffectiveMonitorPrompt(input.sessionLanguage, input.monitor.editablePrompt, monitorLastBlindPhase === 5 ? LOCKED_MONITOR_EXECUTION_VERSION : LOCKED_MONITOR_EXECUTION_LEGACY_VERSION) : undefined;
  let monitorInterventionCount = 0;
  const messages: ProviderMessage[] = [
    { role: "system", content: input.protocol.content },
    ...(input.researchContext ? researchContextProviderMessages(input.researchContext) : [
      ...(input.rvSystemPrompt?.content.trim() ? [{ role: "system" as const, content: input.rvSystemPrompt.content.trim() }] : []),
      ...(viewerNotesSystemBlock(input.viewerNotes, input.sessionLanguage) ? [{ role: "system" as const, content: viewerNotesSystemBlock(input.viewerNotes, input.sessionLanguage)! }] : []),
      ...(input.researchConditionInstruction?.content.trim() ? [{ role: "system" as const, content: `[LOCKED RESEARCH CONDITION INSTRUCTION]\n${input.researchConditionInstruction.content.trim()}` }] : []),
    ]),
  ];
  let pendingMonitorInstruction: PublishedMonitorInstruction | undefined;
  const stop = (reason: string) => stopRun(input, sessionId, sessionCode, transcript, reason, metrics, startedAtMs, pendingMonitorInstruction);
  const runViewerCall = async (requestMessages: ProviderMessage[], metadata: Record<string, unknown>) => {
    assertTargetCodeAbsent(viewerCodeMode, sessionCode, requestMessages);
    let durationMs = 0;
    let streamInvocationId: string | undefined;
    metadata = {...metadata,...focusMetadata(sessionFocus, currentPassIndex)};
    const fingerprint = focusFingerprint(viewerRequestFingerprintInput(requestMessages),sessionFocus,currentPassIndex,effectiveSettings,input.providerConfig,input.model,input.sessionLanguage,input.protocol.contentSha256);
    const requestSha256 = await sha256Text(profilePolicy ? JSON.stringify({ fingerprint, rcpProfileTargetCode: profilePolicy }) : fingerprint);
    const stepId = buildViewerStepId("rcp", metadata);
    const durable = input.resumeSession ? await resolveViewerResumeStart({ repository: input.repository, sessionId, stepKey: stepId, requestSha256 }) : { startRecoveryLevel: 0 as const };
    const durableMetadata = { ...metadata, stepId, requestSha256, ...(durable.resumeAuthorizationId ? { resumeAuthorizationId: durable.resumeAuthorizationId } : {}) };
    const result = await callViewerWithOutputRecovery({
      model: input.model, baseSettings: effectiveSettings, operationKind: input.operationKind ?? "rv_session_viewer", messages: requestMessages,
      preserveConfiguredBudget: input.operationKind === "research_viewer" && !input.viewerOutputPolicy,
      ...(input.viewerOutputPolicy ? { lockedPolicy: input.viewerOutputPolicy } : {}),
      startRecoveryLevel: durable.startRecoveryLevel,
      priorEffectiveMaxOutputTokens: durable.priorEffectiveMaxOutputTokens,
      priorIncompleteReason: durable.priorIncompleteReason,
      sessionLanguage: input.sessionLanguage,
      abortSignal: input.signal,
      call: async (settings, semanticAttempt, dispatchAttempt) => {
        assertTargetCodeAbsent(viewerCodeMode, sessionCode, requestMessages);
        validateSessionContinuationBudget(requestMessages);
        if (input.researchContext) {
          activeResearchEvidence = {
            messages: requestMessages.map((message) => ({ ...message })),
            settings,
            metadata: { ...durableMetadata, ...dispatchAttempt, semanticAttempt },
          };
        }
        await input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_ATTEMPT_STARTED", role: "controller", metadata: { ...durableMetadata, ...dispatchAttempt } });
        activeViewerAttemptId = dispatchAttempt.attemptId;
        activeViewerManualRetry = Boolean(durable.resumeAuthorizationId);
        const started = Date.now();
        const failuresBefore=focusedPhysicalFailures;
        const onStreamEvent = createSessionStreamPreviewHandler({
          sessionId, emit: input.onStreamPreview, role: "viewer", publicationRequired: true,
          phase: typeof metadata.phase === "number" ? metadata.phase : undefined,
          source: typeof metadata.source === "string" ? metadata.source : undefined,
          exchangeNumber: typeof metadata.exchangeNumber === "number" ? metadata.exchangeNumber : undefined,
          logicalStepId: stepId, attemptId: dispatchAttempt.attemptId,
        });
        streamInvocationId = undefined;
        try {
          let response = await runWithStreamingRepetitionGuard({ parentSignal: input.signal, language: input.sessionLanguage, execute: (signal, internalOnStreamEvent) => chat({ config: input.providerConfig, modelId: input.model.modelId, messages: requestMessages.map((message) => ({ ...message })), settings, timeoutMs: input.requestTimeoutMs, signal, onStreamEvent, internalOnStreamEvent }) });
          // Transport completion is not publication. Freeze deltas, but retain
          // the preview until the accepted event and transcript are both saved.
          streamInvocationId = onStreamEvent?.seal();
          response = { ...response, usage: withEstimatedCost(response.usage, input.model) };
          const elapsed = Date.now() - started; durationMs += elapsed; metrics = recordProviderRequest(metrics, response.usage, elapsed);
          activeViewerAttemptId = undefined;
          activeViewerManualRetry = false;
          activeResearchEvidence = undefined;
          return response;
        } catch (cause) {
          onStreamEvent?.seal();
          input.onStreamPreview?.(null);
          if (!input.signal?.aborted && (!sessionFocus || focusedPhysicalFailures === failuresBefore)) metrics = recordProviderRequest(metrics, undefined, Date.now() - started);
          if (!isStreamingRepetitionRunawayError(cause)) {
            const dispatchOutcome = viewerDispatchOutcome(cause);
            if (dispatchOutcome === "not_dispatched") await input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_ATTEMPT_NOT_DISPATCHED", role: "controller", metadata: { ...durableMetadata, ...dispatchAttempt } });
            await input.repository.appendSessionEvent(sessionId, { eventType: "PROVIDER_ERROR", role: "controller", content: cause instanceof Error ? cause.message : String(cause), metadata: { ...durableMetadata, attemptId: dispatchAttempt.attemptId, semanticAttempt, dispatchOutcome, ...viewerFailureMetadata(cause), requestDurationMs: Date.now() - started } });
          }
          activeViewerAttemptId = undefined;
          activeViewerManualRetry = false;
          activeResearchEvidence = undefined;
          throw cause;
        }
      },
      onRecoveryBlocked: (reason) => input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_RECOVERY_BLOCKED", role: "controller", metadata: { ...durableMetadata, reason } }),
      onIncompleteAttempt: async (attempt) => {
        await input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_INCOMPLETE", role: "assistant", content: attempt.content, metadata: { ...durableMetadata, ...viewerOutputAttemptMetadata(attempt), ...(streamInvocationId ? { streamInvocationId } : {}) } });
        // Rejected output is not an accepted publication. Clear only after its
        // partial evidence is recorded, before any new semantic attempt.
        streamInvocationId = undefined;
        input.onStreamPreview?.(null);
      },
    });
    return { response: result.response, durationMs, acceptedMetadata: { ...focusMetadata(sessionFocus, currentPassIndex), stepId, ...viewerOutputAcceptedMetadata(result), ...(streamInvocationId ? { streamInvocationId } : {}) } };
  };

  if (!input.initializationExistingSession) {
    await input.repository.createRvSession({
      id: sessionId,
      workspaceId: input.workspaceId,
      profileId: input.profileId,
      sessionCode,
      runType: input.monitor ? "automatic_monitor" : "automatic",
      targetId: input.automaticTarget?.id,
      researchProjectId: input.researchProjectId,
    });
    await input.repository.appendSessionEvent(sessionId, { eventType: "SESSION_CREATED", role: "controller", metadata: { sessionCode } });
  }
  const frozenPostRevealOutputPolicy = input.postRevealOutputPolicy
    ?? (input.resumeSession && input.repository.getSessionSnapshot
      ? (await input.repository.getSessionSnapshot(input.resumeSession.id))?.postRevealOutputPolicy : undefined);
  const monitorGenerationSettings = input.monitor ? (input.resumeSession
    ? (input.repository.getSessionSnapshot ? (await input.repository.getSessionSnapshot(input.resumeSession.id))?.monitor?.generationSettings : undefined) ?? {}
    : newRunGenerationSettings(input.monitor.providerConfig, {})) : undefined;
  const snapshot: SessionSnapshot = {
    schemaVersion: 4,
    ...focusSnapshotFields(sessionFocus,input.providerConfig,input.model),
    ...(rcpProfileTargetCode ? { rcpProfileTargetCode } : {}),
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
    ...(frozenPostRevealOutputPolicy ? { postRevealOutputPolicy: structuredClone(frozenPostRevealOutputPolicy) } : {}),
    viewerOutputPolicy: input.viewerOutputPolicy ?? { version: VIEWER_OUTPUT_POLICY_VERSION, initialTokens: VIEWER_OUTPUT_INITIAL_TOKENS, recoveryTokens: VIEWER_OUTPUT_RECOVERY_TOKENS, preserveConfiguredBudget: input.operationKind === "research_viewer" },
    sessionLanguage: input.sessionLanguage,
    protocol: {
      id: input.protocol.id,
      version: input.protocol.version,
      language: input.protocol.language,
      contentSha256: input.protocol.contentSha256,
      fullContent: input.protocol.content,
    },
    controllerPrompt: {
      id: RCP_CONTROLLER_PROMPT_ID,
      version: rcpControllerVersion,
      language: input.sessionLanguage,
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
        promptVersion: MONITOR_PROMPT_VERSION,
        libraryVersion: "natural-language-open-v1",
        maxInterventions: maxMonitorInterventionsPerPhase,
        ...(monitorLastBlindPhase === 5 ? { lastBlindPhase: 5 as const } : {}),
        ...(input.resumeSession && storedSnapshot?.monitor?.selectionProfileId ? { selectionProfileId: storedSnapshot.monitor.selectionProfileId, selectionProfileName: storedSnapshot.monitor.selectionProfileName } :
          input.monitor.selectionProfileId ? { selectionProfileId: input.monitor.selectionProfileId, selectionProfileName: input.monitor.selectionProfileName } : {}),
        effectivePrompt: effectiveMonitorPrompt,
        effectivePromptSha256: await sha256Text(effectiveMonitorPrompt!),
        lockedBlocks: [
          ...(input.resumeSession && storedSnapshot?.monitor?.lockedBlocks?.length ? structuredClone(storedSnapshot.monitor.lockedBlocks) : [
            { id: "locked-monitor-execution", version: monitorLastBlindPhase === 5 ? LOCKED_MONITOR_EXECUTION_VERSION : LOCKED_MONITOR_EXECUTION_LEGACY_VERSION, contentSha256: await sha256Text(lockedMonitorExecution(input.sessionLanguage, monitorLastBlindPhase === 5 ? LOCKED_MONITOR_EXECUTION_VERSION : LOCKED_MONITOR_EXECUTION_LEGACY_VERSION)), fullContent: lockedMonitorExecution(input.sessionLanguage, monitorLastBlindPhase === 5 ? LOCKED_MONITOR_EXECUTION_VERSION : LOCKED_MONITOR_EXECUTION_LEGACY_VERSION) },
          ]),
        ],
      },
    } : {}),
    ...(renderSpecialTask(input.specialTask, input.sessionLanguage) ? {
      specialTask: {
        selectedOptions: input.specialTask?.selectedOptions ?? [],
        ...(input.specialTask?.customText?.trim() ? { customText: input.specialTask.customText.trim() } : {}),
        recipient: input.monitor ? "monitor" as const : "viewer" as const,
        injectAfter: "phase_4" as const,
      },
    } : {}),
    ...(!input.researchContext && input.rvSystemPrompt ? {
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
    ...(!input.researchContext && input.viewerNotes ? { viewerNotes: input.viewerNotes } : {}),
    ...(!input.researchContext && input.researchConditionInstruction ? {
      researchConditionInstruction: {
        id: input.researchConditionInstruction.id,
        version: input.researchConditionInstruction.version,
        language: input.sessionLanguage,
        contentSha256: input.researchConditionInstruction.contentSha256,
        fullContent: input.researchConditionInstruction.content,
      },
    } : {}),
    ...(input.researchContext ? { researchContext: researchContextSessionEvidence(input.researchContext) } : {}),
    revealSource: input.automaticTarget ? "automatic" : "external",
    ...(input.automaticTarget ? { targetId: input.automaticTarget.id } : {}),
    ...(automaticReveal ? { automaticRevealHash: automaticReveal.hash } : {}),
    ...(input.researchProjectId ? { researchProjectId: input.researchProjectId } : {}),
    applicationVersion: APP_VERSION,
    createdAt,
  };

  currentState = "Preflight";
  await input.repository.updateRvSessionState(sessionId, currentState);
  if (!storedSnapshot) await captureSessionTargetCodeContract(snapshot);
  else if (storedSnapshot.targetCodeContract) {
    snapshot.schemaVersion = storedSnapshot.schemaVersion;
    snapshot.targetCodeContract = structuredClone(storedSnapshot.targetCodeContract);
    await validateSessionTargetCodeContract(snapshot);
  }
  await input.repository.saveSessionSnapshot(sessionId, snapshot, await sha256Text(JSON.stringify(snapshot)));
  if (!input.resumeSession) await input.onSessionCreated?.(sessionId, sessionCode);
  await input.repository.appendSessionEvent(sessionId, {
    eventType: "PREFLIGHT_COMPLETE",
    role: "controller",
    metadata: { provider: input.providerConfig.provider, modelId: input.model.modelId, ...(input.researchContext ? { researchContextCompositionSha256: input.researchContext.compositionSha256 } : {}) },
  });
  const monitorRunId = input.monitor
    ? await input.repository.createMonitorRun({
        sessionId,
        modelRoute: input.monitor.model.route,
        promptVersionId: `ai-monitor:${MONITOR_PROMPT_VERSION}`,
        libraryVersion: "natural-language-open-v1",
        maxInterventions: maxMonitorInterventionsPerPhase,
      })
    : null;
  notify(input, sessionId, sessionCode, currentState, transcript, undefined, undefined, metrics, startedAtMs);

  currentState = "BlindRunning";
  await input.repository.updateRvSessionState(sessionId, currentState);
  notify(input, sessionId, sessionCode, currentState, transcript, undefined, undefined, metrics, startedAtMs);

  for (const passIndex of focusPasses(sessionFocus)) {
    currentPassIndex = passIndex;
    const passStart = transcript.length;
    transcript = await startFocusPass(input.repository, sessionId, sessionFocus, passIndex, transcript, input.sessionLanguage);
    for (let phase = 1; phase <= 6; phase += 1) {
      if (input.signal?.aborted) return stop("USER STOP");
      const originalPhasePrompt = rcpProfileTargetCode?.renderedPrompts[phase - 1].content ?? rcpPhasePrompt(input.sessionLanguage, phase, sessionCode, viewerCodeMode, rcpControllerVersion);
      const phasePrompt = phase === 1 ? focusOpening(originalPhasePrompt,sessionFocus,currentPassIndex,input.sessionLanguage,viewerCodeMode === "without_code" ? undefined : sessionCode) : originalPhasePrompt;
      const controllerPrompt = phase === 1 && !(sessionFocus && currentPassIndex === 2)
        ? `${politeSessionGreeting(input.sessionLanguage, input.aiIsBeDisplayName)}\n\n${phasePrompt}` : phasePrompt;
      messages.push({ role: "user", content: controllerPrompt });
      await input.repository.appendSessionEvent(sessionId, {
        eventType: "CONTROLLER_STEP",
        role: "controller",
        content: controllerPrompt,
        metadata: { ...focusMetadata(sessionFocus, currentPassIndex), phase },
      });
      notify(input, sessionId, sessionCode, currentState, transcript, phase, undefined, metrics, startedAtMs);

      let response: ProviderChatResponse;
      let responseDurationMs = 0;
      let responseAcceptedMetadata: Record<string, unknown> = {};
      try {
        const recovered = await runViewerCall([...messages], { phase });
        response = recovered.response; responseDurationMs = recovered.durationMs; responseAcceptedMetadata = recovered.acceptedMetadata;
      } catch (cause) {
        if (input.signal?.aborted) return stop("USER STOP");
        const message = cause instanceof Error ? cause.message : String(cause);
        return stop(`AUTO-STOP: Viewer phase incomplete or provider/API failure${message ? ` — ${message}` : ""}`);
      }

      const rawResponseContent = response.content;
      const sanitized = sanitizeRepetitiveOutput(rawResponseContent, input.sessionLanguage);
      response = { ...response, content: sanitized.content };
      const stopAfterSanitizedAnthropicTurn = requiresAnthropicContinuationStopAfterContentMutation(continuationRoute, rawResponseContent, response.content);
      if (sanitized.truncated) {
        const rawOutputSha256 = await sha256Text(rawResponseContent);
        await input.repository.appendSessionEvent(sessionId, {
          eventType: "OUTPUT_TRUNCATED_LOOP",
          role: "controller",
          content: sanitized.finding?.fragment,
          metadata: { ...focusMetadata(sessionFocus, currentPassIndex), phase, rule: sanitized.finding?.rule, originalLength: sanitized.originalLength, retainedLength: sanitized.retainedLength, rawOutputSha256 },
        });
        await input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_INCOMPLETE", role: "assistant", content: sanitized.content, metadata: { ...focusMetadata(sessionFocus, currentPassIndex), phase, ...responseAcceptedMetadata, accepted: false, reason: "repetition_runaway", originalLength: sanitized.originalLength, retainedLength: sanitized.retainedLength, rawOutputSha256 } });
        return stop("AUTO-STOP: Viewer output entered a clear repetition runaway; the partial result was not accepted.")
      }
      let continuationState;
      try {
        ({ state: continuationState } = await persistSessionAssistantResponse({
          repository: input.repository, sessionId, response, providerConfig: input.providerConfig, model: input.model, route: stopAfterSanitizedAnthropicTurn ? undefined : continuationRoute,
          event: { eventType: "VIEWER_RESPONSE", role: "assistant", content: response.content, metadata: { ...focusMetadata(sessionFocus, currentPassIndex), phase, ...responseAcceptedMetadata, finishReason: response.finishReason, actualModel: response.actualModel ?? "unavailable", actualProvider: response.actualProvider ?? "unknown", providerRequestId: response.providerRequestId ?? "unavailable", usage: response.usage, usageAccuracy: response.usage.totalTokens !== undefined ? "reported" : "unavailable", requestDurationMs: responseDurationMs, ...(stopAfterSanitizedAnthropicTurn ? { continuationState: { status: "suppressed", code: "signed_turn_content_modified" } } : {}) } },
        }));
      } catch (cause) {
        if (cause instanceof SessionContinuationError) return stop(`AUTO-STOP: ${cause.message}`);
        throw cause;
      }
      appendAssistantMessageWithContinuation(messages, response.content, continuationState);
      transcript = appendPhaseTranscript(transcript, phase, focusTranscriptContent(controllerPrompt,sessionFocus), focusTranscriptContent(response.content,sessionFocus), input.sessionLanguage);
      // Persistence is awaited before any next provider call. This is the autosave boundary.
      await input.repository.updatePreRevealTranscript(sessionId, transcript);
      notify(input, sessionId, sessionCode, currentState, transcript, phase, undefined, metrics, startedAtMs, typeof responseAcceptedMetadata.streamInvocationId === "string" ? responseAcceptedMetadata.streamInvocationId : undefined);
      input.onStreamPreview?.(null);
      if (stopAfterSanitizedAnthropicTurn) return stop(ANTHROPIC_SANITIZED_TURN_AUTO_STOP_REASON);

      if (input.signal?.aborted) return stop("USER STOP");

      if (!input.monitor && phase === 4) {
        const specialTask = renderSpecialTask(input.specialTask, input.sessionLanguage);
        if (specialTask) {
          const taskPrompt = input.sessionLanguage === "pl"
            ? `SPECJALNE ZADANIE VIEWERA — wykonaj je teraz, używając wyłącznie neutralnych etykiet ślepej sesji:\n${specialTask}`
            : `SPECIAL VIEWER TASK — apply it now using neutral blind-session labels only:\n${specialTask}`;
          messages.push({ role: "user", content: taskPrompt });
          await input.repository.appendSessionEvent(sessionId, { eventType: "SPECIAL_TASK_INJECTED", role: "controller", content: taskPrompt, metadata: { ...focusMetadata(sessionFocus, currentPassIndex), phase, recipient: "viewer" } });

          let taskResponse: ProviderChatResponse;
          let taskDurationMs = 0;
          let taskAcceptedMetadata: Record<string, unknown> = {};
          try {
            const recovered = await runViewerCall([...messages], { phase, source: "special_task" });
            taskResponse = recovered.response; taskDurationMs = recovered.durationMs; taskAcceptedMetadata = recovered.acceptedMetadata;
          } catch (cause) {
            if (input.signal?.aborted) return stop("USER STOP");
            const message = cause instanceof Error ? cause.message : String(cause);
            return stop(`AUTO-STOP: Viewer failed during Special Task${message ? ` — ${message}` : ""}`);
          }

          const rawTaskContent = taskResponse.content;
          const sanitizedTask = sanitizeRepetitiveOutput(rawTaskContent, input.sessionLanguage);
          taskResponse = { ...taskResponse, content: sanitizedTask.content };
          const stopAfterSanitizedAnthropicTask = requiresAnthropicContinuationStopAfterContentMutation(continuationRoute, rawTaskContent, taskResponse.content);
          if (sanitizedTask.truncated) {
            const rawOutputSha256 = await sha256Text(rawTaskContent);
            await input.repository.appendSessionEvent(sessionId, {
              eventType: "OUTPUT_TRUNCATED_LOOP",
              role: "controller",
              content: sanitizedTask.finding?.fragment,
              metadata: { ...focusMetadata(sessionFocus, currentPassIndex), phase, source: "special_task", rule: sanitizedTask.finding?.rule, originalLength: sanitizedTask.originalLength, retainedLength: sanitizedTask.retainedLength, rawOutputSha256 },
            });
            await input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_INCOMPLETE", role: "assistant", content: sanitizedTask.content, metadata: { ...focusMetadata(sessionFocus, currentPassIndex), phase, source: "special_task", ...taskAcceptedMetadata, accepted: false, reason: "repetition_runaway", originalLength: sanitizedTask.originalLength, retainedLength: sanitizedTask.retainedLength, rawOutputSha256 } });
            return stop("AUTO-STOP: Viewer output entered a clear repetition runaway during Special Task; the partial result was not accepted.")
          }
          let taskContinuationState;
          try {
            ({ state: taskContinuationState } = await persistSessionAssistantResponse({
              repository: input.repository, sessionId, response: taskResponse, providerConfig: input.providerConfig, model: input.model, route: stopAfterSanitizedAnthropicTask ? undefined : continuationRoute,
              event: { eventType: "VIEWER_SPECIAL_TASK_RESPONSE", role: "assistant", content: taskResponse.content, metadata: { ...focusMetadata(sessionFocus, currentPassIndex), phase, ...taskAcceptedMetadata, finishReason: taskResponse.finishReason, actualModel: taskResponse.actualModel ?? "unavailable", actualProvider: taskResponse.actualProvider ?? "unknown", providerRequestId: taskResponse.providerRequestId ?? "unavailable", usage: taskResponse.usage, usageAccuracy: taskResponse.usage.totalTokens !== undefined ? "reported" : "unavailable", requestDurationMs: taskDurationMs, ...(stopAfterSanitizedAnthropicTask ? { continuationState: { status: "suppressed", code: "signed_turn_content_modified" } } : {}) } },
            }));
          } catch (cause) {
            if (cause instanceof SessionContinuationError) return stop(`AUTO-STOP: ${cause.message}`);
            throw cause;
          }
          appendAssistantMessageWithContinuation(messages, taskResponse.content, taskContinuationState);
          transcript = appendSpecialTaskTranscript(transcript, phase, focusTranscriptContent(taskPrompt,sessionFocus), focusTranscriptContent(taskResponse.content,sessionFocus), input.sessionLanguage);
          await input.repository.updatePreRevealTranscript(sessionId, transcript);
          notify(input, sessionId, sessionCode, currentState, transcript, phase, undefined, metrics, startedAtMs, typeof taskAcceptedMetadata.streamInvocationId === "string" ? taskAcceptedMetadata.streamInvocationId : undefined);
          input.onStreamPreview?.(null);
          if (stopAfterSanitizedAnthropicTask) return stop(ANTHROPIC_SANITIZED_TURN_AUTO_STOP_REASON);
        }
      }

      if (input.monitor && monitorRunId && phase >= 2 && phase <= monitorLastBlindPhase) {
        for (let exchangeNumber = 1; exchangeNumber <= maxMonitorInterventionsPerPhase; exchangeNumber += 1) {
          let decision: MonitorDecision | null = null;
          let monitorError = "";
          let monitorInvocationId: string | undefined;
          {
            const attempt = 0;
            const monitorStream = createSessionStreamPreviewHandler({ sessionId, emit: input.onStreamPreview, role: "monitor", phase, exchangeNumber, publicationRequired: true, logicalStepId: `rcp:monitor:${currentPassIndex}:${phase}:${exchangeNumber}` });
            try {
              decision = await evaluateMonitor({
              requestedSettings: monitorGenerationSettings,
              providerConfig: input.monitor.providerConfig,
              model: input.monitor.model,
              language: input.sessionLanguage,
              phase,
              blindTranscript: transcript,
              exchangeNumber,
              attempt,
              effectiveSystemPrompt: effectiveMonitorPrompt,
              ...(phase >= 4 ? { specialTask: renderSpecialTask(input.specialTask, input.sessionLanguage) } : {}),
              requestTimeoutMs: input.requestTimeoutMs,
              maxRetries,
              signal: input.signal,
              streamWorkflowContext: input.streamWorkflowContext ?? "rv_session",
              onStreamEvent: monitorStream,
              onOutputRecovery: async (cause) => {
                await input.repository.appendSessionEvent(sessionId, {
                  eventType: "MONITOR_PROVIDER_ERROR",
                  role: "controller",
                  content: cause.message,
                  metadata: { ...focusMetadata(sessionFocus, currentPassIndex), phase, exchangeNumber, attempt: 1, recovery: "output_budget" },
                });
              },
              onTransportAttemptFailure: async (cause, context) => {
                await input.repository.appendSessionEvent(sessionId, {
                  eventType: "MONITOR_PROVIDER_ERROR",
                  role: "controller",
                  content: cause.message,
                  metadata: { ...focusMetadata(sessionFocus, currentPassIndex), phase, exchangeNumber, attempt: context.physicalAttempt, logicalRequestId: context.logicalRequestId, recovery: "transport" },
                });
              },
              chat: async (request) => {
                const requestStartedAt = Date.now();
                try {
                  assertTargetCodeAbsent(viewerCodeMode, sessionCode, request.messages);
                  const rawMonitorResponse = await rawChat({ ...request, signal: input.signal });
                  const monitorResponse = { ...rawMonitorResponse, usage: withEstimatedCost(rawMonitorResponse.usage, input.monitor!.model) };
                  const requestDurationMs = Date.now() - requestStartedAt;
                  metrics = recordProviderRequest(metrics, monitorResponse.usage, requestDurationMs);
                  await input.repository.appendSessionEvent(sessionId, { eventType: "MONITOR_TELEMETRY", role: "controller", content: rawMonitorResponse.content, metadata: { ...focusMetadata(sessionFocus, currentPassIndex), phase, exchangeNumber, usage: monitorResponse.usage, requestDurationMs, reasoningSource: rawMonitorResponse.reasoningSource, reasoningCharacterCount: rawMonitorResponse.reasoningContent?.length ?? 0, failed: isIncompleteMonitorResponse(rawMonitorResponse) } });
                  return monitorResponse;
                } catch (cause) {

                  const requestDurationMs = Date.now() - requestStartedAt;
                  metrics = recordProviderRequest(metrics, undefined, requestDurationMs);
                  await input.repository.appendSessionEvent(sessionId, { eventType: "MONITOR_TELEMETRY", role: "controller", metadata: { ...focusMetadata(sessionFocus, currentPassIndex), phase, exchangeNumber, requestDurationMs, failed: true } });
                  throw cause;
                }
              },
              });
              monitorInvocationId = monitorStream?.seal();
            } catch (cause) {
              monitorStream?.seal();
              input.onStreamPreview?.(null);
              if (input.signal?.aborted) return stop("USER STOP");
              monitorError = cause instanceof Error ? cause.message : String(cause);
              await input.repository.appendSessionEvent(sessionId, {
                eventType: "MONITOR_PROVIDER_ERROR",
                role: "controller",
                content: monitorError,
                metadata: { ...focusMetadata(sessionFocus, currentPassIndex), phase, exchangeNumber, attempt: attempt + 1 },
              });
            }
          }
          if (!decision) return stop(`AUTO-STOP: Monitor provider failure — ${monitorError}`);
          if (input.signal?.aborted) return stop("USER STOP");
          await input.repository.appendSessionEvent(sessionId, { eventType: "MONITOR_DECISION", role: "monitor", content: decision.decision === "INTERVENE" ? decision.commandText : "CONTINUE_PROTOCOL", metadata: { ...focusMetadata(sessionFocus, currentPassIndex), phase, exchangeNumber, decision: decision.decision, ...(monitorInvocationId ? { streamInvocationId: monitorInvocationId } : {}) } });
          if (decision.decision === "CONTINUE_PROTOCOL") {
            await input.repository.appendMonitorIntervention(monitorRunId, { decision: "CONTINUE_PROTOCOL", rationale: JSON.stringify({ phase, exchangeNumber }) });
            input.onStreamPreview?.(null);
            break;
          }
          monitorInterventionCount += 1;
          await input.repository.appendMonitorIntervention(monitorRunId, {
            decision: "INTERVENE",
            commandText: decision.commandText,
            rationale: JSON.stringify({ phase, exchangeNumber, rawResponse: decision.rawResponse }),
          });
          await input.repository.appendSessionEvent(sessionId, {
            eventType: "MONITOR_INTERVENTION",
            role: "controller",
            content: decision.commandText,
            metadata: { ...focusMetadata(sessionFocus, currentPassIndex), phase, exchangeNumber, rawResponse: decision.rawResponse, ...(monitorInvocationId ? { streamInvocationId: monitorInvocationId } : {}) },
          });
          // A streamed intervention has now been persisted. Publish its exact
          // accepted instruction until the deepening transcript includes it.
          // CONTINUE_PROTOCOL is a control decision, not a transcript entry.
          if (monitorInvocationId) {
            pendingMonitorInstruction = { sessionId, invocationId: monitorInvocationId, phase, exchangeNumber, content: decision.commandText };
            notify(input, sessionId, sessionCode, currentState, transcript, phase, undefined, metrics, startedAtMs, monitorInvocationId, pendingMonitorInstruction);
          }
          input.onStreamPreview?.(null);
          messages.push({ role: "user", content: decision.commandText });

          let deepening: ProviderChatResponse;
          let deepeningDurationMs = 0;
          let deepeningAcceptedMetadata: Record<string, unknown> = {};
          try {
            const recovered = await runViewerCall([...messages], { phase, source: "monitor_intervention", exchangeNumber });
            deepening = recovered.response; deepeningDurationMs = recovered.durationMs; deepeningAcceptedMetadata = recovered.acceptedMetadata;
          } catch (cause) {
            if (input.signal?.aborted) return stop("USER STOP");
            const message = cause instanceof Error ? cause.message : String(cause);
            return stop(`AUTO-STOP: Viewer failed after Monitor intervention${message ? ` — ${message}` : ""}`);
          }
          const rawDeepeningContent = deepening.content;
          const sanitizedDeepening = sanitizeRepetitiveOutput(rawDeepeningContent, input.sessionLanguage);
          deepening = { ...deepening, content: sanitizedDeepening.content };
          const stopAfterSanitizedAnthropicDeepening = requiresAnthropicContinuationStopAfterContentMutation(continuationRoute, rawDeepeningContent, deepening.content);
          if (sanitizedDeepening.truncated) {
            const rawOutputSha256 = await sha256Text(rawDeepeningContent);
            await input.repository.appendSessionEvent(sessionId, {
              eventType: "OUTPUT_TRUNCATED_LOOP",
              role: "controller",
              content: sanitizedDeepening.finding?.fragment,
              metadata: { ...focusMetadata(sessionFocus, currentPassIndex), phase, source: "monitor_intervention", rule: sanitizedDeepening.finding?.rule, originalLength: sanitizedDeepening.originalLength, retainedLength: sanitizedDeepening.retainedLength, rawOutputSha256 },
            });
            await input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_INCOMPLETE", role: "assistant", content: sanitizedDeepening.content, metadata: { ...focusMetadata(sessionFocus, currentPassIndex), phase, source: "monitor_intervention", ...deepeningAcceptedMetadata, accepted: false, reason: "repetition_runaway", originalLength: sanitizedDeepening.originalLength, retainedLength: sanitizedDeepening.retainedLength, rawOutputSha256 } });
            return stop("AUTO-STOP: Viewer output entered a clear repetition runaway after Monitor intervention; the partial result was not accepted.")
          }
          let deepeningContinuationState;
          try {
            ({ state: deepeningContinuationState } = await persistSessionAssistantResponse({
              repository: input.repository, sessionId, response: deepening, providerConfig: input.providerConfig, model: input.model, route: stopAfterSanitizedAnthropicDeepening ? undefined : continuationRoute,
              event: { eventType: "VIEWER_MONITOR_RESPONSE", role: "assistant", content: deepening.content, metadata: { ...focusMetadata(sessionFocus, currentPassIndex), phase, exchangeNumber, ...deepeningAcceptedMetadata, finishReason: deepening.finishReason, actualModel: deepening.actualModel ?? "unavailable", providerRequestId: deepening.providerRequestId ?? "unavailable", usage: deepening.usage, usageAccuracy: deepening.usage.totalTokens !== undefined ? "reported" : "unavailable", requestDurationMs: deepeningDurationMs, ...(stopAfterSanitizedAnthropicDeepening ? { continuationState: { status: "suppressed", code: "signed_turn_content_modified" } } : {}) } },
            }));
          } catch (cause) {
            if (cause instanceof SessionContinuationError) return stop(`AUTO-STOP: ${cause.message}`);
            throw cause;
          }
          appendAssistantMessageWithContinuation(messages, deepening.content, deepeningContinuationState);
          transcript = appendMonitorTranscript(transcript, phase, decision.commandText, deepening.content, input.sessionLanguage);
          await input.repository.updatePreRevealTranscript(sessionId, transcript);
          pendingMonitorInstruction = undefined;
          notify(input, sessionId, sessionCode, currentState, transcript, phase, undefined, metrics, startedAtMs, typeof deepeningAcceptedMetadata.streamInvocationId === "string" ? deepeningAcceptedMetadata.streamInvocationId : undefined);
          input.onStreamPreview?.(null);
          if (stopAfterSanitizedAnthropicDeepening) return stop(ANTHROPIC_SANITIZED_TURN_AUTO_STOP_REASON);
        }
      }
    }

    if (input.signal?.aborted) return stop("USER STOP");
    await completeFocusPass(input.repository, sessionId, sessionFocus, passIndex, transcript.slice(passStart));
  }

  if (input.signal?.aborted) return stop("USER STOP");
  const transcriptHash = await sha256Text(transcript);
  await input.repository.sealPreReveal(sessionId, transcript, transcriptHash);
  await input.repository.appendSessionEvent(sessionId, {
    eventType: "PRE_REVEAL_SEALED",
    role: "controller",
    metadata: { sha256: transcriptHash, metrics: snapshotSessionMetrics(metrics, startedAtMs) },
  });
  notify(input, sessionId, sessionCode, "AwaitingReveal", transcript, undefined, undefined, metrics, startedAtMs);
  if (input.signal?.aborted) return stop("USER STOP");
  if (input.automaticTarget) {
    await input.repository.appendSessionEvent(sessionId, { eventType: "REVEAL_TRANSITION", role: "controller", content: [politeRevealTransition(input.sessionLanguage),focusFeedbackIntroduction(sessionFocus,input.sessionLanguage)].filter(Boolean).join("\n\n") });
    await input.repository.acceptReveal(sessionId, automaticReveal!);
    await input.repository.recordTargetUsage({ targetId: input.automaticTarget.id, profileId: input.profileId, researchProjectId: input.researchProjectId, sessionId });
    await input.repository.appendSessionEvent(sessionId, { eventType: "REVEAL_ACCEPTED", role: "controller", metadata: { source: "automatic_target", targetId: input.automaticTarget.id } });
    notify(input, sessionId, sessionCode, "Revealed", transcript, undefined, undefined, metrics, startedAtMs);
    return { sessionId, sessionCode, state: "Revealed", transcript };
  }
  return { sessionId, sessionCode, state: "AwaitingReveal", transcript };
}

async function stopRun(
  input: AutomaticRcpRunInput,
  sessionId: string,
  sessionCode: string,
  transcript: string,
  reason: string,
  metrics: SessionRequestMetrics,
  startedAtMs: number,
  pendingMonitorInstruction?: PublishedMonitorInstruction,
): Promise<AutomaticRcpRunResult> {
  await input.repository.updateRvSessionState(sessionId, "Interrupted");
  await input.repository.appendSessionEvent(sessionId, { eventType: "SESSION_STOPPED", role: "controller", content: reason, metadata: { metrics: snapshotSessionMetrics(metrics, startedAtMs) } });
  notify(input, sessionId, sessionCode, "Interrupted", transcript, undefined, reason, metrics, startedAtMs, undefined, pendingMonitorInstruction);
  input.onStreamPreview?.(null);
  return { sessionId, sessionCode, state: "Interrupted", transcript, stopReason: reason };
}

function notify(
  input: AutomaticRcpRunInput,
  sessionId: string,
  sessionCode: string,
  state: RvSessionState,
  transcript: string,
  phase?: number,
  stopReason?: string,
  metrics?: SessionRequestMetrics,
  startedAtMs?: number,
  publishedStreamInvocationId?: string,
  pendingMonitorInstruction?: PublishedMonitorInstruction,
): void {
  input.onProgress?.({ sessionId, sessionCode, state, transcript, phase, stopReason, ...(publishedStreamInvocationId ? { publishedStreamInvocationId } : {}), ...(pendingMonitorInstruction ? { pendingMonitorInstruction } : {}), ...(metrics && startedAtMs !== undefined ? { metrics: snapshotSessionMetrics(metrics, startedAtMs) } : {}) });
}

function validateRunInput(input: AutomaticRcpRunInput): void {
  if (input.protocol.id !== "full-rcp") throw new Error("This controller currently executes Full RCP only.");
  if (input.protocol.language !== input.sessionLanguage) throw new Error("Protocol language must match Session Language.");
  if (input.model.providerConfigId !== input.providerConfig.id) throw new Error("Selected model does not belong to the selected provider connection.");
  if (input.model.provider !== input.providerConfig.provider) throw new Error("Model/provider route mismatch.");
  if (input.researchContext && (!input.researchProjectId || input.operationKind !== "research_viewer")) throw new Error("Frozen Research context is restricted to Research Viewer execution.");
  if (input.monitor) {
    if (input.monitor.model.providerConfigId !== input.monitor.providerConfig.id) throw new Error("Monitor model/provider route mismatch.");
    if (input.monitor.model.provider !== input.monitor.providerConfig.provider) throw new Error("Monitor provider mismatch.");
  }
  if (input.automaticTarget && !targetHasSupportedReveal(input.automaticTarget)) {
    throw new Error("Automatic target requires a supported reveal description or image.");
  }
}


export function appendPhaseTranscript(current: string, phase: number, prompt: string, content: string, language: InterfaceLanguage): string {
  const block = language === "pl"
    ? `## Faza ${phase}\n\n### Dokładne polecenie kontrolera\n\n${prompt.trim()}\n\n### Odpowiedź Viewera\n\n${content.trim()}`
    : `## Phase ${phase}\n\n### Exact controller instruction\n\n${prompt.trim()}\n\n### Viewer response\n\n${content.trim()}`;
  return current ? `${current}\n\n${block}` : block;
}

export function appendMonitorTranscript(current: string, phase: number, command: string, content: string, language: InterfaceLanguage): string {
  const block = language === "pl"
    ? `### Pogłębienie AI Monitora po Fazie ${phase}\n\n#### Dokładne polecenie Monitora\n\n${command.trim()}\n\n#### Odpowiedź Viewera\n\n${content.trim()}`
    : `### AI Monitor deepening after Phase ${phase}\n\n#### Exact Monitor instruction\n\n${command.trim()}\n\n#### Viewer response\n\n${content.trim()}`;
  return current ? `${current}\n\n${block}` : block;
}

export function appendSpecialTaskTranscript(current: string, phase: number, command: string, content: string, language: InterfaceLanguage): string {
  const block = language === "pl"
    ? `## Zadanie specjalne — po Fazie ${phase}\n\n### Dokładne polecenie kontrolera\n\n${command.trim()}\n\n### Odpowiedź Viewera\n\n${content.trim()}`
    : `## Special Task — after Phase ${phase}\n\n### Exact controller instruction\n\n${command.trim()}\n\n### Viewer response\n\n${content.trim()}`;
  return current ? `${current}\n\n${block}` : block;
}

async function submitExternalRevealOwned(repository: SessionRepository, sessionId: string, text: string, artifactManifest: RevealArtifactRecord[] = [], language: InterfaceLanguage = "en"): Promise<void> {
  const snapshot=repository.getSessionSnapshot ? await repository.getSessionSnapshot(sessionId) : null;
  if(snapshot?.sessionFocus && !repository.getRvSession)throw new Error("Focused Reveal requires durable sealing evidence.");
  assertFocusPassesComplete(snapshot,await repository.listSessionEvents(sessionId),snapshot?.sessionFocus ? await repository.getRvSession!(sessionId) : undefined);
  const clean = text.trim();
  if (!clean && !artifactManifest.length) throw new Error("Reveal cannot be empty.");
  const source = clean && artifactManifest.length ? "external_mixed" : artifactManifest.length ? "external_artifact" : "external_text";
  const hashMaterial = artifactManifest.length
    ? JSON.stringify({ text: clean || null, artifacts: artifactManifest.map((artifact) => ({ artifactId: artifact.artifactId, mimeType: artifact.mimeType, size: artifact.size, sha256: artifact.sha256 })) })
    : clean;
  await repository.appendSessionEvent(sessionId, { eventType: "REVEAL_TRANSITION", role: "controller", content: [politeRevealTransition(language),focusFeedbackIntroduction(snapshot?.sessionFocus,language)].filter(Boolean).join("\n\n") });
  await repository.acceptReveal(sessionId, { source, ...(clean ? { text: clean } : {}), ...(artifactManifest.length ? { artifactManifest } : {}), hash: await sha256Text(hashMaterial) });
  await repository.appendSessionEvent(sessionId, { eventType: "REVEAL_ACCEPTED", role: "controller", metadata: { source, artifactCount: artifactManifest.length } });
}

export { sha256Text };

export const runAutomaticRcpSession = (input: Parameters<typeof runAutomaticRcpSessionOwned>[0]) => withAutomaticWorkflow(input, async (owned) => {
  try { return await runAutomaticRcpSessionOwned(owned); }
  catch (cause) { owned.onStreamPreview?.(null); throw cause; }
});
export const submitExternalReveal = (repository: Parameters<typeof submitExternalRevealOwned>[0],sessionId:string,text:string,artifactManifest:RevealArtifactRecord[]=[],language:InterfaceLanguage="en") => withRvWorkflow(repository as AppRepository,sessionId,undefined,owned=>submitExternalRevealOwned(owned,sessionId,text,artifactManifest,language));
