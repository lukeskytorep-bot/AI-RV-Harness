import { rememberThinking } from "../providers/displayThinking";
import { assertSessionTargetCodeBinding, validateSessionTargetCodeContract } from "./targetCodeContract";
import { assertTargetCodeAbsent } from "../domain/targetCodeMode";
import { restoreTelepathicTargetCode } from "./telepathicTargetCode";
import { assertCapturedMonitorConnection } from "./monitorConnectionIdentity";
import type { SessionSnapshot } from "./types";
import { newRunGenerationSettings } from "../providers/customCompatibility";
import { withPostRevealReceipt, postRevealReceiptRoute, releasePostRevealReceipt, PostRevealCheckpointError, isPostRevealCheckpointFailure } from "./postRevealReceipt";
import { classifyProviderFailure, providerAttemptOutcomes } from "../providers/responseEvidence";
import { withRvWorkflow } from "../application/workflowOwnership";
import { inheritAbortOwnership, assertAbortOwnership } from "../application/abortOwnership";
import { focusFeedbackIntroduction } from "./sessionFocus";
import { loadRevealImageForJudge } from "../artifacts/native";
import { resolveGenerationSettings } from "../providers/capabilities";
import { executeProviderChat, ProviderExecutionError } from "../providers/requestExecutor";
import { ProviderCallError } from "../providers/providerError";
import type { StreamWorkflowContext } from "../providers/streamPresentation";
import type { ProviderChatResponse, ProviderConfig, ProviderMessage, ProviderModel } from "../providers/types";
import type { AppRepository } from "../storage/repository";
import { parsePostRevealTranscript } from "./postRevealTranscript";
import type { InterfaceLanguage } from "../types";
import { buildEffectiveMonitorPrompt } from "../resources/systemPrompts";
import { politeRevealTransition } from "./courtesy";
import { analyticalBudgetPolicyForSnapshot, analyticalOutputBudget, callWithAnalyticalOutputRecovery, isOutputLimitFailure, type AnalyticalBudgetPolicy } from "../providers/outputRecovery";
import { appendPostRevealReviewCheckpoint, getPostRevealReviewRecoveryState, hasPendingAutomaticViewerInstruction } from "./postRevealRecovery";
import { captureSessionContinuationState, hydrateSessionMessageContinuation, validateFrozenSessionContinuationRoute, validateSessionContinuationBudget } from "./providerContinuation";

type PostRevealContinuationRepository = Pick<AppRepository, "appendPostRevealTurnWithProviderState" | "listSessionEvents" | "getSessionEventProviderState">;
type PostRevealRepository = Pick<AppRepository, "appendPostRevealTurn" | "getReveal" | "getSessionSnapshot" | "getViewerEvidence" | "listTargetClarifications">
  & Partial<PostRevealContinuationRepository & Pick<AppRepository, "getRvSession">>;

/** Validate Telepathic evidence before either post-Reveal path can prepare a provider request. */
async function restorePostRevealTelepathicTargetCode(repository: PostRevealRepository, sessionId: string, snapshot: SessionSnapshot) {
  if (snapshot.protocol?.id !== "telepathic-protocol" && snapshot.telepathicProfileTargetCode === undefined) return undefined;
  const session = await repository.getRvSession?.(sessionId);
  if (!session || session.id !== sessionId) throw new Error("The saved Telepathic session is required for post-Reveal target-code validation.");
  return restoreTelepathicTargetCode(snapshot, session);
}

function assertPostRevealTargetCode(snapshot: SessionSnapshot, telepathic: Awaited<ReturnType<typeof restorePostRevealTelepathicTargetCode>>, messages: ProviderMessage[]): void {
  for (const captured of [snapshot.profileTargetCode, snapshot.researchTargetCode, snapshot.rcpProfileTargetCode, telepathic]) {
    if (captured) assertTargetCodeAbsent(captured.policy.mode, snapshot.sessionCode, messages);
  }
}


/** A provider failure in optional Training Review, not a storage/ownership failure. */
export class OptionalTrainingReviewUnavailable extends Error {}


function frozenSupportsExactReasoningMaxTokens(capabilitySnapshot?: Record<string, unknown>): boolean {
  const reasoning = capabilitySnapshot?.reasoning;
  return Boolean(reasoning && typeof reasoning === "object" && !Array.isArray(reasoning) && (reasoning as Record<string, unknown>).supportsMaxTokens === true);
}

function postRevealOutputRecoveryInstruction(language: InterfaceLanguage): string {
  return language === "pl"
    ? "To jest druga próba, ponieważ poprzednia odpowiedź zakończyła się po wykorzystaniu dostępnego limitu bez kompletnej odpowiedzi finalnej. Skup się wyłącznie na wymaganej analizie zakończonej sesji i zwróć kompletną odpowiedź finalną. Nie rozszerzaj analizy o dodatkowe zadania ani nie przepisuj zapieczętowanego materiału blind."
    : "This is the second attempt because the previous response exhausted the available output limit without producing a complete final answer. Focus only on the required analysis of the completed session and return a complete final answer. Do not expand the analysis into additional tasks or rewrite the sealed blind material.";
}

