import { assertSessionTargetCodeBinding, captureSessionTargetCodeContract, validateSessionTargetCodeContract } from "./targetCodeContract";
import { assertTargetCodeAbsent, resolveTargetCodeMode, type TargetCodeMode } from "../domain/targetCodeMode";
import { renderResearchTargetCodeSteps, renderProfileTargetCodeSteps, targetCodePolicy, assertTargetCodePolicy, verifyTargetCodeTemplates, type TargetCodePolicy } from "../resources/rvLiteTargetCode";
import { withAutomaticWorkflow, withRvWorkflow } from "../application/workflowOwnership";
import type { FrozenAnalyticalOutputPolicy } from "../providers/outputRecovery";
import { focusResumeMetrics, prepareSessionFocus, focusSnapshotFields, focusFingerprint, startFocusPass, completeFocusPass } from "./sessionFocusLifecycle";
import { focusFeedbackIntroduction, focusTranscriptContent, focusPasses, focusMetadata, focusOpening, type SessionFocusPlan } from "./sessionFocus";
import { resolveGenerationSettings } from "../providers/capabilities";
import { createProviderChatExecutor } from "../providers/requestExecutor";
import type { OperationKind } from "../providers/operationResourceProfiles";
import { ProviderCallError } from "../providers/providerError";
import type { StreamWorkflowContext } from "../providers/streamPresentation";
import type { GenerationSettings, ProviderChatResponse, ProviderConfig, ProviderMessage, ProviderModel, ProviderStreamEvent } from "../providers/types";
import { getRvLite, renderRvLiteSteps, type RvLiteProtocolResource } from "../resources/protocolRegistry";
import {
  lockedViewerIdentity,
  lockedViewerBaseVocabulary,
  LOCKED_IDENTITY_VERSION,
  LOCKED_BASE_VOCABULARY_VERSION,
} from "../resources/systemPrompts";
import type { AppRepository } from "../storage/repository";
import { buildAutomaticTargetReveal, targetHasSupportedReveal } from "../targets/service";
import type { TargetRecord } from "../targets/types";
import type { InterfaceLanguage } from "../types";
import type { ViewerSystemPromptSnapshot } from "../types";
import { APP_VERSION } from "../version";
import { sha256Text, type SessionProgress } from "./controller";
import { emptySessionRequestMetrics, recordProviderRequest, snapshotSessionMetrics, type SessionRequestMetrics } from "./metrics";
import { createSessionCode } from "./sessionCode";
import type { RevealInput, RvSession, RvSessionState, SessionContinuationRouteSnapshot, SessionSnapshot } from "./types";
import { withEstimatedCost } from "./costGuard";
import { sketchPolicyFor } from "./sketchPolicy";
import { sanitizeRepetitiveOutput } from "./repetitionGuard";
import { callViewerWithOutputRecovery, viewerOutputAcceptedMetadata, viewerOutputAttemptMetadata, viewerDispatchOutcome, viewerFailureMetadata, VIEWER_OUTPUT_INITIAL_TOKENS, VIEWER_OUTPUT_POLICY_VERSION, VIEWER_OUTPUT_RECOVERY_TOKENS } from "./viewerOutputRecovery";
import { buildViewerStepId, resolveViewerResumeStart, viewerRequestFingerprintInput } from "./viewerResumeLedger";
import type { SpecialTaskInput } from "./specialTask";
import { renderSpecialTask } from "./specialTask";
import { politeRevealTransition } from "./courtesy";
import { viewerNotesSystemBlock } from "../aiCenter/viewerNotes";
import { researchContextProviderMessages, researchContextSessionEvidence } from "../research/contextRuntime";
import { buildResearchContextRequestEvidence, RESEARCH_CONTEXT_REQUEST_EVIDENCE_EVENT } from "../research/contextRequestEvidence";
import type { ResearchFrozenContextComposition } from "../research/types";
import type { ViewerNotesSessionSnapshot } from "../aiCenter/types";
import { createSessionStreamPreviewHandler, type SessionStreamPreview } from "./streamingPreview";
import { isStreamingRepetitionRunawayError, runWithStreamingRepetitionGuard } from "./streamingRepetitionGuard";
import { ANTHROPIC_SANITIZED_TURN_AUTO_STOP_REASON, appendAssistantMessageWithContinuation, captureSessionContinuationRoute, persistSessionAssistantResponse, requiresAnthropicContinuationStopAfterContentMutation, SessionContinuationError, validateSessionContinuationBudget } from "./providerContinuation";

type RvLiteSessionRepository = Pick<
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
> & Partial<Pick<AppRepository, "appendSessionEventWithProviderState" | "getSessionSnapshot">>;

