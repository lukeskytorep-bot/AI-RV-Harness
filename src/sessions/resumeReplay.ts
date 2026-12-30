import { assertTargetCodeAbsent } from "../domain/targetCodeMode";
import { inspectViewerSessionResume } from "./viewerResumeDecision";
import { providerChatOnce } from "../providers/requestExecutor";
import type { EffectiveGenerationSettings, ProviderChatResponse, ProviderConfig, ProviderMessage, ProviderUsage } from "../providers/types";
import type { AppRepository } from "../storage/repository";
import type { MonitorRunRecord } from "../monitor/types";
import type { RvSession, SessionEventRecord, SessionSnapshot } from "./types";
import { hydrateSessionMessageContinuationForRequest, validateFrozenSessionContinuationRequest, validateSessionContinuationBudget } from "./providerContinuation";
import { buildViewerStepId } from "./viewerResumeLedger";

const SUCCESSFUL_PROVIDER_EVENTS = new Set([
  "VIEWER_RESPONSE",
  "VIEWER_SPECIAL_TASK_RESPONSE",
  "VIEWER_MONITOR_RESPONSE",
  "MONITOR_TELEMETRY",
]);

export interface ReplayChatRequest {
  config: ProviderConfig;
  modelId: string;
  messages: ProviderMessage[];
  settings: EffectiveGenerationSettings;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface SessionReplay {
  repository: AppRepository;
  chat: (request: ReplayChatRequest) => Promise<ProviderChatResponse>;
  replayedResponseCount: number;
}

export function isRecoverableProviderInterruption(session: RvSession, events: SessionEventRecord[], snapshot?:SessionSnapshot|null): boolean {
  const decision = inspectViewerSessionResume(events);
  if (decision.kind === "unsafe") return false;
  if(snapshot?.sessionFocus && session.runType==="automatic" && !session.researchProjectId && ["Preflight","BlindRunning","AwaitingReveal"].includes(session.state))return true;
  if (session.state !== "Interrupted" || session.preRevealSealedAt) return false;
  if (["uncertain", "finished_rejected", "exhausted", "authorized"].includes(decision.kind)) return true;
  const stop = [...events].reverse().find((event) => event.eventType === "SESSION_STOPPED");
  const reason = stop?.content?.toLowerCase() ?? "";
  if (/user stop/.test(reason) && snapshot?.svgSketches && events.filter(e=>e.sequenceNumber<(stop?.sequenceNumber??0)).at(-1)?.eventType==="RCP_SVG_INTERRUPTED") return true;
  if (/user stop/.test(reason) && events.some(event=>event.eventType==="FOCUS_PASS_STARTED")) return true;
  if (!reason || /user stop|cost limit|content[_ -]?filter|safety|blocked|api key|credential|unauthorized|forbidden|context length|invalid model|route mismatch/.test(reason)) return false;
  const stopSequence = stop?.sequenceNumber ?? Number.POSITIVE_INFINITY;
  const codedViewerFailure = [...events].reverse().find((event) =>
    event.sequenceNumber < stopSequence
    && event.eventType === "VIEWER_OUTPUT_INCOMPLETE"
    && ["output_limit", "repetition_runaway", "empty", "no_larger_recovery_budget"].includes(String(event.metadata?.reason ?? "")),
  );
  if (codedViewerFailure) {
    const reasonCode = String(codedViewerFailure.metadata?.reason ?? "");
    if (["output_limit", "repetition_runaway"].includes(reasonCode) && codedViewerFailure.metadata?.recoveryLevel === 1) return false;
    return true;
  }
  return /provider|api fail|response body|empty assistant|invalid json|timed? out|timeout|connection/.test(reason);
}

export async function createSessionReplay(input: {
  repository: AppRepository;
  session: RvSession;
  events: SessionEventRecord[];
  monitorRun?: MonitorRunRecord;
  liveChat?: (request: ReplayChatRequest) => Promise<ProviderChatResponse>;
}): Promise<SessionReplay> {
  const snapshot = await input.repository.getSessionSnapshot(input.session.id);
  if (!snapshot) throw new Error("The saved Session Snapshot required for Resume is unavailable.");
  const unresolvedCutoff = firstUnresolvedViewerIncompleteSequence(input.events);
  const replayEvents = input.events
    .filter((event) => (unresolvedCutoff === undefined || event.sequenceNumber < unresolvedCutoff) && successfulReplayEvent(event))
    .sort((left, right) => left.sequenceNumber - right.sequenceNumber);
  let replayIndex = 0;
  let pendingReplayStepId: string | undefined;
  let live = false;
  let base = input.repository;
  let ownershipEntered = false;

  const beginLiveContinuation = async (viewerAttempt?: Record<string, unknown>, mode: "viewer" | "finalization" = "viewer"): Promise<void> => {
    if (live) return;
    live = true;
    // A sealed session must remain AwaitingReveal. Moving it back to BlindRunning
    // violates migration 010 and would make the subsequent durable Reveal fail.
    const resumeState = mode === "finalization" && input.session.preRevealSealedAt ? "AwaitingReveal" : "BlindRunning";
    await base.updateRvSessionState(input.session.id, resumeState);
    await base.appendSessionEvent(input.session.id, {
      eventType: "SESSION_RESUMED",
      role: "controller",
      metadata: {
        replayedResponseCount: replayEvents.length,
        resumedAt: new Date().toISOString(),
        resumeMode: mode,
        ...(viewerAttempt ? { viewerAttempt } : {}),
      },
    });
  };

  const chat = async (request: ReplayChatRequest): Promise<ProviderChatResponse> => {
    const replayEvent = replayEvents[replayIndex];
    if (replayEvent) {
      if (SUCCESSFUL_VIEWER_EVENTS.has(replayEvent.eventType)) {
        const needsExactIdentity = typeof replayEvent.metadata?.stepId === "string"
          || typeof replayEvent.metadata?.questionNumber === "number"
          || typeof replayEvent.metadata?.exchangeNumber === "number";
        if (!pendingReplayStepId && needsExactIdentity) {
          throw new Error("Resume replay reached an identity-sensitive persisted Viewer response without an exact current step identity.");
        }
        if (pendingReplayStepId && !replayEventMatchesStepId(replayEvent, pendingReplayStepId)) {
          throw new Error(`Resume replay step mismatch: expected ${pendingReplayStepId}; persisted event ${replayEvent.id} belongs to a different Viewer step.`);
        }
      }
      replayIndex += 1;
      pendingReplayStepId = undefined;
      return eventResponse(replayEvent);
    }
    await beginLiveContinuation();
    let messages = request.messages;
    const isViewerRequest = request.config.id === snapshot.providerConfigId && request.modelId === snapshot.modelId;
    const frozenRoute = isViewerRequest
      ? validateFrozenSessionContinuationRequest(snapshot, request.config, request.modelId)
      : undefined;
    if (frozenRoute) {
      const persistedEvents = await base.listSessionEvents(input.session.id);
      const resumedSequence = Math.max(0, ...persistedEvents.filter((event) => event.eventType === "SESSION_RESUMED").map((event) => event.sequenceNumber));
      const viewerEvents = persistedEvents
        .filter((event) => SUCCESSFUL_VIEWER_EVENTS.has(event.eventType) && successfulReplayEvent(event))
        .filter((event) => unresolvedCutoff === undefined || event.sequenceNumber < unresolvedCutoff || (resumedSequence > 0 && event.sequenceNumber > resumedSequence))
        .sort((left, right) => left.sequenceNumber - right.sequenceNumber);
      let viewerIndex = 0;
      messages = [];
      for (const message of request.messages) {
        if (message.role !== "assistant") { messages.push(message); continue; }
        const event = viewerEvents[viewerIndex++];
        if (!event) throw new Error("Resume reconstructed an assistant message without a matching persisted Session event.");
        messages.push(await hydrateSessionMessageContinuationForRequest({ repository: base, snapshot, config: request.config, requestedModelId: request.modelId, event, message }));
      }
      validateSessionContinuationBudget(messages);
    }
    // The resumed controller owns retry. Replay supplies exactly one physical
    // live attempt after all durable responses have been replayed.
    if (isViewerRequest && snapshot.researchTargetCode) assertTargetCodeAbsent(snapshot.researchTargetCode.policy.mode, snapshot.sessionCode, messages);
    if (isViewerRequest && snapshot.profileTargetCode) assertTargetCodeAbsent(snapshot.profileTargetCode.policy.mode, snapshot.sessionCode, messages);
    if (snapshot.rcpProfileTargetCode) assertTargetCodeAbsent(snapshot.rcpProfileTargetCode.policy.mode, snapshot.sessionCode, messages);
    if (snapshot.telepathicProfileTargetCode) assertTargetCodeAbsent(snapshot.telepathicProfileTargetCode.policy.mode, snapshot.sessionCode, messages);
    return providerChatOnce({ ...request, messages }, input.liveChat);
  };

  const repository = new Proxy(base, {
    get(_target, property) {
      if (property === "withWorkflowOwnership") return async <T>(scope: Parameters<AppRepository["withWorkflowOwnership"]>[0], task: (owned:AppRepository, signal:AbortSignal)=>Promise<T>):Promise<T> => {
        if(ownershipEntered)throw new Error("Resume replay ownership has already been used; rebuild replay before another execution.");
        if(typeof base.withWorkflowOwnership!=="function")throw new Error("Workflow ownership capability is required for Resume replay.");
        return base.withWorkflowOwnership(scope,async (owned,signal)=>{
          ownershipEntered=true;base=owned;
          return task(repository,signal);
        });
      };
      if (property === "createRvSession") return async () => input.session;
      if (property === "createMonitorRun" && !live) return async () => {
        if (!input.monitorRun) throw new Error("The saved AI Monitor run required for continuation is unavailable.");
        return input.monitorRun.id;
      };
      if (property === "appendSessionEvent" && !live) return async (sessionId: string, payload: Parameters<AppRepository["appendSessionEvent"]>[1]) => {
        if (snapshot.sessionFocus && replayIndex >= replayEvents.length && ["CONTROLLER_STEP","SPECIAL_TASK_INJECTED"].includes(payload.eventType)) {
          const existing=(await base.listSessionEvents(sessionId)).find(event=>event.eventType===payload.eventType && ["passIndex","phase","promptNumber","step","source"].every(key=>event.metadata?.[key]===payload.metadata?.[key]) && event.content===payload.content);
          if(!existing)await base.appendSessionEvent(sessionId,payload);
          return undefined;
        }
        if (payload.eventType === "FOCUS_PASS_STARTED" || payload.eventType === "FOCUS_PASS_COMPLETED") {
          const existing = (await base.listSessionEvents(sessionId)).find(event=>event.eventType===payload.eventType && event.metadata?.passIndex===payload.metadata?.passIndex);
          if(existing)return undefined;
          // Missing checkpoints can be restored after replay without a provider dispatch.
          if(input.session.preRevealSealedAt)throw new Error("Sealed focus evidence has a missing checkpoint.");
          return base.appendSessionEvent(sessionId,payload);
        }
        if (payload.eventType === "VIEWER_OUTPUT_ATTEMPT_STARTED") {
          const stepId = typeof payload.metadata?.stepId === "string" ? payload.metadata.stepId : undefined;
          if (replayIndex < replayEvents.length) {
            if (!stepId) throw new Error("Resume replay requires an exact stepId before replaying a Viewer response.");
            pendingReplayStepId = stepId;
            return undefined;
          }
          await beginLiveContinuation(payload.metadata ?? undefined);
          return base.appendSessionEvent(sessionId, payload);
        }
        if (replayIndex >= replayEvents.length && payload.eventType === "REVEAL_TRANSITION") {
          await beginLiveContinuation(undefined, "finalization");
          return base.appendSessionEvent(sessionId, payload);
        }
        return undefined;
      };
      if (property === "updatePreRevealTranscript" && !live) return async (...args: Parameters<AppRepository["updatePreRevealTranscript"]>) => {
        if (replayIndex < replayEvents.length || input.session.preRevealSealedAt) return undefined;
        await beginLiveContinuation();
        return base.updatePreRevealTranscript(...args);
      };
      if (property === "sealPreReveal" && !live) return async (...args: Parameters<AppRepository["sealPreReveal"]>) => {
        if (input.session.preRevealSealedAt) return undefined;
        if (replayIndex < replayEvents.length) return undefined;
        await beginLiveContinuation();
        return base.sealPreReveal(...args);
      };
      if (property === "acceptReveal" && !live) return async (...args: Parameters<AppRepository["acceptReveal"]>) => {
        if (replayIndex < replayEvents.length) return undefined;
        await beginLiveContinuation(undefined, "finalization");
        return base.acceptReveal(...args);
      };
      if (property === "recordTargetUsage" && !live) return async (...args: Parameters<AppRepository["recordTargetUsage"]>) => {
        if (replayIndex < replayEvents.length) return undefined;
        await beginLiveContinuation(undefined, "finalization");
        return base.recordTargetUsage(...args);
      };
      if (!live && typeof property === "string" && SUPPRESSED_REPLAY_WRITES.has(property)) return async () => undefined;
      const value = Reflect.get(base, property) as unknown;
      return typeof value === "function" ? value.bind(base) : value;
    },
  }) as AppRepository;

  return { repository, chat, replayedResponseCount: replayEvents.length };
}

const SUCCESSFUL_VIEWER_EVENTS = new Set(["VIEWER_RESPONSE", "VIEWER_SPECIAL_TASK_RESPONSE", "VIEWER_MONITOR_RESPONSE"]);

function replayEventMatchesStepId(event: SessionEventRecord, expectedStepId: string): boolean {
  const exact = typeof event.metadata?.stepId === "string" ? event.metadata.stepId : undefined;
  if (exact) return exact === expectedStepId;
  const scope = expectedStepId.split(":", 1)[0];
  if (!["rcp", "lite", "custom", "telepathic"].includes(scope)) return false;
  const metadata = { ...(event.metadata ?? {}) } as Record<string, unknown>;
  if (typeof metadata.source !== "string") {
    metadata.source = event.eventType === "VIEWER_SPECIAL_TASK_RESPONSE" ? "special_task"
      : event.eventType === "VIEWER_MONITOR_RESPONSE" ? "monitor_intervention" : "viewer";
  }
  try {
    return buildViewerStepId(scope as "rcp" | "lite" | "custom" | "telepathic", metadata) === expectedStepId;
  } catch {
    return false;
  }
}

function replayStepKey(event: SessionEventRecord): string | undefined {
  const metadata = event.metadata ?? {};
  if (typeof metadata.stepId === "string" && metadata.stepId.trim()) return `exact:${metadata.stepId}`;
  const locator = ["phase", "promptNumber", "step"].find((key) => typeof metadata[key] === "number");
  if (!locator) return undefined;
  const source = typeof metadata.source === "string"
    ? metadata.source
    : event.eventType === "VIEWER_SPECIAL_TASK_RESPONSE"
      ? "special_task"
      : event.eventType === "VIEWER_MONITOR_RESPONSE"
        ? "monitor_intervention"
        : "viewer";
  const exchange = typeof metadata.exchangeNumber === "number" ? `:exchange:${metadata.exchangeNumber}` : "";
  const question = typeof metadata.questionNumber === "number" ? `:question:${metadata.questionNumber}` : "";
  return `legacy:${locator}:${String(metadata[locator])}:${source}${exchange}${question}`;
}

function firstUnresolvedViewerIncompleteSequence(events: SessionEventRecord[]): number | undefined {
  const ordered = [...events].sort((left, right) => left.sequenceNumber - right.sequenceNumber);
  const acceptedByKey = new Map<string, number[]>();
  for (const event of ordered) {
    if (!successfulReplayEvent(event)) continue;
    const key = replayStepKey(event);
    if (!key) continue;
    const values = acceptedByKey.get(key) ?? [];
    values.push(event.sequenceNumber);
    acceptedByKey.set(key, values);
  }
  for (const event of ordered) {
    if (!incompleteReplayEvent(event)) continue;
    const key = replayStepKey(event);
    if (!key) return event.sequenceNumber;
    const resolvedLater = (acceptedByKey.get(key) ?? []).some((sequence) => sequence > event.sequenceNumber);
    if (!resolvedLater) return event.sequenceNumber;
  }
  return undefined;
}

function incompleteReplayEvent(event: SessionEventRecord): boolean {
  if (event.eventType === "VIEWER_OUTPUT_INCOMPLETE") return true;
  if (!SUCCESSFUL_PROVIDER_EVENTS.has(event.eventType)) return false;
  if (event.metadata?.accepted === false || event.metadata?.failed === true) return true;
  const finishReason = typeof event.metadata?.finishReason === "string"
    ? event.metadata.finishReason.trim().toLowerCase().replace(/[ -]/g, "_")
    : "";
  return ["length", "max_tokens", "max_output_tokens", "max_completion_tokens", "error", "failed", "failure", "content_filter", "safety", "blocked", "refusal", "refused"].includes(finishReason);
}

function successfulReplayEvent(event: SessionEventRecord): boolean {
  if (!SUCCESSFUL_PROVIDER_EVENTS.has(event.eventType) || !event.content?.trim() || event.metadata?.failed === true || event.metadata?.accepted === false) return false;
  const finishReason = typeof event.metadata?.finishReason === "string"
    ? event.metadata.finishReason.trim().toLowerCase().replace(/[ -]/g, "_")
    : "";
  return !["length", "max_tokens", "max_output_tokens", "max_completion_tokens", "error", "failed", "failure", "content_filter", "safety", "blocked", "refusal", "refused"].includes(finishReason);
}

function eventResponse(event: SessionEventRecord): ProviderChatResponse {
  const metadata = event.metadata ?? {};
  return {
    content: event.content ?? "",
    ...(typeof metadata.finishReason === "string" ? { finishReason: metadata.finishReason } : {}),
    ...(typeof metadata.actualModel === "string" ? { actualModel: metadata.actualModel } : {}),
    ...(typeof metadata.providerRequestId === "string" ? { providerRequestId: metadata.providerRequestId } : {}),
    usage: isUsage(metadata.usage) ? metadata.usage : {},
  };
}

function isUsage(value: unknown): value is ProviderUsage {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

const SUPPRESSED_REPLAY_WRITES = new Set([
  "updateRvSessionState",
  "appendSessionEvent",
  "appendSessionEventWithProviderState",
  "updatePreRevealTranscript",
  "saveSessionSnapshot",
  "sealPreReveal",
  "acceptReveal",
  "appendMonitorIntervention",
  "recordTargetUsage",
]);