async function sendPostRevealTurnOwned(input: {
  repository: PostRevealRepository;
  sessionId: string;
  existingTranscript: string;
  providerConfig: ProviderConfig;
  model: ProviderModel;
  content: string;
  timeoutMs?: number;
  maxRetries?: number;
  signal?: AbortSignal;
  streamWorkflowContext?: StreamWorkflowContext;
  reuseExistingUserTurn?: boolean;
  onProviderAttemptStart?: () => void | Promise<void>;
  budgetPolicy?: AnalyticalBudgetPolicy;
  chat?: (request: { config: ProviderConfig; modelId: string; messages: ProviderMessage[]; settings: ReturnType<typeof resolveGenerationSettings>; timeoutMs?: number; signal?: AbortSignal }) => Promise<ProviderChatResponse>;
}): Promise<{ transcript: string; response: ProviderChatResponse }> {
  const content = input.content.trim();
  if (!content) throw new Error("Post-reveal message cannot be empty.");

  const [snapshot, reveal, evidence, clarifications] = await Promise.all([
    input.repository.getSessionSnapshot(input.sessionId),
    input.repository.getReveal(input.sessionId),
    input.repository.getViewerEvidence(input.sessionId),
    input.repository.listTargetClarifications(input.sessionId),
  ]);
  if (!snapshot || !reveal) throw new Error("Sealed session snapshot and Reveal are required for post-reveal discussion.");
  await validateSessionTargetCodeContract(snapshot, input.sessionId);
  if (snapshot.schemaVersion === 5) {
    const session = await input.repository.getRvSession?.(input.sessionId);
    if (!session) throw new Error("Saved session is required for target-code validation.");
    assertSessionTargetCodeBinding(snapshot, session);
  }
  const telepathicTargetCode = await restorePostRevealTelepathicTargetCode(input.repository, input.sessionId, snapshot);
  const budgetPolicy = snapshot.researchProjectId ? analyticalBudgetPolicyForSnapshot(snapshot.postRevealOutputPolicy) : input.budgetPolicy;
  if (snapshot.providerConfigId !== input.providerConfig.id || snapshot.modelId !== input.model.modelId) {
    throw new Error("Post-reveal discussion must use the Viewer route captured in the Session Snapshot.");
  }
  const frozenContinuationRoute = validateFrozenSessionContinuationRoute(snapshot, input.providerConfig, input.model);
  // Anthropic preserved-thinking binds signed blocks to the exact earlier prefix.
  // Post-Reveal can legitimately gain supplementary clarifications between turns,
  // so Anthropic continuation remains text-only here until that prefix is frozen.
  const continuationRoute = frozenContinuationRoute?.transport === "anthropic-native" ? undefined : frozenContinuationRoute;
  if (continuationRoute && (!input.repository.listSessionEvents || !input.repository.getSessionEventProviderState || !input.repository.appendPostRevealTurnWithProviderState)) {
    throw new Error("The repository cannot restore the frozen provider continuation state required by this post-Reveal conversation.");
  }
  const continuationRepository: PostRevealContinuationRepository | undefined = continuationRoute ? {
    listSessionEvents: input.repository.listSessionEvents!.bind(input.repository),
    getSessionEventProviderState: input.repository.getSessionEventProviderState!.bind(input.repository),
    appendPostRevealTurnWithProviderState: input.repository.appendPostRevealTurnWithProviderState!.bind(input.repository),
  } : undefined;

  const imageArtifacts = (reveal.artifactManifest ?? []).filter((artifact) => artifact.mimeType.startsWith("image/"));
  if (imageArtifacts.length && (!input.model.capabilities.supportsVision || !input.model.capabilities.inputModalities.includes("image"))) {
    throw new Error("The original Viewer route cannot receive this image Reveal for post-reveal discussion.");
  }
  const images = await Promise.all(imageArtifacts.map(loadRevealImageForJudge));
  const language = snapshot.sessionLanguage;
  const system = language === "pl"
    ? "To jest wyłącznie rozmowa PO REVEALU. Zapieczętowany materiał pre-reveal jest historycznym dowodem i nie wolno go przepisywać ani przedstawiać nowych obserwacji jako danych z części blind. Możesz porównywać feedback z istniejącym materiałem i omawiać sesję wprost jako analizę po feedbacku."
    : "This is a POST-REVEAL discussion only. The sealed pre-reveal material is historical evidence and must never be rewritten or supplemented with new claims presented as blind data. You may compare feedback with the existing evidence and discuss the session explicitly as after-feedback analysis.";
  const revealText = [
    focusFeedbackIntroduction(snapshot.sessionFocus,language),
    `[SEALED PRE-REVEAL EVIDENCE — READ ONLY]\n${evidence}`,
    `[ACCEPTED REVEAL]\n${reveal.text?.trim() || "(image Reveal attached)"}`,
    clarifications.length ? `[SUPPLEMENTARY TARGET CLARIFICATIONS — POST-REVEAL ONLY]\n${clarifications.map((item) => item.content).join("\n\n")}` : "",
  ].filter(Boolean).join("\n\n");
  const messages: ProviderMessage[] = [
    { role: "system", content: system },
    { role: "user", content: revealText, ...(images.length ? { images } : {}) },
  ];
  const postRevealAssistantEvents = continuationRepository
    ? (await continuationRepository.listSessionEvents(input.sessionId))
      .filter((event) => event.eventType === "POST_REVEAL_ASSISTANT" && event.content?.trim())
      .sort((left, right) => left.sequenceNumber - right.sequenceNumber)
    : [];
  let assistantIndex = 0;
  for (const turn of parsePostRevealTranscript(input.existingTranscript)) {
    if (turn.role === "monitor") {
      messages.push({ role: "user", content: `[AI MONITOR POST-REVEAL REVIEW]\n${turn.content}` });
    } else if (turn.role === "assistant") {
      const event = postRevealAssistantEvents[assistantIndex++];
      const message: ProviderMessage = { role: "assistant", content: turn.content };
      if (continuationRoute && !event) {
        throw new Error("Post-Reveal transcript contains an assistant turn without a matching persisted Session event.");
      }
      messages.push(event ? await hydrateSessionMessageContinuation({ repository: continuationRepository!, snapshot, config: input.providerConfig, model: input.model, event, message }) : message);
    } else {
      messages.push({ role: "user", content: turn.content });
    }
  }
  if (continuationRoute && assistantIndex !== postRevealAssistantEvents.length) {
    throw new Error("Post-Reveal Session events do not match the persisted assistant transcript turns.");
  }
  if (!input.reuseExistingUserTurn) messages.push({ role: "user", content });
  assertPostRevealTargetCode(snapshot, telepathicTargetCode, messages);
  validateSessionContinuationBudget(messages);
  analyticalOutputBudget({ model: input.model, messages, operationKind: "post_reveal_viewer", attempt: 0, ...(budgetPolicy ? { budgetPolicy } : {}) });
  if (!input.reuseExistingUserTurn) await input.repository.appendPostRevealTurn(input.sessionId, "user", content);
  const automaticTrainingReview = supportedAutomaticPostRevealReviewRequests(language).includes(content);
  const response = await withPostRevealReceipt({ repository: input.repository, sessionId: input.sessionId, stage: "viewer", automatic: automaticTrainingReview,
    signature: { messages, route: postRevealReceiptRoute(input.providerConfig, input.model), settings: snapshot.generationSettings?.requested, budgetPolicy }, requiresProviderState: Boolean(continuationRoute),
    send: async () => (await callWithAnalyticalOutputRecovery({
    signal: input.signal,
    model: input.model,
    messages,
    operationKind: "post_reveal_viewer",
    requestedSettings: snapshot.generationSettings?.requested,
    ...(budgetPolicy ? { budgetPolicy } : {}),
    ...(automaticTrainingReview ? { recoveryInstruction: postRevealOutputRecoveryInstruction(language), recoveryReasoningMaxTokens: 10_000, recoveryReasoningMaxTokensSupported: frozenSupportsExactReasoningMaxTokens(snapshot.capabilitySnapshot), allowOpenRouterEndpointRecoveryEscalation: true } : {}),
    call: (settings, _attempt, attemptMessages) => {
      assertPostRevealTargetCode(snapshot, telepathicTargetCode, attemptMessages);
      return executeProviderChat({
        config: input.providerConfig,
        modelId: input.model.modelId,
        messages: attemptMessages,
        settings,
        timeoutMs: input.timeoutMs,
        signal: input.signal,
        configuredRetries: input.maxRetries,
        operationId: "post-reveal.viewer",
        rvActivity: `${snapshot.protocol?.id === "telepathic-protocol" || snapshot.telepathicProfileTargetCode !== undefined ? "telepathy" : "rv"}/${assistantIndex ? "post_chat" : "reveal"}`,
        ...(automaticTrainingReview ? { operationKind: "post_reveal_viewer" as const } : {}),
        streamWorkflowContext: input.streamWorkflowContext,
        attempt: input.chat,
        ...(input.onProviderAttemptStart ? { onAttemptStart: () => input.onProviderAttemptStart?.() } : {}),
      });
    },
  })).response });
  let transcript: string;
  try {
  if (continuationRoute) {
    const captured = captureSessionContinuationState({ response, providerConfig: input.providerConfig, model: input.model, route: continuationRoute });
    if (captured.issue) {
      transcript = await input.repository.appendPostRevealTurn(input.sessionId, "assistant", response.content, {
        continuationState: { status: "invalid", code: captured.issue.code },
      });
      throw new Error(`Provider continuation state was returned during post-Reveal review but failed validation: ${captured.issue.message}`);
    }
    transcript = captured.state
      ? await continuationRepository!.appendPostRevealTurnWithProviderState(input.sessionId, response.content, captured.state)
      : await input.repository.appendPostRevealTurn(input.sessionId, "assistant", response.content);
  } else {
    transcript = await input.repository.appendPostRevealTurn(input.sessionId, "assistant", response.content);
  }
  } catch (cause) { throw new PostRevealCheckpointError(cause); }
  releasePostRevealReceipt(input.repository, input.sessionId, response);
  await rememberThinking("post:"+input.sessionId+":"+(parsePostRevealTranscript(transcript).length-1), input.providerConfig.provider, response, input.sessionId, input.providerConfig.id);
  return { transcript, response };
}