export interface AutomaticRvLiteRunInput {
  targetCode?: TargetCodePolicy;
  /** Ordinary RV preference, captured once; Research owns its separate policy. */
  targetCodeMode?: TargetCodeMode;
  /** Frozen ordinary-Research policy from Experiment Lock; never read live from Profile. */
  researchTargetCodePolicy?: TargetCodePolicy;
  sessionFocus?: SessionFocusPlan;
  repository: RvLiteSessionRepository;
  workspaceId: string;
  profileId: string;
  profileName?: string;
  humanIsBeDisplayName?: string;
  providerConfig: ProviderConfig;
  model: ProviderModel;
  protocol: RvLiteProtocolResource;
  sessionLanguage: InterfaceLanguage;
  requestedSettings: GenerationSettings;
  viewerOutputPolicy?: { version: 1; initialTokens: number; recoveryTokens: number; preserveConfiguredBudget: boolean };
  postRevealOutputPolicy?: FrozenAnalyticalOutputPolicy;
  rvSystemPrompt?: ViewerSystemPromptSnapshot;
  viewerNotes?: ViewerNotesSessionSnapshot;
  resumeSession?: RvSession;
  sessionIdentity?: { id: string; sessionCode: string };
  initializationExistingSession?: RvSession;
  resumeContinuationRoute?: SessionContinuationRouteSnapshot;
  automaticTarget?: TargetRecord;
  capturedAutomaticReveal?: RevealInput;
  researchProjectId?: string;
  researchConditionInstruction?: ViewerSystemPromptSnapshot;
  researchContext?: ResearchFrozenContextComposition;
  specialTask?: SpecialTaskInput;
  signal?: AbortSignal;
  maxRetries?: number;
  requestTimeoutMs?: number;
  operationKind?: OperationKind;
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
  onProgress?: (progress: SessionProgress) => void;
  onSessionCreated?: (sessionId: string, sessionCode: string) => void | Promise<void>;
}

