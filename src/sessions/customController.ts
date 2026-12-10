import { withAutomaticWorkflow, withRvWorkflow } from "../application/workflowOwnership";
import { focusResumeMetrics, prepareSessionFocus, focusSnapshotFields, focusFingerprint, startFocusPass, completeFocusPass } from "./sessionFocusLifecycle";
import { focusFeedbackIntroduction, focusTranscriptContent, focusPasses, focusMetadata, focusOpening, type SessionFocusPlan } from "./sessionFocus";
import { resolveGenerationSettings } from "../providers/capabilities";
import { createProviderChatExecutor } from "../providers/requestExecutor";
import type { OperationKind } from "../providers/operationResourceProfiles";
import type { StreamWorkflowContext } from "../providers/streamPresentation";
import type { GenerationSettings, ProviderChatResponse, ProviderConfig, ProviderMessage, ProviderModel, ProviderStreamEvent } from "../providers/types";
import type { CustomProtocolVersion } from "../protocols/types";
import type { AppRepository } from "../storage/repository";
import { buildAutomaticTargetReveal, targetHasSupportedReveal } from "../targets/service";
import { APP_VERSION } from "../version";
import { createSessionCode } from "./sessionCode";
import type { TargetRecord } from "../targets/types";
import type { InterfaceLanguage, ViewerSystemPromptSnapshot } from "../types";
import { sha256Text, type SessionProgress } from "./controller";
import { emptySessionRequestMetrics, recordProviderRequest, snapshotSessionMetrics, type SessionRequestMetrics } from "./metrics";
import type { RevealInput, RvSession, RvSessionState, SessionContinuationRouteSnapshot, SessionSnapshot } from "./types";
import { withEstimatedCost } from "./costGuard";
import { sanitizeRepetitiveOutput } from "./repetitionGuard";
import { callViewerWithOutputRecovery, viewerOutputAcceptedMetadata, viewerOutputAttemptMetadata, viewerDispatchOutcome, viewerFailureMetadata, VIEWER_OUTPUT_INITIAL_TOKENS, VIEWER_OUTPUT_POLICY_VERSION, VIEWER_OUTPUT_RECOVERY_TOKENS } from "./viewerOutputRecovery";
import { buildViewerStepId, resolveViewerResumeStart, viewerRequestFingerprintInput } from "./viewerResumeLedger";
import {
  LOCKED_IDENTITY_VERSION,
  LOCKED_BASE_VOCABULARY_VERSION,
  lockedViewerIdentity,
  lockedViewerBaseVocabulary,
} from "../resources/systemPrompts";
import { viewerNotesSystemBlock } from "../aiCenter/viewerNotes";
import type { ViewerNotesSessionSnapshot } from "../aiCenter/types";
import { createSessionStreamPreviewHandler, type SessionStreamPreview } from "./streamingPreview";
import { isStreamingRepetitionRunawayError, runWithStreamingRepetitionGuard } from "./streamingRepetitionGuard";
import { ANTHROPIC_SANITIZED_TURN_AUTO_STOP_REASON, appendAssistantMessageWithContinuation, captureSessionContinuationRoute, persistSessionAssistantResponse, requiresAnthropicContinuationStopAfterContentMutation, SessionContinuationError, validateSessionContinuationBudget } from "./providerContinuation";

type CustomSessionRepository = Pick<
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

export interface AutomaticCustomRunInput {
  sessionFocus?: SessionFocusPlan;
  repository: CustomSessionRepository;
  workspaceId: string;
  profileId: string;
  aiIsBeDisplayName?: string;
  humanIsBeDisplayName?: string;
  providerConfig: ProviderConfig;
  model: ProviderModel;
  protocol: CustomProtocolVersion;
  sessionLanguage: InterfaceLanguage;
  requestedSettings: GenerationSettings;
  rvSystemPrompt?: ViewerSystemPromptSnapshot;
  viewerNotes?: ViewerNotesSessionSnapshot;
  resumeSession?: RvSession;
  resumeContinuationRoute?: SessionContinuationRouteSnapshot;
  automaticTarget?: TargetRecord;
  capturedAutomaticReveal?: RevealInput;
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
}