type MonitorPostRevealRepository = PostRevealRepository & Pick<AppRepository, "listMonitorRuns" | "listMonitorInterventions"> & Partial<Pick<AppRepository, "withPostRevealReviewLease" | "assertPostRevealReviewLease" | "postRevealReviewLeaseSignal">>;

const activeAutomaticPostRevealReviews = new Set<string>();

function combineAbortSignals(primary?: AbortSignal, lease?: AbortSignal): AbortSignal | undefined {
  if (!primary) return lease;
  if (!lease) return primary;
  if (primary.aborted) return primary;
  if (lease.aborted) return lease;
  const controller = new AbortController();
  inheritAbortOwnership(controller.signal,primary,lease);
  const abort = (event: Event) => {
    const signal = event.target as AbortSignal;
    controller.abort(signal.reason);
  };
  primary.addEventListener("abort", abort, { once: true });
  lease.addEventListener("abort", abort, { once: true });
  return controller.signal;
}

function postRevealReviewFailureIsSafeToRetry(cause: unknown, providerAttemptStarted: boolean): boolean {
  const attempts = providerAttemptOutcomes(cause);
  // A later output-limit failure must not conceal an earlier unknown dispatch.
  if (attempts.some(a => a.outcome === "dispatch_unknown" && a.validation !== "accepted")) return false;
  if (classifyProviderFailure(cause) !== "dispatch_unknown") return true;
  if (isOutputLimitFailure(cause)) return true; // Durable legacy semantic failure, not a transport heuristic.
  return !providerAttemptStarted;
}