async function runAutomaticRvLiteSessionOwned(input: AutomaticRvLiteRunInput): Promise<{ sessionId: string; sessionCode: string; state: "AwaitingReveal" | "Revealed" | "Interrupted"; transcript: string; stopReason?: string }> {
  // Resolve a captured revision before validating the Focus fingerprint.
  if (input.resumeSession && input.repository.getSessionSnapshot) {
    const saved = (await input.repository.getSessionSnapshot(input.resumeSession.id))?.protocol;
    if (saved && saved.contentSha256 !== input.protocol.contentSha256) {
      const current = getRvLite(input.sessionLanguage, input.protocol.variant);
      const frozen = getRvLite(input.sessionLanguage, input.protocol.variant, saved.contentSha256);
      if (input.protocol.contentSha256 === current.contentSha256 && frozen.contentSha256 === saved.contentSha256) {
        input = { ...input, protocol: frozen };
      }
    }
  }
  const sessionFocus=await prepareSessionFocus(input);
  let currentPassIndex:1|2=1;
  const originalProgress=input.onProgress;
  if(sessionFocus)input={...input,onProgress:p=>originalProgress?.({...p,passIndex:currentPassIndex,passCount:sessionFocus.second?2:1,stepCount:4})};
  validate(input);
  const effectiveSettings = resolveGenerationSettings(input.model.capabilities, input.requestedSettings, { provider: input.model.provider });
  if (effectiveSettings.omitted.length) throw new Error(`Unsupported generation settings: ${effectiveSettings.omitted.join(", ")}`);
  const continuationRoute = input.resumeSession && input.resumeContinuationRoute ? input.resumeContinuationRoute : captureSessionContinuationRoute(input.providerConfig, input.model);
  const automaticReveal = input.automaticTarget
    ? input.capturedAutomaticReveal ?? await buildAutomaticTargetReveal(input.automaticTarget, input.sessionLanguage)
    : undefined;

  const sessionId = input.resumeSession?.id ?? input.sessionIdentity?.id ?? input.initializationExistingSession?.id ?? `session_${crypto.randomUUID()}`;
  const sessionCode = input.resumeSession?.sessionCode ?? input.sessionIdentity?.sessionCode ?? input.initializationExistingSession?.sessionCode ?? createSessionCode(input.sessionCodePrefix);
  const storedSnapshot = (input.resumeSession || input.initializationExistingSession) && input.repository.getSessionSnapshot ? await input.repository.getSessionSnapshot(sessionId) : null;
  if (input.resumeSession && !storedSnapshot) throw new Error("RV Lite Resume requires a saved Session Snapshot.");
  if (storedSnapshot) {
    const saved = storedSnapshot.protocol;
    const frozen = getRvLite(input.sessionLanguage, saved.variant ?? input.protocol.variant, saved.contentSha256);
    if (saved.id !== frozen.id || saved.version !== frozen.version || saved.contentSha256 !== frozen.contentSha256
      || saved.fullContent !== frozen.content || frozen.variant !== input.protocol.variant
      || input.protocol.contentSha256 !== saved.contentSha256 || input.protocol.content !== frozen.content
      || JSON.stringify(input.protocol.steps) !== JSON.stringify(frozen.steps)) {
      throw new Error("Frozen RV Lite protocol mismatch.");
    }
    input = { ...input, protocol: frozen };
    await validateSessionTargetCodeContract(storedSnapshot);
    assertSessionTargetCodeBinding(storedSnapshot, { id: sessionId, sessionCode });
  }
  if (storedSnapshot?.rcpProfileTargetCode || storedSnapshot?.telepathicProfileTargetCode) throw new Error("Conflicting frozen target-code policies for RV Lite.");
  const targetCode = input.targetCode ?? storedSnapshot?.researchTargetCode?.policy;
  const researchRun = Boolean(input.researchProjectId || input.operationKind === "research_viewer");
  if (input.targetCodeMode !== undefined && (researchRun || targetCode)) throw new Error("Profile target-code mode cannot override Research.");
  if (input.researchTargetCodePolicy !== undefined && (!researchRun || targetCode)) throw new Error("Frozen ordinary-Research target-code policy is invalid for this run.");
  if (storedSnapshot?.profileTargetCode && targetCode) throw new Error("Conflicting frozen target-code policies.");
  const existingSession = Boolean(input.resumeSession || input.initializationExistingSession);
  // Research also initializes a durable session row before the controller owns its first Viewer dispatch.
  const researchInitialization = input.operationKind === "research_viewer" && input.initializationExistingSession && !input.resumeSession && !storedSnapshot;
  if (researchInitialization && input.researchTargetCodePolicy !== undefined) {
    const row = input.initializationExistingSession!;
    const events = await input.repository.listSessionEvents(sessionId);
    if (row.id !== sessionId || row.sessionCode !== sessionCode || row.profileId !== input.profileId || row.workspaceId !== input.workspaceId || row.targetId !== input.automaticTarget?.id || row.researchProjectId !== input.researchProjectId || !["Draft", "Preflight"].includes(row.state) || row.preRevealTranscript || row.postRevealTranscript || row.preRevealSealedAt || events.some(event => event.eventType !== "SESSION_CREATED")) throw new Error("Research target-code initialization cannot prove the existing session has never dispatched.");
  }
  // A Training checkpoint can be interrupted between creating the row and saving its first snapshot.
  // Reinitialize only an untouched row, never a session with any possible Viewer dispatch.
  const trainingInitialization = input.operationKind === "training_blind_viewer" && input.initializationExistingSession && !input.resumeSession && !storedSnapshot;
  if (trainingInitialization && input.targetCodeMode !== undefined) {
    const row = input.initializationExistingSession!;
    const events = await input.repository.listSessionEvents(sessionId);
    if (row.id !== sessionId || row.sessionCode !== sessionCode || row.profileId !== input.profileId || row.workspaceId !== input.workspaceId || row.targetId !== input.automaticTarget?.id || row.researchProjectId || !["Draft", "Preflight"].includes(row.state) || row.preRevealTranscript || row.postRevealTranscript || row.preRevealSealedAt || events.some(event => event.eventType !== "SESSION_CREATED")) throw new Error("Training target-code initialization cannot prove the existing session has never dispatched.");
  }
  if (existingSession && (input.targetCodeMode !== undefined || input.researchTargetCodePolicy !== undefined) && !storedSnapshot && !trainingInitialization && !researchInitialization) throw new Error("Profile target-code Resume requires the saved snapshot.");
  if (input.researchTargetCodePolicy) assertTargetCodePolicy(input.researchTargetCodePolicy);
  if (storedSnapshot?.profileTargetCode && input.researchTargetCodePolicy) {
    const saved = storedSnapshot.profileTargetCode.policy;
    const locked = input.researchTargetCodePolicy;
    if (saved.mode !== locked.mode || saved.version !== locked.version || saved.templatesSha256 !== locked.templatesSha256) throw new Error("Research target-code Resume policy drift from Experiment Lock.");
  }
  const profilePolicy = storedSnapshot?.profileTargetCode?.policy ?? (input.researchTargetCodePolicy
    ? structuredClone(input.researchTargetCodePolicy)
    : ((!existingSession || trainingInitialization) && input.targetCodeMode !== undefined ? targetCodePolicy(resolveTargetCodeMode(input.targetCodeMode)) : undefined));
  if (profilePolicy) { assertTargetCodePolicy(profilePolicy); await verifyTargetCodeTemplates(); }
  const renderProfileName = storedSnapshot?.profileTargetCode ? storedSnapshot.profileTargetCode.renderProfileName ?? undefined : storedSnapshot?.researchTargetCode ? storedSnapshot.identities?.aiIsBeDisplayName : input.profileName;
  if (targetCode) {
    assertTargetCodePolicy(targetCode);
    await verifyTargetCodeTemplates();
    if (!input.researchProjectId || input.operationKind !== "research_viewer" || sessionFocus || input.specialTask || input.researchConditionInstruction) throw new Error("Target-code rendering is restricted to one-pass Research RV Lite Extended.");
    const approved = getRvLite(input.sessionLanguage, "extended", input.protocol.contentSha256);
    if (input.protocol.variant !== "extended" || input.protocol.version !== approved.version || input.protocol.contentSha256 !== approved.contentSha256 || JSON.stringify(input.protocol.steps) !== JSON.stringify(approved.steps)) throw new Error("Target-code Research protocol drift.");
    if (input.resumeSession && !storedSnapshot?.researchTargetCode) throw new Error("Target-code Resume requires its saved rendering snapshot.");
    if (storedSnapshot?.researchTargetCode && JSON.stringify(storedSnapshot.researchTargetCode.policy) !== JSON.stringify(targetCode)) throw new Error("Target-code Resume mode/template mismatch.");
  }
  const steps = targetCode ? renderResearchTargetCodeSteps(input.protocol, renderProfileName, sessionCode, targetCode) : profilePolicy ? renderProfileTargetCodeSteps(input.protocol, renderProfileName, sessionCode, profilePolicy) : renderRvLiteSteps(input.protocol, renderProfileName, sessionCode);
  const researchTargetCode = targetCode ? { policy: structuredClone(targetCode), renderedPrompts: await Promise.all(steps.map(async content => ({ content, sha256: await sha256Text(content) }))) } : undefined;
  if (storedSnapshot?.researchTargetCode && JSON.stringify(storedSnapshot.researchTargetCode) !== JSON.stringify(researchTargetCode)) throw new Error("Target-code Resume rendered prompt/hash mismatch.");
  const profileTargetCode = profilePolicy ? { policy: structuredClone(profilePolicy), renderProfileName: renderProfileName ?? null, renderedPrompts: await Promise.all(steps.map(async content => ({ content, sha256: await sha256Text(content) }))) } : undefined;
  if (storedSnapshot?.profileTargetCode && JSON.stringify(storedSnapshot.profileTargetCode) !== JSON.stringify(profileTargetCode)) throw new Error("Profile target-code Resume rendered prompt/hash mismatch.");
  const viewerCodeMode = targetCode?.mode ?? profilePolicy?.mode ?? "with_code";
  const maxRetries = Math.max(0, Math.min(input.maxRetries ?? 2, 5));
  let activeViewerAttemptId: string | undefined;
  let activeViewerManualRetry = false;
  let activeResearchEvidence: {
    messages: ProviderMessage[];
    settings: Parameters<typeof buildResearchContextRequestEvidence>[1];
    metadata: Record<string, unknown>;
  } | undefined;
  let focusedPhysicalFailures=0;
  const chat = createProviderChatExecutor({ configuredRetries: () => activeViewerManualRetry ? 0 : maxRetries, operationId: "session.rv-lite", operationKind: input.operationKind, streamWorkflowContext: input.streamWorkflowContext ?? "rv_session", attempt: input.chat, onAttemptStart: async (context) => {
      if (!input.researchContext || !activeResearchEvidence) return;
      const requestEvidence = await buildResearchContextRequestEvidence(activeResearchEvidence.messages, activeResearchEvidence.settings);
      try {
        await input.repository.appendSessionEvent(sessionId, { eventType: RESEARCH_CONTEXT_REQUEST_EVIDENCE_EVENT, role: "controller", content: JSON.stringify(requestEvidence, null, 2), metadata: { ...activeResearchEvidence.metadata, operationId: context.operationId, logicalRequestId: context.logicalRequestId, physicalAttempt: context.physicalAttempt, physicalAttemptId: `${context.logicalRequestId}:${context.physicalAttempt}`, compositionSha256: input.researchContext.compositionSha256, messagesSha256: requestEvidence.messagesSha256 } });
      } catch (cause) {
        throw new ProviderCallError({ code: "configuration", message: `Research request evidence persistence failed before provider dispatch: ${cause instanceof Error ? cause.message : String(cause)}`, phase: "before_dispatch" }, { cause });
      }
    }, onAttemptFailure: async (cause, context) => {
      if(sessionFocus){focusedPhysicalFailures++;metrics=recordProviderRequest(metrics,undefined,0);}
      return input.repository.appendSessionEvent(sessionId, { eventType: "PROVIDER_ATTEMPT_FAILED", role: "controller", content: cause.message, metadata: { operationId: context.operationId, logicalRequestId: context.logicalRequestId, physicalAttempt: context.physicalAttempt, errorCode: cause.details.code, ...(activeViewerAttemptId ? { attemptId: activeViewerAttemptId } : {}), ...viewerFailureMetadata(cause) } }); } });
  const messages: ProviderMessage[] = input.researchContext
    ? researchContextProviderMessages(input.researchContext)
    : [
      ...(input.rvSystemPrompt?.content.trim() ? [{ role: "system" as const, content: input.rvSystemPrompt.content.trim() }] : []),
      ...(viewerNotesSystemBlock(input.viewerNotes, input.sessionLanguage) ? [{ role: "system" as const, content: viewerNotesSystemBlock(input.viewerNotes, input.sessionLanguage)! }] : []),
      ...(input.researchConditionInstruction?.content.trim() ? [{ role: "system" as const, content: `[LOCKED RESEARCH CONDITION INSTRUCTION]\n${input.researchConditionInstruction.content.trim()}` }] : []),
    ];
  const startedAtMs = Date.now();
  let metrics = await focusResumeMetrics(input.repository,input.resumeSession,sessionFocus);
  let transcript = "";
  const stopRun = (reason: string) => stop(input, sessionId, sessionCode, transcript, reason, metrics, startedAtMs);
  const runViewerCall = async (requestMessages: ProviderMessage[], onStreamEvent: ((event: ProviderStreamEvent) => void) | undefined, metadata: Record<string, unknown>) => {
    let durationMs = 0;
    metadata = {...metadata,...focusMetadata(sessionFocus,currentPassIndex)};
    assertTargetCodeAbsent(viewerCodeMode, sessionCode, requestMessages);
    const fingerprint = focusFingerprint(viewerRequestFingerprintInput(requestMessages),sessionFocus,currentPassIndex,effectiveSettings,input.providerConfig,input.model,input.sessionLanguage,input.protocol.contentSha256);
    const requestSha256 = await sha256Text(targetCode ? JSON.stringify({ fingerprint, targetCode }) : profilePolicy ? JSON.stringify({ fingerprint, profileTargetCode: profilePolicy }) : fingerprint);
    const stepId = buildViewerStepId("lite", metadata);
    const durable = input.resumeSession ? await resolveViewerResumeStart({ repository: input.repository, sessionId, stepKey: stepId, requestSha256 }) : { startRecoveryLevel: 0 as const };
    const durableMetadata = { ...metadata, stepId, requestSha256, ...(durable.resumeAuthorizationId ? { resumeAuthorizationId: durable.resumeAuthorizationId } : {}) };
    const sketchPolicy = sketchPolicyFor({ family: "rv-lite", role: "viewer", phase: "blind",
      prompt: Number(metadata.promptNumber), task: metadata.source === undefined ? "standard" : "special",
      variant: input.protocol.variant });
    const result = await callViewerWithOutputRecovery({
      model: input.model,
      baseSettings: effectiveSettings,
      operationKind: input.operationKind ?? "rv_session_viewer",
      messages: requestMessages,
      preserveConfiguredBudget: input.operationKind === "research_viewer" && !input.viewerOutputPolicy,
      ...(input.viewerOutputPolicy ? { lockedPolicy: input.viewerOutputPolicy } : {}),
      startRecoveryLevel: durable.startRecoveryLevel,
      priorEffectiveMaxOutputTokens: durable.priorEffectiveMaxOutputTokens,
      priorIncompleteReason: durable.priorIncompleteReason,
      sessionLanguage: input.sessionLanguage,
      sketchPolicy,
      abortSignal: input.signal,
      call: async (settings, semanticAttempt, dispatchAttempt) => {
        input.signal?.throwIfAborted();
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
        const requestStartedAt = Date.now();
        const failuresBefore=focusedPhysicalFailures;
        let reportedUsage: ProviderChatResponse["usage"] | undefined;
        try {
          let response = await runWithStreamingRepetitionGuard({
            sketchPolicy, parentSignal: input.signal, language: input.sessionLanguage,
            execute: async (signal, internalOnStreamEvent) => {
              const reply = await chat({ config: input.providerConfig, modelId: input.model.modelId,
                messages: requestMessages.map(message => ({ ...message })), settings,
                timeoutMs: input.requestTimeoutMs, signal, onStreamEvent, internalOnStreamEvent });
              reportedUsage = reply.usage;
              return reply;
            },
          });
          input.onStreamPreview?.(null);
          response = { ...response, usage: withEstimatedCost(response.usage, input.model) };
          const elapsed = Date.now() - requestStartedAt;
          durationMs += elapsed;
          metrics = recordProviderRequest(metrics, response.usage, elapsed);
          activeViewerAttemptId = undefined;
          activeViewerManualRetry = false;
          activeResearchEvidence = undefined;
          return response;
        } catch (cause) {
          input.onStreamPreview?.(null);
         
          if (sketchPolicy && reportedUsage && isStreamingRepetitionRunawayError(cause)) {
            cause.reportedUsage = withEstimatedCost(reportedUsage, input.model);
          }
          durationMs += Date.now() - requestStartedAt;
          if (!input.signal?.aborted && (!sessionFocus || focusedPhysicalFailures===failuresBefore)) metrics = recordProviderRequest(metrics, reportedUsage, Date.now() - requestStartedAt);
          if (!isStreamingRepetitionRunawayError(cause)) {
            const dispatchOutcome = viewerDispatchOutcome(cause);
            if (dispatchOutcome === "not_dispatched") await input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_ATTEMPT_NOT_DISPATCHED", role: "controller", metadata: { ...durableMetadata, ...dispatchAttempt } });
            await input.repository.appendSessionEvent(sessionId, { eventType: "PROVIDER_ERROR", role: "controller", content: cause instanceof Error ? cause.message : String(cause), metadata: { ...durableMetadata, attemptId: dispatchAttempt.attemptId, semanticAttempt, dispatchOutcome, ...viewerFailureMetadata(cause), requestDurationMs: Date.now() - requestStartedAt } });
          }
          activeViewerAttemptId = undefined;
          activeViewerManualRetry = false;
          activeResearchEvidence = undefined;
          throw cause;
        }
      },
      onRecoveryBlocked: (reason) => input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_RECOVERY_BLOCKED", role: "controller", metadata: { ...durableMetadata, reason } }),
      onIncompleteAttempt: (attempt) => input.repository.appendSessionEvent(sessionId, {
        eventType: "VIEWER_OUTPUT_INCOMPLETE",
        role: "assistant",
        content: attempt.content,
        metadata: { ...durableMetadata, ...viewerOutputAttemptMetadata(attempt) },
      }),
    });
    return { response: result.response, durationMs, acceptedMetadata: { ...focusMetadata(sessionFocus,currentPassIndex), stepId, ...viewerOutputAcceptedMetadata(result), ...(result.sketchTruncation ? { requestSha256, partial: true, sketchTruncation: result.sketchTruncation } : {}) } };
  };

  if (!input.resumeSession && !input.initializationExistingSession) {
    await input.repository.createRvSession({
      id: sessionId,
      workspaceId: input.workspaceId,
      profileId: input.profileId,
      sessionCode,
      runType: "automatic",
      targetId: input.automaticTarget?.id,
      researchProjectId: input.researchProjectId,
    });
    await input.repository.appendSessionEvent(sessionId, { eventType: "SESSION_CREATED", role: "controller", metadata: { sessionCode, protocolFamily: "rv-lite" } });
  }
  await input.repository.updateRvSessionState(sessionId, "Preflight");

  const frozenPostRevealOutputPolicy = input.postRevealOutputPolicy ?? storedSnapshot?.postRevealOutputPolicy;
  const snapshot: SessionSnapshot = {
    schemaVersion: 4,
    ...(researchTargetCode ? { researchTargetCode } : {}),
    ...(profileTargetCode ? { profileTargetCode } : {}),
    ...focusSnapshotFields(sessionFocus,input.providerConfig,input.model),
    sessionId,
    sessionCode,
    profileId: input.profileId,
    workspaceId: input.workspaceId,
    identities: {
      aiIsBeDisplayName: renderProfileName?.trim() || "AI IS-BE",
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
      variant: input.protocol.variant,
    },
    controllerPrompt: { id: "rv-lite-four-call-controller", version: "1.0.0", language: input.sessionLanguage },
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
    ...(renderSpecialTask(input.specialTask, input.sessionLanguage) ? {
      specialTask: {
        selectedOptions: input.specialTask?.selectedOptions ?? [],
        ...(input.specialTask?.customText?.trim() ? { customText: input.specialTask.customText.trim() } : {}),
        recipient: "viewer" as const,
        injectAfter: "rv_lite_step_3" as const,
      },
    } : {}),
    revealSource: input.automaticTarget ? "automatic" : "external",
    ...(input.automaticTarget ? { targetId: input.automaticTarget.id } : {}),
    ...(automaticReveal ? { automaticRevealHash: automaticReveal.hash } : {}),
    ...(input.researchProjectId ? { researchProjectId: input.researchProjectId } : {}),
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
  await input.onSessionCreated?.(sessionId, sessionCode);
  await input.repository.appendSessionEvent(sessionId, { eventType: "PREFLIGHT_COMPLETE", role: "controller", metadata: { viewerCalls: 4, mandatoryDeepeningInPrompt: 3, ...(input.researchContext ? { researchContextCompositionSha256: input.researchContext.compositionSha256 } : {}) } });
  notify(input, sessionId, sessionCode, "Preflight", transcript, undefined, undefined, metrics, startedAtMs);
  await input.repository.updateRvSessionState(sessionId, "BlindRunning");
  notify(input, sessionId, sessionCode, "BlindRunning", transcript, undefined, undefined, metrics, startedAtMs);

  for (const passIndex of focusPasses(sessionFocus)) {
    currentPassIndex=passIndex;
    const passStart=transcript.length;
    transcript=await startFocusPass(input.repository,sessionId,sessionFocus,passIndex,transcript,input.sessionLanguage);
    for (let index = 0; index < steps.length; index += 1) {
      const promptNumber = index + 1;
      if (input.signal?.aborted) return stopRun("USER STOP");
      const prompt = index===0?focusOpening(steps[index],sessionFocus,currentPassIndex,input.sessionLanguage,viewerCodeMode === "without_code" ? undefined : sessionCode):steps[index];
      messages.push({ role: "user", content: prompt });
      await input.repository.appendSessionEvent(sessionId, { eventType: "CONTROLLER_STEP", role: "controller", content: prompt, metadata: { ...focusMetadata(sessionFocus,currentPassIndex), promptNumber, protocolFamily: "rv-lite" } });
      notify(input, sessionId, sessionCode, "BlindRunning", transcript, promptNumber, undefined, metrics, startedAtMs);

      let response: ProviderChatResponse;
      let responseDurationMs = 0;
      let responseAcceptedMetadata: Record<string, unknown> = {};
      try {
        const recovered = await runViewerCall([...messages], createSessionStreamPreviewHandler({ sessionId, emit: input.onStreamPreview, role: "viewer", phase: promptNumber }), { promptNumber });
        response = recovered.response;
        responseDurationMs = recovered.durationMs;
        responseAcceptedMetadata = recovered.acceptedMetadata;
      } catch (cause) {
        if (input.signal?.aborted) return stopRun("USER STOP");
        const message = cause instanceof Error ? cause.message : String(cause);
        return stopRun(`AUTO-STOP: Viewer step incomplete or provider/API failure${message ? ` — ${message}` : ""}`);
      }

      // A completed provider reply racing STOP must still be checkpointed.
      // An interrupted sketch may only be accepted while this run is active.
      const partialSketch = responseAcceptedMetadata.partial === true;
      if (partialSketch && input.signal?.aborted) return stopRun("USER STOP");
      const rawResponseContent = response.content;
      const sanitized = partialSketch ? { content: rawResponseContent, truncated: false as const } : sanitizeRepetitiveOutput(rawResponseContent, input.sessionLanguage);
      response = { ...response, content: sanitized.content };
      const stopAfterSanitizedAnthropicTurn = (response.finishReason === "ascii_sketch_truncated" && continuationRoute?.transport === "anthropic-native") || requiresAnthropicContinuationStopAfterContentMutation(continuationRoute, rawResponseContent, response.content);
      if (sanitized.truncated) {
        const rawOutputSha256 = await sha256Text(rawResponseContent);
        await input.repository.appendSessionEvent(sessionId, {
          eventType: "OUTPUT_TRUNCATED_LOOP",
          role: "controller",
          content: sanitized.finding?.fragment,
          metadata: { ...focusMetadata(sessionFocus,currentPassIndex), promptNumber, rule: sanitized.finding?.rule, originalLength: sanitized.originalLength, retainedLength: sanitized.retainedLength, rawOutputSha256 },
        });
        await input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_INCOMPLETE", role: "assistant", content: sanitized.content, metadata: { ...focusMetadata(sessionFocus,currentPassIndex), promptNumber, ...responseAcceptedMetadata, accepted: false, reason: "repetition_runaway", originalLength: sanitized.originalLength, retainedLength: sanitized.retainedLength, rawOutputSha256 } });
        return stopRun("AUTO-STOP: Viewer output entered a clear repetition runaway; the partial result was not accepted.");
      }
      let continuationState;
      try {
        ({ state: continuationState } = await persistSessionAssistantResponse({ repository: input.repository, sessionId, response, providerConfig: input.providerConfig, model: input.model, route: stopAfterSanitizedAnthropicTurn || response.finishReason === "ascii_sketch_truncated" ? undefined : continuationRoute, event: { eventType: "VIEWER_RESPONSE", role: "assistant", content: response.content, metadata: { ...focusMetadata(sessionFocus,currentPassIndex), promptNumber, ...responseAcceptedMetadata, finishReason: response.finishReason, actualModel: response.actualModel ?? "unavailable", actualProvider: response.actualProvider ?? "unknown", providerRequestId: response.providerRequestId ?? "unavailable", usage: response.usage, usageAccuracy: response.usage.totalTokens !== undefined ? "reported" : "unavailable", requestDurationMs: responseDurationMs, ...(stopAfterSanitizedAnthropicTurn ? { continuationState: { status: "suppressed", code: "signed_turn_content_modified" } } : {}) } } }));
      } catch (cause) {
        if (cause instanceof SessionContinuationError) return stopRun(`AUTO-STOP: ${cause.message}`);
        throw cause;
      }
      appendAssistantMessageWithContinuation(messages, response.content, continuationState);
      transcript = appendRvLiteTranscript(transcript, promptNumber, focusTranscriptContent(prompt,sessionFocus), focusTranscriptContent(response.content,sessionFocus, response.finishReason === "ascii_sketch_truncated"), input.sessionLanguage, response.finishReason === "ascii_sketch_truncated");
      // The Viewer response is durably saved before any next model call.
      await input.repository.updatePreRevealTranscript(sessionId, transcript);
      notify(input, sessionId, sessionCode, "BlindRunning", transcript, promptNumber, undefined, metrics, startedAtMs);
      if (stopAfterSanitizedAnthropicTurn) return stopRun(ANTHROPIC_SANITIZED_TURN_AUTO_STOP_REASON);

      if (input.signal?.aborted) return stopRun("USER STOP");
      if (promptNumber === 3) {
        const specialTask = renderSpecialTask(input.specialTask, input.sessionLanguage);
        if (specialTask) {
          const taskPrompt = input.sessionLanguage === "pl"
            ? `SPECJALNE ZADANIE VIEWERA — wykonaj je teraz, po zakończeniu Kroku 3, używając wyłącznie neutralnych etykiet ślepej sesji:\n${specialTask}`
            : `SPECIAL VIEWER TASK — perform it now, after completing Step 3, using only neutral blind-session labels:\n${specialTask}`;
          messages.push({ role: "user", content: taskPrompt });
          await input.repository.appendSessionEvent(sessionId, { eventType: "SPECIAL_TASK_INJECTED", role: "controller", content: taskPrompt, metadata: { ...focusMetadata(sessionFocus,currentPassIndex), promptNumber, recipient: "viewer", injectAfter: "rv_lite_step_3" } });

          let taskResponse: ProviderChatResponse;
          let taskDurationMs = 0;
          let taskAcceptedMetadata: Record<string, unknown> = {};
          try {
            const recovered = await runViewerCall([...messages], createSessionStreamPreviewHandler({ sessionId, emit: input.onStreamPreview, role: "viewer", phase: promptNumber, source: "special_task" }), { promptNumber, source: "special_task" });
            taskResponse = recovered.response;
            taskDurationMs = recovered.durationMs;
            taskAcceptedMetadata = recovered.acceptedMetadata;
          } catch (cause) {
            if (input.signal?.aborted) return stopRun("USER STOP");
            const message = cause instanceof Error ? cause.message : String(cause);
            return stopRun(`AUTO-STOP: Viewer failed during Special Task${message ? ` — ${message}` : ""}`);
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
              metadata: { ...focusMetadata(sessionFocus,currentPassIndex), promptNumber, source: "special_task", rule: sanitizedTask.finding?.rule, originalLength: sanitizedTask.originalLength, retainedLength: sanitizedTask.retainedLength, rawOutputSha256 },
            });
            await input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_INCOMPLETE", role: "assistant", content: sanitizedTask.content, metadata: { ...focusMetadata(sessionFocus,currentPassIndex), promptNumber, source: "special_task", ...taskAcceptedMetadata, accepted: false, reason: "repetition_runaway", originalLength: sanitizedTask.originalLength, retainedLength: sanitizedTask.retainedLength, rawOutputSha256 } });
            return stopRun("AUTO-STOP: Viewer output entered a clear repetition runaway during Special Task; the partial result was not accepted.");
          }
          let taskContinuationState;
          try {
            ({ state: taskContinuationState } = await persistSessionAssistantResponse({ repository: input.repository, sessionId, response: taskResponse, providerConfig: input.providerConfig, model: input.model, route: stopAfterSanitizedAnthropicTask ? undefined : continuationRoute, event: { eventType: "VIEWER_SPECIAL_TASK_RESPONSE", role: "assistant", content: taskResponse.content, metadata: { ...focusMetadata(sessionFocus,currentPassIndex), promptNumber, ...taskAcceptedMetadata, finishReason: taskResponse.finishReason, actualModel: taskResponse.actualModel ?? "unavailable", actualProvider: taskResponse.actualProvider ?? "unknown", providerRequestId: taskResponse.providerRequestId ?? "unavailable", usage: taskResponse.usage, usageAccuracy: taskResponse.usage.totalTokens !== undefined ? "reported" : "unavailable", requestDurationMs: taskDurationMs, ...(stopAfterSanitizedAnthropicTask ? { continuationState: { status: "suppressed", code: "signed_turn_content_modified" } } : {}) } } }));
          } catch (cause) {
            if (cause instanceof SessionContinuationError) return stopRun(`AUTO-STOP: ${cause.message}`);
            throw cause;
          }
          appendAssistantMessageWithContinuation(messages, taskResponse.content, taskContinuationState);
          transcript = appendRvLiteSpecialTaskTranscript(transcript, focusTranscriptContent(taskPrompt,sessionFocus), focusTranscriptContent(taskResponse.content,sessionFocus), input.sessionLanguage);
          await input.repository.updatePreRevealTranscript(sessionId, transcript);
          notify(input, sessionId, sessionCode, "BlindRunning", transcript, promptNumber, undefined, metrics, startedAtMs);
          if (stopAfterSanitizedAnthropicTask) return stopRun(ANTHROPIC_SANITIZED_TURN_AUTO_STOP_REASON);
        }
      }
    }

  // STOP always wins, including the narrow boundary after Prompt 4 and before sealing/reveal.
    if (input.signal?.aborted) return stopRun("USER STOP");
    await completeFocusPass(input.repository,sessionId,sessionFocus,passIndex,transcript.slice(passStart));
  }

  if (input.signal?.aborted) return stopRun("USER STOP");
  const transcriptHash = await sha256Text(transcript);
  if (input.signal?.aborted) return stopRun("USER STOP");
  await input.repository.sealPreReveal(sessionId, transcript, transcriptHash);
  await input.repository.appendSessionEvent(sessionId, { eventType: "PRE_REVEAL_SEALED", role: "controller", metadata: { sha256: transcriptHash, metrics: snapshotSessionMetrics(metrics, startedAtMs) } });
  notify(input, sessionId, sessionCode, "AwaitingReveal", transcript, undefined, undefined, metrics, startedAtMs);
  if (input.signal?.aborted) return stopRun("USER STOP");
  if (!input.automaticTarget) return { sessionId, sessionCode, state: "AwaitingReveal", transcript };

  await input.repository.appendSessionEvent(sessionId, { eventType: "REVEAL_TRANSITION", role: "controller", content: [politeRevealTransition(input.sessionLanguage),focusFeedbackIntroduction(sessionFocus,input.sessionLanguage)].filter(Boolean).join("\n\n") });
  if (input.signal?.aborted) return stopRun("USER STOP");
  await input.repository.acceptReveal(sessionId, automaticReveal!);
  await input.repository.recordTargetUsage({ targetId: input.automaticTarget.id, profileId: input.profileId, researchProjectId: input.researchProjectId, sessionId });
  await input.repository.appendSessionEvent(sessionId, { eventType: "REVEAL_ACCEPTED", role: "controller", metadata: { source: "automatic_target", targetId: input.automaticTarget.id } });
  notify(input, sessionId, sessionCode, "Revealed", transcript, undefined, undefined, metrics, startedAtMs);
  return { sessionId, sessionCode, state: "Revealed", transcript };
}