async function runAutomaticCustomSessionOwned(input: AutomaticCustomRunInput): Promise<{ sessionId: string; sessionCode: string; state: "AwaitingReveal" | "Revealed" | "Interrupted"; transcript: string; stopReason?: string }> {
  const sessionFocus=await prepareSessionFocus(input);
  let currentPassIndex:1|2=1;
  const originalProgress=input.onProgress;
  if(sessionFocus)input={...input,onProgress:p=>originalProgress?.({...p,passIndex:currentPassIndex,passCount:sessionFocus.second?2:1,stepCount:input.protocol.steps.length})};
  validate(input);
  const effectiveSettings = resolveGenerationSettings(input.model.capabilities, input.requestedSettings, { provider: input.model.provider });
  if (effectiveSettings.omitted.length) throw new Error(`Unsupported generation settings: ${effectiveSettings.omitted.join(", ")}`);
  const continuationRoute = input.resumeSession ? input.resumeContinuationRoute : captureSessionContinuationRoute(input.providerConfig, input.model);
  const automaticReveal = input.automaticTarget
    ? input.capturedAutomaticReveal ?? await buildAutomaticTargetReveal(input.automaticTarget, input.sessionLanguage)
    : undefined;
  const sessionId = input.resumeSession?.id ?? `session_${crypto.randomUUID()}`;
  const sessionCode = input.resumeSession?.sessionCode ?? createSessionCode(input.sessionCodePrefix);
  const maxRetries = Math.max(0, Math.min(input.maxRetries ?? 2, 5));
  let activeViewerAttemptId: string | undefined;
  let activeViewerManualRetry = false;
  let focusedPhysicalFailures=0;
  const chat = createProviderChatExecutor({ configuredRetries: () => activeViewerManualRetry ? 0 : maxRetries, operationId: "session.custom", operationKind: input.operationKind ?? "rv_session_viewer", streamWorkflowContext: input.streamWorkflowContext ?? "rv_session", attempt: input.chat, onAttemptFailure: async (cause, context) => {
      if(sessionFocus){focusedPhysicalFailures++;metrics=recordProviderRequest(metrics,undefined,0);}
      return input.repository.appendSessionEvent(sessionId, { eventType: "PROVIDER_ATTEMPT_FAILED", role: "controller", content: cause.message, metadata: { operationId: context.operationId, logicalRequestId: context.logicalRequestId, physicalAttempt: context.physicalAttempt, errorCode: cause.details.code, ...(activeViewerAttemptId ? { attemptId: activeViewerAttemptId } : {}), ...viewerFailureMetadata(cause) } }); } });
  const messages: ProviderMessage[] = [
    ...(input.protocol.systemPrompt ? [{ role: "system" as const, content: input.protocol.systemPrompt }] : []),
    ...(input.rvSystemPrompt?.content.trim() ? [{ role: "system" as const, content: input.rvSystemPrompt.content.trim() }] : []),
    ...(viewerNotesSystemBlock(input.viewerNotes, input.sessionLanguage) ? [{ role: "system" as const, content: viewerNotesSystemBlock(input.viewerNotes, input.sessionLanguage)! }] : []),
  ];
  const startedAtMs = Date.now();
  let metrics = await focusResumeMetrics(input.repository,input.resumeSession,sessionFocus);
  let transcript = "";
  const stopRun = (reason: string) => stop(input, sessionId, sessionCode, transcript, reason, metrics, startedAtMs);
  const runViewerCall = async (requestMessages: ProviderMessage[], onStreamEvent: ((event: ProviderStreamEvent) => void) | undefined, metadata: Record<string, unknown>) => {
    let durationMs = 0;
    metadata = {...metadata,...focusMetadata(sessionFocus,currentPassIndex)};
    const requestSha256 = await sha256Text(focusFingerprint(viewerRequestFingerprintInput(requestMessages),sessionFocus,currentPassIndex,effectiveSettings,input.providerConfig,input.model,input.sessionLanguage,input.protocol.contentHash));
    const stepId = buildViewerStepId("custom", metadata);
    const durable = input.resumeSession ? await resolveViewerResumeStart({ repository: input.repository, sessionId, stepKey: stepId, requestSha256 }) : { startRecoveryLevel: 0 as const };
    const durableMetadata = { ...metadata, stepId, requestSha256, ...(durable.resumeAuthorizationId ? { resumeAuthorizationId: durable.resumeAuthorizationId } : {}) };
    const result = await callViewerWithOutputRecovery({
      model: input.model, baseSettings: effectiveSettings, operationKind: input.operationKind ?? "rv_session_viewer", messages: requestMessages,
      preserveConfiguredBudget: input.operationKind === "research_viewer",
      startRecoveryLevel: durable.startRecoveryLevel,
      priorEffectiveMaxOutputTokens: durable.priorEffectiveMaxOutputTokens,
      priorIncompleteReason: durable.priorIncompleteReason,
      sessionLanguage: input.sessionLanguage,
      abortSignal: input.signal,
      call: async (settings, semanticAttempt, dispatchAttempt) => {
        validateSessionContinuationBudget(requestMessages);
        await input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_ATTEMPT_STARTED", role: "controller", metadata: { ...durableMetadata, ...dispatchAttempt } });
        activeViewerAttemptId = dispatchAttempt.attemptId;
        activeViewerManualRetry = Boolean(durable.resumeAuthorizationId);
        const started = Date.now();
        const failuresBefore=focusedPhysicalFailures;
        try {
          let response = await runWithStreamingRepetitionGuard({ parentSignal: input.signal, language: input.sessionLanguage, execute: (signal, internalOnStreamEvent) => chat({ config: input.providerConfig, modelId: input.model.modelId, messages: requestMessages.map((message) => ({ ...message })), settings, timeoutMs: input.requestTimeoutMs, signal, onStreamEvent, internalOnStreamEvent }) });
          input.onStreamPreview?.(null);
          response = { ...response, usage: withEstimatedCost(response.usage, input.model) };
          const elapsed = Date.now() - started; durationMs += elapsed; metrics = recordProviderRequest(metrics, response.usage, elapsed);
          activeViewerAttemptId = undefined;
          activeViewerManualRetry = false;
          return response;
        } catch (cause) {
          input.onStreamPreview?.(null);
          if (!input.signal?.aborted && (!sessionFocus || focusedPhysicalFailures===failuresBefore)) metrics = recordProviderRequest(metrics, undefined, Date.now() - started);
          if (!isStreamingRepetitionRunawayError(cause)) {
            const dispatchOutcome = viewerDispatchOutcome(cause);
            if (dispatchOutcome === "not_dispatched") await input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_ATTEMPT_NOT_DISPATCHED", role: "controller", metadata: { ...durableMetadata, ...dispatchAttempt } });
            await input.repository.appendSessionEvent(sessionId, { eventType: "PROVIDER_ERROR", role: "controller", content: cause instanceof Error ? cause.message : String(cause), metadata: { ...durableMetadata, attemptId: dispatchAttempt.attemptId, semanticAttempt, dispatchOutcome, ...viewerFailureMetadata(cause), requestDurationMs: Date.now() - started } });
          }
          activeViewerAttemptId = undefined;
          activeViewerManualRetry = false;
          throw cause;
        }
      },
      onRecoveryBlocked: (reason) => input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_RECOVERY_BLOCKED", role: "controller", metadata: { ...durableMetadata, reason } }),
      onIncompleteAttempt: (attempt) => input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_INCOMPLETE", role: "assistant", content: attempt.content, metadata: { ...durableMetadata, ...viewerOutputAttemptMetadata(attempt) } }),
    });
    return { response: result.response, durationMs, acceptedMetadata: { ...focusMetadata(sessionFocus,currentPassIndex), stepId, ...viewerOutputAcceptedMetadata(result) } };
  };

  await input.repository.createRvSession({
    id: sessionId,
    workspaceId: input.workspaceId,
    profileId: input.profileId,
    sessionCode,
    runType: "automatic",
    targetId: input.automaticTarget?.id,
  });
  await input.repository.appendSessionEvent(sessionId, { eventType: "SESSION_CREATED", role: "controller", metadata: { sessionCode, protocolFamily: "custom" } });
  await input.repository.updateRvSessionState(sessionId, "Preflight");

  const fullProtocol = JSON.stringify({ systemPrompt: input.protocol.systemPrompt ?? "", steps: input.protocol.steps });
  const snapshot: SessionSnapshot = {
    schemaVersion: 4,
    ...focusSnapshotFields(sessionFocus,input.providerConfig,input.model),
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
    viewerOutputPolicy: { version: VIEWER_OUTPUT_POLICY_VERSION, initialTokens: VIEWER_OUTPUT_INITIAL_TOKENS, recoveryTokens: VIEWER_OUTPUT_RECOVERY_TOKENS, preserveConfiguredBudget: input.operationKind === "research_viewer" },
    sessionLanguage: input.sessionLanguage,
    protocol: {
      id: input.protocol.protocolId,
      version: input.protocol.version,
      language: input.protocol.language,
      contentSha256: input.protocol.contentHash,
      fullContent: fullProtocol,
    },
    controllerPrompt: { id: "custom-protocol-controller", version: "1.0.0", language: input.sessionLanguage },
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
    ...(automaticReveal ? { automaticRevealHash: automaticReveal.hash } : {}),
    applicationVersion: APP_VERSION,
    createdAt: new Date().toISOString(),
  };
  await input.repository.saveSessionSnapshot(sessionId, snapshot, await sha256Text(JSON.stringify(snapshot)));
  await input.repository.appendSessionEvent(sessionId, { eventType: "PREFLIGHT_COMPLETE", role: "controller", metadata: { ...focusMetadata(sessionFocus,currentPassIndex), stepCount: input.protocol.steps.length } });
  notify(input, sessionId, sessionCode, "Preflight", transcript, undefined, undefined, metrics, startedAtMs);
  await input.repository.updateRvSessionState(sessionId, "BlindRunning");
  notify(input, sessionId, sessionCode, "BlindRunning", transcript, undefined, undefined, metrics, startedAtMs);

  for (const passIndex of focusPasses(sessionFocus)) {
    currentPassIndex=passIndex;
    const passStart=transcript.length;
    transcript=await startFocusPass(input.repository,sessionId,sessionFocus,passIndex,transcript,input.sessionLanguage);
    for (let index = 0; index < input.protocol.steps.length; index += 1) {
      const step = index + 1;
      if (input.signal?.aborted) return stopRun("USER STOP");
      const originalPrompt=input.protocol.steps[index].replaceAll("{{SESSION_CODE}}",sessionCode);
      const prompt=index===0?focusOpening(originalPrompt,sessionFocus,currentPassIndex,input.sessionLanguage,sessionCode):originalPrompt;
      messages.push({ role: "user", content: prompt });
      await input.repository.appendSessionEvent(sessionId, { eventType: "CONTROLLER_STEP", role: "controller", content: prompt, metadata: { ...focusMetadata(sessionFocus,currentPassIndex), step, customProtocol: input.protocol.versionId } });
      notify(input, sessionId, sessionCode, "BlindRunning", transcript, step, undefined, metrics, startedAtMs);

      let response: ProviderChatResponse;
      let responseDurationMs = 0;
      let responseAcceptedMetadata: Record<string, unknown> = {};
      try {
        const recovered = await runViewerCall([...messages], createSessionStreamPreviewHandler({ sessionId, emit: input.onStreamPreview, role: "viewer", phase: step }), { step });
        response = recovered.response; responseDurationMs = recovered.durationMs; responseAcceptedMetadata = recovered.acceptedMetadata;
      } catch (cause) {
        if (input.signal?.aborted) return stopRun("USER STOP");
        const message = cause instanceof Error ? cause.message : String(cause);
        return stopRun(`AUTO-STOP: Viewer step incomplete or provider/API failure${message ? ` — ${message}` : ""}`);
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
          metadata: { ...focusMetadata(sessionFocus,currentPassIndex), step, rule: sanitized.finding?.rule, originalLength: sanitized.originalLength, retainedLength: sanitized.retainedLength, rawOutputSha256 },
        });
        await input.repository.appendSessionEvent(sessionId, { eventType: "VIEWER_OUTPUT_INCOMPLETE", role: "assistant", content: sanitized.content, metadata: { ...focusMetadata(sessionFocus,currentPassIndex), step, ...responseAcceptedMetadata, accepted: false, reason: "repetition_runaway", originalLength: sanitized.originalLength, retainedLength: sanitized.retainedLength, rawOutputSha256 } });
        return stopRun("AUTO-STOP: Viewer output entered a clear repetition runaway; the partial result was not accepted.");
      }
      let continuationState;
      try {
        ({ state: continuationState } = await persistSessionAssistantResponse({ repository: input.repository, sessionId, response, providerConfig: input.providerConfig, model: input.model, route: stopAfterSanitizedAnthropicTurn ? undefined : continuationRoute, event: { eventType: "VIEWER_RESPONSE", role: "assistant", content: response.content, metadata: { ...focusMetadata(sessionFocus,currentPassIndex), step, ...responseAcceptedMetadata, finishReason: response.finishReason, actualModel: response.actualModel ?? "unavailable", actualProvider: response.actualProvider ?? "unknown", providerRequestId: response.providerRequestId ?? "unavailable", usage: response.usage, usageAccuracy: response.usage.totalTokens !== undefined ? "reported" : "unavailable", requestDurationMs: responseDurationMs, ...(stopAfterSanitizedAnthropicTurn ? { continuationState: { status: "suppressed", code: "signed_turn_content_modified" } } : {}) } } }));
      } catch (cause) {
        if (cause instanceof SessionContinuationError) return stopRun(`AUTO-STOP: ${cause.message}`);
        throw cause;
      }
      appendAssistantMessageWithContinuation(messages, response.content, continuationState);
      transcript = appendStepTranscript(transcript, step, focusTranscriptContent(prompt,sessionFocus), focusTranscriptContent(response.content,sessionFocus), input.sessionLanguage);
      await input.repository.updatePreRevealTranscript(sessionId, transcript);
      notify(input, sessionId, sessionCode, "BlindRunning", transcript, step, undefined, metrics, startedAtMs);
      if (stopAfterSanitizedAnthropicTurn) return stopRun(ANTHROPIC_SANITIZED_TURN_AUTO_STOP_REASON);
    }

    if (input.signal?.aborted) return stopRun("USER STOP");
    await completeFocusPass(input.repository,sessionId,sessionFocus,passIndex,transcript.slice(passStart));
  }

  if (input.signal?.aborted) return stopRun("USER STOP");
  const transcriptHash = await sha256Text(transcript);
  await input.repository.sealPreReveal(sessionId, transcript, transcriptHash);
  await input.repository.appendSessionEvent(sessionId, { eventType: "PRE_REVEAL_SEALED", role: "controller", metadata: { sha256: transcriptHash, metrics: snapshotSessionMetrics(metrics, startedAtMs) } });
  notify(input, sessionId, sessionCode, "AwaitingReveal", transcript, undefined, undefined, metrics, startedAtMs);
  if (input.signal?.aborted) return stopRun("USER STOP");
  if (!input.automaticTarget) return { sessionId, sessionCode, state: "AwaitingReveal", transcript };

  await input.repository.acceptReveal(sessionId, automaticReveal!);
  await input.repository.recordTargetUsage({ targetId: input.automaticTarget.id, profileId: input.profileId, sessionId });
  await input.repository.appendSessionEvent(sessionId, { eventType: "REVEAL_ACCEPTED", role: "controller", metadata: { source: "automatic_target", targetId: input.automaticTarget.id } });
  notify(input, sessionId, sessionCode, "Revealed", transcript, undefined, undefined, metrics, startedAtMs);
  return { sessionId, sessionCode, state: "Revealed", transcript };
}