async function runAutomaticPostRevealReviewUnlocked(input: {
  repository: MonitorPostRevealRepository;
  sessionId: string;
  existingTranscript?: string;
  viewer: { providerConfig: ProviderConfig; model: ProviderModel };
  monitor?: { providerConfig: ProviderConfig; model: ProviderModel };
  timeoutMs?: number;
  maxRetries?: number;
  signal?: AbortSignal;
  streamWorkflowContext?: StreamWorkflowContext;
  chat?: (request: { config: ProviderConfig; modelId: string; messages: ProviderMessage[]; settings: ReturnType<typeof resolveGenerationSettings>; timeoutMs?: number; signal?: AbortSignal }) => Promise<ProviderChatResponse>;
  afterViewerReview?: (review: { content: string; transcript: string; response: ProviderChatResponse }) => Promise<void>;
  budgetPolicy?: AnalyticalBudgetPolicy;
  failurePolicy?: "preserve_and_continue";
}): Promise<string> {
  if (activeAutomaticPostRevealReviews.has(input.sessionId)) {
    throw new Error("Automatic post-Reveal review is already running for this session.");
  }
  activeAutomaticPostRevealReviews.add(input.sessionId);
  try {
    const repositoryWithRecovery = input.repository as MonitorPostRevealRepository & Partial<Pick<AppRepository, "getRvSession" | "appendSessionEvent" | "listSessionEvents">>;
    const checkpointRepository = {
      recoveryOwner: (repositoryWithRecovery as { recoveryOwner?: object }).recoveryOwner ?? repositoryWithRecovery,
      appendSessionEvent: repositoryWithRecovery.appendSessionEvent
        ? repositoryWithRecovery.appendSessionEvent.bind(repositoryWithRecovery)
        : async () => undefined,
      listSessionEvents: repositoryWithRecovery.listSessionEvents
        ? repositoryWithRecovery.listSessionEvents.bind(repositoryWithRecovery)
        : async () => [],
      getSessionSnapshot: input.repository.getSessionSnapshot.bind(input.repository),
    };
    const loadStoredTranscript = async (fallback: string): Promise<string> => {
      if (!repositoryWithRecovery.getRvSession) return fallback;
      return (await repositoryWithRecovery.getRvSession(input.sessionId))?.postRevealTranscript ?? fallback;
    };
    const snapshot = await input.repository.getSessionSnapshot(input.sessionId);
    if (!snapshot) throw new Error("The captured Session Snapshot is required for the automatic post-Reveal review.");
    const request = automaticPostRevealReviewRequest(snapshot.sessionLanguage);
    let transcript = input.existingTranscript ?? await loadStoredTranscript("");
    let viewerRecord = findCompletedAutomaticViewerReviewRecord(transcript, snapshot.sessionLanguage);
    let monitorCompleted = parsePostRevealTranscript(transcript).some((turn) => turn.role === "monitor");
    let recovery = await getPostRevealReviewRecoveryState(checkpointRepository, input.sessionId, {
      viewer: Boolean(viewerRecord),
      monitor: monitorCompleted,
    });

    if (recovery.requiresDecision) {
      if (input.failurePolicy === "preserve_and_continue") throw new OptionalTrainingReviewUnavailable("Previous Review result unavailable; optional learning skipped without resending the uncertain request.");
      throw new Error(`Post-Reveal ${recovery.nextStage ?? "review"} call has an uncertain dispatch state. Resolve it before retrying.`);
    }

    if (!viewerRecord) {
      const previousAttempt = recovery.viewer?.attempt ?? 0;
      const attempt = previousAttempt + 1;
      const reuseExistingUserTurn = hasPendingAutomaticViewerInstruction(transcript, request);
      await appendPostRevealReviewCheckpoint({
        repository: checkpointRepository,
        sessionId: input.sessionId,
        stage: "viewer",
        status: "pending",
        attempt,
      });
      let providerAttemptStarted = false;
      try {
        const viewerResult = await sendPostRevealTurn({
          repository: input.repository,
          sessionId: input.sessionId,
          existingTranscript: transcript,
          providerConfig: input.viewer.providerConfig,
          model: input.viewer.model,
          content: request,
          timeoutMs: input.timeoutMs,
          maxRetries: input.maxRetries,
          signal: input.signal,
          streamWorkflowContext: input.streamWorkflowContext,
          reuseExistingUserTurn,
          ...(input.budgetPolicy ? { budgetPolicy: input.budgetPolicy } : {}),
          onProviderAttemptStart: async () => {
            if (providerAttemptStarted) return;
            if (input.failurePolicy === "preserve_and_continue") await assertAbortOwnership(input.signal);
            else await input.repository.assertPostRevealReviewLease?.(input.sessionId);
            providerAttemptStarted = true;
            await appendPostRevealReviewCheckpoint({
              repository: checkpointRepository,
              sessionId: input.sessionId,
              stage: "viewer",
              status: "dispatched",
              attempt,
            });
          },
          ...(input.chat ? { chat: input.chat } : {}),
        });
        transcript = viewerResult.transcript;
        viewerRecord = { request, content: viewerResult.response.content };
        await appendPostRevealReviewCheckpoint({
          repository: checkpointRepository,
          sessionId: input.sessionId,
          stage: "viewer",
          status: "completed",
          attempt,
        });
        if (input.afterViewerReview) {
          input.signal?.throwIfAborted();
          try {
            await input.afterViewerReview({ content: viewerResult.response.content, transcript: viewerResult.transcript, response: viewerResult.response });
          } catch (cause) {
            console.error("Viewer Notes reflection failed after the Viewer review; Monitor review will continue.", cause);
          }
        }
      } catch (cause) {
        if (isPostRevealCheckpointFailure(cause)) throw cause;
        transcript = await loadStoredTranscript(transcript);
        viewerRecord = findCompletedAutomaticViewerReviewRecord(transcript, snapshot.sessionLanguage);
        if (viewerRecord) {
          await appendPostRevealReviewCheckpoint({
            repository: checkpointRepository,
            sessionId: input.sessionId,
            stage: "viewer",
            status: "completed",
            attempt,
            message: "Viewer review text was already persisted before a later continuation/validation failure.",
          });
        } else {
          const safeRetry = postRevealReviewFailureIsSafeToRetry(cause, providerAttemptStarted);
          await appendPostRevealReviewCheckpoint({
            repository: checkpointRepository,
            sessionId: input.sessionId,
            stage: "viewer",
            status: safeRetry ? "failed" : "uncertain",
            dispatchOutcome: classifyProviderFailure(cause), providerAttemptOutcomes: providerAttemptOutcomes(cause),
            attempt,
            message: cause instanceof Error ? cause.message : String(cause),
          });
          if (input.failurePolicy === "preserve_and_continue" && !input.signal?.aborted
            && (cause instanceof ProviderExecutionError || cause instanceof ProviderCallError || isOutputLimitFailure(cause)
              || /available context or output capacity|rejected.*budget|cannot increase beyond|provider returned an empty assistant response/.test(cause instanceof Error ? cause.message : ""))) {
            throw new OptionalTrainingReviewUnavailable(cause instanceof Error ? cause.message : String(cause), { cause });
          }
          throw cause;
        }
      }
    }

    input.signal?.throwIfAborted();
    if (!input.monitor) return transcript;

    monitorCompleted = parsePostRevealTranscript(transcript).some((turn) => turn.role === "monitor");
    recovery = await getPostRevealReviewRecoveryState(checkpointRepository, input.sessionId, {
      viewer: true,
      monitor: monitorCompleted,
    });
    if (recovery.monitor?.status === "completed" || monitorCompleted) return transcript;
    if (recovery.monitor?.status === "uncertain" || recovery.monitor?.status === "dispatched") {
      throw new Error("Post-Reveal monitor call has an uncertain dispatch state. Resolve it before retrying.");
    }

    const monitorAttempt = (recovery.monitor?.attempt ?? 0) + 1;
    await appendPostRevealReviewCheckpoint({
      repository: checkpointRepository,
      sessionId: input.sessionId,
      stage: "monitor",
      status: "pending",
      attempt: monitorAttempt,
    });
    let monitorAttemptStarted = false;
    try {
      const monitorResult = await sendMonitorPostRevealReview({
        repository: input.repository,
        sessionId: input.sessionId,
        existingTranscript: transcript,
        providerConfig: input.monitor.providerConfig,
        model: input.monitor.model,
        timeoutMs: input.timeoutMs,
        maxRetries: input.maxRetries,
        signal: input.signal,
        streamWorkflowContext: input.streamWorkflowContext,
        onProviderAttemptStart: async () => {
          if (monitorAttemptStarted) return;
          await input.repository.assertPostRevealReviewLease?.(input.sessionId);
          monitorAttemptStarted = true;
          await appendPostRevealReviewCheckpoint({
            repository: checkpointRepository,
            sessionId: input.sessionId,
            stage: "monitor",
            status: "dispatched",
            attempt: monitorAttempt,
          });
        },
        ...(input.chat ? { chat: input.chat } : {}),
      });
      transcript = monitorResult.transcript;
      await appendPostRevealReviewCheckpoint({
        repository: checkpointRepository,
        sessionId: input.sessionId,
        stage: "monitor",
        status: "completed",
        attempt: monitorAttempt,
      });
      return transcript;
    } catch (cause) {
      if (isPostRevealCheckpointFailure(cause)) throw cause;
      transcript = await loadStoredTranscript(transcript);
      monitorCompleted = parsePostRevealTranscript(transcript).some((turn) => turn.role === "monitor");
      if (monitorCompleted) {
        await appendPostRevealReviewCheckpoint({
          repository: checkpointRepository,
          sessionId: input.sessionId,
          stage: "monitor",
          status: "completed",
          attempt: monitorAttempt,
          message: "Monitor review text was already persisted before a later failure.",
        });
        return transcript;
      }
      const safeRetry = postRevealReviewFailureIsSafeToRetry(cause, monitorAttemptStarted);
      await appendPostRevealReviewCheckpoint({
        repository: checkpointRepository,
        sessionId: input.sessionId,
        stage: "monitor",
        status: safeRetry ? "failed" : "uncertain",
        dispatchOutcome: classifyProviderFailure(cause), providerAttemptOutcomes: providerAttemptOutcomes(cause),
        attempt: monitorAttempt,
        message: cause instanceof Error ? cause.message : String(cause),
      });
      throw cause;
    }
  } finally {
    activeAutomaticPostRevealReviews.delete(input.sessionId);
  }
}