export function appendRvLiteTranscript(current: string, promptNumber: number, prompt: string, content: string, language: InterfaceLanguage, preserveIndent = false): string {
  const visible = preserveIndent ? content.trimEnd() : content.trim();
  const block = language === "pl"
    ? `## RV Lite — krok ${promptNumber}\n\n### Dokładne polecenie kontrolera\n\n${prompt.trim()}\n\n### Odpowiedź Viewera\n\n${visible}`
    : `## RV Lite — Step ${promptNumber}\n\n### Exact controller instruction\n\n${prompt.trim()}\n\n### Viewer response\n\n${visible}`;
  return current ? `${current}\n\n${block}` : block;
}

export function appendRvLiteSpecialTaskTranscript(current: string, command: string, content: string, language: InterfaceLanguage): string {
  const block = language === "pl"
    ? `## RV Lite — zadanie specjalne po Kroku 3\n\n### Dokładne polecenie kontrolera\n\n${command.trim()}\n\n### Odpowiedź Viewera\n\n${content.trim()}`
    : `## RV Lite — Special Task after Step 3\n\n### Exact controller instruction\n\n${command.trim()}\n\n### Viewer response\n\n${content.trim()}`;
  return current ? `${current}\n\n${block}` : block;
}

function validate(input: AutomaticRvLiteRunInput): void {
  if (input.protocol.id !== "rv-lite" || input.protocol.steps.length !== 4) throw new Error("RV Lite requires the approved four-call bundled resource.");
  if (input.protocol.language !== input.sessionLanguage) throw new Error("RV Lite language must match Session Language.");
  if (input.model.providerConfigId !== input.providerConfig.id || input.model.provider !== input.providerConfig.provider) throw new Error("Model/provider route mismatch.");
  if (input.researchContext && (!input.researchProjectId || input.operationKind !== "research_viewer")) throw new Error("Frozen Research context is restricted to Research Viewer execution.");
  if (input.automaticTarget && !targetHasSupportedReveal(input.automaticTarget)) throw new Error("Automatic target requires a supported reveal description or image.");
}