export function appendStepTranscript(current: string, step: number, prompt: string, content: string, language: InterfaceLanguage): string {
  const block = language === "pl"
    ? `## Protokół własny — krok ${step}\n\n### Dokładne polecenie kontrolera\n\n${prompt.trim()}\n\n### Odpowiedź Viewera\n\n${content.trim()}`
    : `## Custom protocol — Step ${step}\n\n### Exact controller instruction\n\n${prompt.trim()}\n\n### Viewer response\n\n${content.trim()}`;
  return current ? `${current}\n\n${block}` : block;
}

function validate(input: AutomaticCustomRunInput): void {
  if (input.protocol.language !== input.sessionLanguage) throw new Error("Custom Protocol language must match Session Language.");
  if (input.protocol.steps.length < 1 || input.protocol.steps.length > 20) throw new RangeError("Custom Protocol requires 1–20 steps.");
  if (input.model.providerConfigId !== input.providerConfig.id || input.model.provider !== input.providerConfig.provider) throw new Error("Model/provider route mismatch.");
  if (input.automaticTarget && !targetHasSupportedReveal(input.automaticTarget)) throw new Error("Automatic target requires a supported reveal description or image.");
}

async function stop(input: AutomaticCustomRunInput, sessionId: string, sessionCode: string, transcript: string, reason: string, metrics: SessionRequestMetrics, startedAtMs: number) {
  await input.repository.updateRvSessionState(sessionId, "Interrupted");
  await input.repository.appendSessionEvent(sessionId, { eventType: "SESSION_STOPPED", role: "controller", content: reason, metadata: { metrics: snapshotSessionMetrics(metrics, startedAtMs) } });
  notify(input, sessionId, sessionCode, "Interrupted", transcript, undefined, reason, metrics, startedAtMs);
  return { sessionId, sessionCode, state: "Interrupted" as const, transcript, stopReason: reason };
}

function notify(input: AutomaticCustomRunInput, sessionId: string, sessionCode: string, state: RvSessionState, transcript: string, phase?: number, stopReason?: string, metrics?: SessionRequestMetrics, startedAtMs?: number): void {
  input.onProgress?.({ sessionId, sessionCode, state, transcript, phase, stopReason, ...(metrics && startedAtMs !== undefined ? { metrics: snapshotSessionMetrics(metrics, startedAtMs) } : {}) });
}

export const runAutomaticCustomSession = (input: Parameters<typeof runAutomaticCustomSessionOwned>[0]) => withAutomaticWorkflow(input, runAutomaticCustomSessionOwned);