async function runAutomaticPostRevealReviewOwned(input: Parameters<typeof runAutomaticPostRevealReviewUnlocked>[0]): Promise<string> {
  // The exported entry point already owns the durable RV workflow. Automatic
  // Training uses that native lifetime, not a second WebView-timer lease.
  if (input.failurePolicy === "preserve_and_continue") return runAutomaticPostRevealReviewUnlocked(input);
  if (!input.repository.withPostRevealReviewLease) return runAutomaticPostRevealReviewUnlocked(input);
  return input.repository.withPostRevealReviewLease<string>(input.sessionId, async (): Promise<string> => {
    await input.repository.assertPostRevealReviewLease?.(input.sessionId);
    const leaseSignal = input.repository.postRevealReviewLeaseSignal?.(input.sessionId);
    return runAutomaticPostRevealReviewUnlocked({ ...input, signal: combineAbortSignals(input.signal, leaseSignal) });
  });
}

const HISTORICAL_AUTOMATIC_POST_REVEAL_REVIEW_REQUESTS: Record<InterfaceLanguage, readonly string[]> = {
  pl: [
    "Dziękuję za wykonaną sesję — świetna robota. Część ślepa została zakończona i zapieczętowana. Teraz przechodzimy do ujawnienia celu.\n\nPorównaj zapieczętowany zapis części ślepej z ujawnionym celem. Wskaż konkretnie: co było trafne, częściowo trafne lub nietrafne, co warto poprawić w następnych sesjach oraz co już działa dobrze.\n\nPamiętaj, że Reveal może nie opisywać wyczerpująco całego otoczenia celu. Szczegół zgodny z celem lub jego bezpośrednim otoczeniem, lecz niepotwierdzony w Revealu, oznacz jako prawdopodobną, ale niezweryfikowaną zgodność kontekstową — nie jako potwierdzone trafienie ani błąd. Największą wagę przypisuj opisowi głównego celu; trafne otoczenie traktuj jako mniej ważne wsparcie. Informacje sprzeczne z Revelem uznaj za nietrafne i nie zawyżaj oceny na podstawie samej wiedzy ogólnej.\n\nWyraźnie oddziel analizę po Revealu od wcześniejszych danych blind i nie dopisuj nowych percepcji do zapieczętowanej części sesji.",
    "Dziękuję za wykonaną sesję — świetna robota. Część ślepa została zakończona i zapieczętowana. Teraz przechodzimy do ujawnienia celu.\n\nPorównaj teraz zapieczętowany zapis części ślepej z ujawnionym celem. Opisz konkretnie: co poszło dobrze, co poszło źle lub było nietrafne, co było częściowo trafne, co warto poprawić w następnych sesjach oraz co już działa dobrze. Wyraźnie oddziel analizę po Revealu od wcześniejszych danych blind i nie dopisuj nowych percepcji do zapieczętowanej części sesji.",
  ],
  en: [
    "Thank you for completing the session — excellent work. The blind portion has ended and has been sealed. We will now proceed to the target Reveal.\n\nCompare the sealed blind-session record with the revealed target. Identify specifically what was accurate, partly accurate, or inaccurate, what should be improved in future sessions, and what already works well.\n\nRemember that the Reveal may not exhaustively describe the target’s entire surroundings. A detail consistent with the target or its immediate surroundings but not confirmed by the Reveal should be classified as plausible but unverified contextual correspondence—not as either a confirmed hit or an error. Give the greatest weight to the principal target and treat accurate surrounding context as lower-weight supporting evidence. Treat details contradicted by the Reveal as inaccurate, and do not inflate the assessment using general knowledge alone.\n\nClearly separate this post-Reveal analysis from the earlier blind data and do not add new perceptions to the sealed session record.",
    "Thank you for completing the session — excellent work. The blind portion has been completed and sealed. We will now proceed to the Target Reveal.\n\nNow compare the sealed blind-session record with the revealed target. Describe specifically: what went well, what was wrong or inaccurate, what was partly accurate, what should be improved in future sessions, and what already works well. Clearly separate this post-Reveal analysis from the earlier blind data and do not add new perceptions to the sealed session record.",
  ],
};