async function stop(input: AutomaticRvLiteRunInput, sessionId: string, sessionCode: string, transcript: string, reason: string, metrics: SessionRequestMetrics, startedAtMs: number) {
  await input.repository.updateRvSessionState(sessionId, "Interrupted");
  await input.repository.appendSessionEvent(sessionId, { eventType: "SESSION_STOPPED", role: "controller", content: reason, metadata: { metrics: snapshotSessionMetrics(metrics, startedAtMs) } });
  notify(input, sessionId, sessionCode, "Interrupted", transcript, undefined, reason, metrics, startedAtMs);
  return { sessionId, sessionCode, state: "Interrupted" as const, transcript, stopReason: reason };
}

function notify(input: AutomaticRvLiteRunInput, sessionId: string, sessionCode: string, state: RvSessionState, transcript: string, phase?: number, stopReason?: string, metrics?: SessionRequestMetrics, startedAtMs?: number): void {
  input.onProgress?.({ sessionId, sessionCode, state, transcript, phase, stopReason, ...(metrics && startedAtMs !== undefined ? { metrics: snapshotSessionMetrics(metrics, startedAtMs) } : {}) });
}

export const runAutomaticRvLiteSession = (input: Parameters<typeof runAutomaticRvLiteSessionOwned>[0]) => withAutomaticWorkflow(input, runAutomaticRvLiteSessionOwned);