export function automaticPostRevealReviewRequest(language: InterfaceLanguage): string {
  const reviewInstruction = language === "pl"
    ? "Porównaj zapieczętowany zapis części ślepej z ujawnionym celem. Wskaż konkretnie: co było trafne, częściowo trafne lub nietrafne, co warto poprawić w następnych sesjach oraz co już działa dobrze.\n\nPamiętaj, że Reveal może nie opisywać wyczerpująco całego otoczenia celu. Szczegół zgodny z celem lub jego bezpośrednim otoczeniem, lecz niepotwierdzony w Revealu, oznacz jako prawdopodobną, ale niezweryfikowaną zgodność kontekstową — nie jako potwierdzone trafienie ani błąd. Największą wagę przypisuj opisowi głównego celu; trafne otoczenie traktuj jako mniej ważne wsparcie. Informacje sprzeczne z Revelem uznaj za nietrafne i nie zawyżaj oceny na podstawie samej wiedzy ogólnej.\n\nOpisz również własne doświadczenie percepcyjne z tej sesji. Wskaż, jakie wrażenia, odczucia i cechy pola towarzyszyły elementom, które po Revealu okazały się trafnie, częściowo trafnie lub nietrafnie rozpoznane. Zaznacz, które sygnały pomogły Ci rozróżnić elementy celu, które były niejasne albo mylące oraz czy zauważyłeś cechy percepcyjne niewystępujące wcześniej w Twoich wskazówkach. Na tym etapie przedstaw wyłącznie obserwacje wynikające z własnego doświadczenia w tej sesji.\n\nWyraźnie oddziel analizę po Revealu od wcześniejszych danych blind i nie dopisuj nowych percepcji do zapieczętowanej części sesji."
    : "Compare the sealed blind-session record with the revealed target. Identify specifically what was accurate, partly accurate, or inaccurate, what should be improved in future sessions, and what already works well.\n\nRemember that the Reveal may not exhaustively describe the target’s entire surroundings. A detail consistent with the target or its immediate surroundings but not confirmed by the Reveal should be classified as plausible but unverified contextual correspondence—not as either a confirmed hit or an error. Give the greatest weight to the principal target and treat accurate surrounding context as lower-weight supporting evidence. Treat details contradicted by the Reveal as inaccurate, and do not inflate the assessment using general knowledge alone.\n\nAlso describe your own perceptual experience during this session. Identify what impressions, sensations, and field characteristics accompanied elements that, after the Reveal, proved accurately, partly accurately, or inaccurately recognized. Indicate which signals helped you distinguish target elements, which were unclear or misleading, and whether you noticed perceptual characteristics not previously represented in your guidance. At this stage, provide only observations grounded in your own experience during this session.\n\nClearly separate this post-Reveal analysis from the earlier blind data and do not add new perceptions to the sealed session record.";
  return `${politeRevealTransition(language, "automatic_review")}\n\n${reviewInstruction}`;
}

export function supportedAutomaticPostRevealReviewRequests(language: InterfaceLanguage): readonly string[] {
  return [automaticPostRevealReviewRequest(language), ...HISTORICAL_AUTOMATIC_POST_REVEAL_REVIEW_REQUESTS[language]];
}

export interface CompletedAutomaticViewerReview {
  request: string;
  content: string;
}

export function findCompletedAutomaticViewerReviewRecord(transcript: string, language: InterfaceLanguage): CompletedAutomaticViewerReview | null {
  const turns = parsePostRevealTranscript(transcript);
  const supportedRequests = new Set(supportedAutomaticPostRevealReviewRequests(language));
  for (let index = 0; index < turns.length - 1; index += 1) {
    if (turns[index].role === "user" && supportedRequests.has(turns[index].content) && turns[index + 1].role === "assistant") {
      return { request: turns[index].content, content: turns[index + 1].content };
    }
  }
  return null;
}

export function findCompletedAutomaticViewerReview(transcript: string, language: InterfaceLanguage): string | null {
  return findCompletedAutomaticViewerReviewRecord(transcript, language)?.content ?? null;
}

async function sendMonitorPostRevealReviewOwned(input: {
  repository: MonitorPostRevealRepository;
  sessionId: string;
  existingTranscript: string;
  providerConfig: ProviderConfig;
  model: ProviderModel;
  timeoutMs?: number;
  maxRetries?: number;
  signal?: AbortSignal;
  streamWorkflowContext?: StreamWorkflowContext;
  onProviderAttemptStart?: () => void | Promise<void>;
  chat?: (request: { config: ProviderConfig; modelId: string; messages: ProviderMessage[]; settings: ReturnType<typeof resolveGenerationSettings>; timeoutMs?: number; signal?: AbortSignal }) => Promise<ProviderChatResponse>;
}): Promise<{ transcript: string; response: ProviderChatResponse }> {
  const [snapshot, reveal, evidence, clarifications] = await Promise.all([
    input.repository.getSessionSnapshot(input.sessionId),
    input.repository.getReveal(input.sessionId),
    input.repository.getViewerEvidence(input.sessionId),
    input.repository.listTargetClarifications(input.sessionId),
  ]);
  if (!snapshot?.monitor || !reveal) throw new Error("A captured Monitor route and accepted Reveal are required for the Monitor post-reveal review.");
  await validateSessionTargetCodeContract(snapshot, input.sessionId);
  if (snapshot.schemaVersion === 5) {
    const session = await input.repository.getRvSession?.(input.sessionId);
    if (!session) throw new Error("Saved session is required for target-code validation.");
    assertSessionTargetCodeBinding(snapshot, session);
  }
  const telepathicTargetCode = await restorePostRevealTelepathicTargetCode(input.repository, input.sessionId, snapshot);
  if ((snapshot.monitor.connectionIdentitySha256 && (!snapshot.monitor.provider || !snapshot.monitor.modelRoute))
    || snapshot.monitor.providerConfigId !== input.providerConfig.id || snapshot.monitor.modelId !== input.model.modelId
    || (snapshot.monitor.provider && snapshot.monitor.provider !== input.providerConfig.provider)
    || (snapshot.monitor.modelRoute && snapshot.monitor.modelRoute !== input.model.route)) {
    throw new Error("The post-reveal Monitor review must use the Monitor route captured in the Session Snapshot.");
  }
  await assertCapturedMonitorConnection(snapshot.monitor, input.providerConfig);
  const runs = await input.repository.listMonitorRuns(snapshot.workspaceId);
  const run = runs.find((item) => item.sessionId === input.sessionId);
  const interventions = run ? await input.repository.listMonitorInterventions(run.id) : [];
  const imageArtifacts = (reveal.artifactManifest ?? []).filter((artifact) => artifact.mimeType.startsWith("image/"));
  if (imageArtifacts.length && (!input.model.capabilities.supportsVision || !input.model.capabilities.inputModalities.includes("image"))) {
    throw new Error("The captured Monitor route cannot receive this image Reveal for its post-reveal review.");
  }
  const images = await Promise.all(imageArtifacts.map(loadRevealImageForJudge));
  const language = snapshot.sessionLanguage;
  const system = `${snapshot.monitor.effectivePrompt ?? buildEffectiveMonitorPrompt(language)}\n\n${language === "pl"
    ? "[TRYB OCENY PO REVEALU] Ślepa część sesji została zakończona. Reguła wymian fazowych nie ma w tym trybie zastosowania. Zwróć jedną rzetelną analizę sesji, pracy Viewera i własnej pracy Monitora. Nie dopisuj niczego do zapieczętowanego transcriptu pre-reveal."
    : "[POST-REVEAL REVIEW MODE] The blind portion of the session has ended. The phase-exchange rule does not apply in this mode. Return one candid analysis of the session, the Viewer's work, and your own Monitor work. Do not add anything to the sealed pre-reveal transcript."}`;
  const viewerTurns = parsePostRevealTranscript(input.existingTranscript).filter((turn) => turn.role === "assistant");
  const packet = [
    `[TARGET REVEAL EXPLICITLY SUPPLIED]\n${reveal.text?.trim() || "(image Reveal attached)"}`,
    `[SEALED PRE-REVEAL EVIDENCE — READ ONLY]\n${evidence}`,
    interventions.length ? `[YOUR RECORDED MONITOR INTERVENTIONS]\n${interventions.map((item) => `${item.sequenceNumber}. ${item.decision}${item.commandText ? ` — ${item.commandText}` : ""}`).join("\n")}` : "[YOUR RECORDED MONITOR INTERVENTIONS]\nNo interventions were recorded.",
    viewerTurns.length ? `[VIEWER POST-REVEAL COMMENT]\n${viewerTurns.at(-1)?.content}` : "[VIEWER POST-REVEAL COMMENT]\nNo Viewer comment was recorded.",
    clarifications.length ? `[SUPPLEMENTARY TARGET CLARIFICATIONS — POST-REVEAL ONLY]\n${clarifications.map((item) => item.content).join("\n\n")}` : "",
  ].filter(Boolean).join("\n\n");
  const messages: ProviderMessage[] = [{ role: "system", content: system }, { role: "user", content: packet, ...(images.length ? { images } : {}) }];
  assertPostRevealTargetCode(snapshot, telepathicTargetCode, messages);
  const response = await withPostRevealReceipt({ repository: input.repository, sessionId: input.sessionId, stage: "monitor", automatic: true,
    signature: { messages, route: postRevealReceiptRoute(input.providerConfig, input.model), budgetPolicy: snapshot.postRevealOutputPolicy },
    send: async () => (await callWithAnalyticalOutputRecovery({
    signal: input.signal,
    model: input.model,
    messages,
    operationKind: "post_reveal_monitor",
    requestedSettings: snapshot.monitor ? snapshot.monitor.generationSettings ?? {} : newRunGenerationSettings(input.providerConfig, {}),
    ...(snapshot.researchProjectId ? { budgetPolicy: analyticalBudgetPolicyForSnapshot(snapshot.postRevealOutputPolicy) } : {}),
    call: (settings, _attempt, attemptMessages) => {
      assertPostRevealTargetCode(snapshot, telepathicTargetCode, attemptMessages);
      return executeProviderChat({ config: input.providerConfig, modelId: input.model.modelId, messages: attemptMessages, settings, timeoutMs: input.timeoutMs, signal: input.signal, configuredRetries: input.maxRetries, operationId: "post-reveal.monitor", streamWorkflowContext: input.streamWorkflowContext, attempt: input.chat, ...(input.onProviderAttemptStart ? { onAttemptStart: () => input.onProviderAttemptStart?.() } : {}) });
    },
  })).response });
  let transcript: string;
  try { transcript = await input.repository.appendPostRevealTurn(input.sessionId, "monitor", response.content); }
  catch (cause) { throw new PostRevealCheckpointError(cause); }
  releasePostRevealReceipt(input.repository, input.sessionId, response);
  await rememberThinking("post:"+input.sessionId+":"+(parsePostRevealTranscript(transcript).length-1), input.providerConfig.provider, response, input.sessionId, input.providerConfig.id);
  return { transcript, response };
}

export const sendPostRevealTurn = (input: Parameters<typeof sendPostRevealTurnOwned>[0]) => withRvWorkflow(input.repository as AppRepository,input.sessionId,input.signal,(repository,signal)=>sendPostRevealTurnOwned({...input,repository,signal}));

export const sendMonitorPostRevealReview = (input: Parameters<typeof sendMonitorPostRevealReviewOwned>[0]) => withRvWorkflow(input.repository as AppRepository,input.sessionId,input.signal,(repository,signal)=>sendMonitorPostRevealReviewOwned({...input,repository,signal}));

export const runAutomaticPostRevealReview = (input: Parameters<typeof runAutomaticPostRevealReviewOwned>[0]) => withRvWorkflow(input.repository as AppRepository,input.sessionId,input.signal,(repository,signal)=>runAutomaticPostRevealReviewOwned({...input,repository,signal}));
