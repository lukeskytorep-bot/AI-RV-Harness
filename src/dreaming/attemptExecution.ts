import { DreamingCancellation, safeRequestId, type DispatchDiagnostic } from "./v2Diagnostic";
import { normalizeProviderCallError } from "../providers/providerError";
import { expectedV2Memory, ownV2MemoryHistory } from "../storage/dreamingV2Memory";
import { readDreamingDocumentTask } from "./v2Consolidation";
import { assessCustomDreamingCapacity, DREAMING_CUSTOM_CAPACITY_POLICY } from "./v2CustomCapacity";
import { matchesDreamingEvidenceHistory } from "./v2EvidenceHistory";
import { requireExistingViewerIdentity } from "../aiCenter/viewerIdentitySelection";
import { normalizedViewerBaseUrl } from "../aiCenter/viewerIdentityRoute";
import { sha256Text } from "../application/sha256";
import { preflightProviderCapacity, streamingTransportMode } from "../providers/capacityPreflight";
import { resolveGenerationSettings } from "../providers/capabilities";
import { estimateProviderInputTokens } from "../providers/inputTokenEstimate";
import { discoverOpenRouterModelEndpoints } from "../providers/native";
import { ANALYTICAL_OUTPUT_INITIAL_TOKENS, ANALYTICAL_OUTPUT_RECOVERY_TOKENS, assertCompleteAnalyticalResponse, isOutputLimitFailure } from "../providers/outputRecovery";
import { executeProviderChat, ProviderExecutionError, type ProviderChatAttempt } from "../providers/requestExecutor";
import { classifyProviderFailure, parseProviderResponseEvidence, providerAttemptOutcomes } from "../providers/responseEvidence";
import type { ProviderChatResponse, ProviderMessage } from "../providers/types";
import { isStreamingRepetitionRunawayError, runWithStreamingRepetitionGuard } from "../sessions/streamingRepetitionGuard";
import { isTauriRuntime } from "../storage";
import type { AppRepository } from "../storage/repository";
import { assertDreamingReviewPlan, dreamingReviewProgress, type DreamingReviewRun } from "./review";
import { assertDreamingText, type DreamingAttemptKey, type DreamingLease, type DreamingRun, type DreamingScope } from "./run";
import { learningObjectOutputAllowance } from "../providers/operationResourceProfiles";
import { dreamingReplyFailure } from "./responseJson";
import { buildDreamingV2Messages, DREAMING_V2_DIAGNOSTIC_UNITS, DREAMING_V2_PREPARATION_PROTOCOL,
  dreamingV2OperationKind, dreamingV2Output, dreamingV2PathId, measureDreamingV2Messages } from "./v2Messages";
import { canonicalDreamingJson, readCanonicalDreamingJson, type DreamingV2Attempt, type DreamingV2Run, type HypothesisScope,
  type HypothesisSettlement } from "./v2StorageContract";


async function currentReviewRoute(repository: AppRepository, run: DreamingReviewRun) {
  const { route } = assertDreamingReviewPlan(run);
  const [profiles, configs, models] = await Promise.all([
    repository.listProfiles(), repository.listProviderConfigs(), repository.listProviderModels(),
  ]);
  const config = configs.find(candidate => candidate.id === route.providerConfigId);
  const model = models.find(candidate => candidate.providerConfigId === route.providerConfigId
    && candidate.modelId === route.modelId && candidate.route === run.snapshot.modelRoute);
  if (!profiles.some(profile => profile.id === run.scope.profileId && !profile.archivedAt)
    || !config || !model || config.provider !== route.provider || config.credentialId !== route.credentialId
    || (normalizedViewerBaseUrl(config.baseUrl) ?? null) !== route.normalizedBaseUrl
    || streamingTransportMode(config, model.modelId) !== route.streamingMode
    || (config.customOutputTokenField ?? null) !== route.customOutputTokenField) {
    throw new Error("Dreaming Viewer route changed after preparation.");
  }
  const viewer = await requireExistingViewerIdentity({
    repository, profileId: run.scope.profileId, identityId: run.scope.viewerId, providerConfig: config, model,
  });
  if (viewer.credentialFingerprint !== route.credentialFingerprint) throw new Error("Dreaming Viewer credential changed after preparation.");
  return { config: { ...config, credentialFingerprint: viewer.credentialFingerprint }, model, viewer };
}

async function preflightAttempt(repository: AppRepository, run: DreamingRun, key: DreamingAttemptKey, messages: ProviderMessage[]) {
  const preparation = assertDreamingReviewPlan(run);
  const { config, model, viewer } = await currentReviewRoute(repository, run);
  const capacityTokens = key.operation === "field_guide" ? preparation.memory.fieldGuide.capacityTokens : preparation.memory.viewerNotes.capacityTokens;
  const maximum = key.operation === "review"
    ? key.slot === 0 ? ANALYTICAL_OUTPUT_INITIAL_TOKENS : ANALYTICAL_OUTPUT_RECOVERY_TOKENS
    : learningObjectOutputAllowance(capacityTokens, key.slot, "training_reveal");
  const budget = preparation.resources.budgets.find(item => item.operation === key.operation && item.slot === key.slot);
  if (!budget || (!budget.verified && !budget.unconfirmedOutput) || budget.requestedOutputTokens !== maximum || budget.settings.requested.maxOutputTokens !== maximum
    || (config.provider === "openrouter" && !budget.routing?.only?.length)) {
    throw new Error("Dreaming output budget was not verified at preparation.");
  }
  const capabilities = config.provider === "openrouter" ? { ...model.capabilities, maxOutputTokens: undefined } : model.capabilities;
  const settings = resolveGenerationSettings(capabilities, budget.settings.requested, { provider: config.provider });
  if (settings.effective.maxOutputTokens !== maximum
    || JSON.stringify(settings.effective) !== JSON.stringify(budget.settings.effective)) {
    throw new Error("Dreaming effective model settings changed after preparation.");
  }
  const capacity = await preflightProviderCapacity({
    config, model, settings, requestedOutputTokens: maximum,
    inputTokens: estimateProviderInputTokens(messages).estimatedInputTokens,
    credentialScope: viewer.credentialFingerprint, endpointScope: config.baseUrl ?? "",
    ...(config.provider === "openrouter" ? {
      discover: (id: string) => discoverOpenRouterModelEndpoints(config, id),
      requireFreshDiscovery: true, existingRouting: budget.routing,
    } : {}),
  });
  if (!capacity.verified && !(budget.unconfirmedOutput && capacity.unconfirmedOutput)) throw new Error("Dreaming payload no longer fits the frozen provider route.");
  return { config, modelId: model.modelId, capabilities: model.capabilities, settings, routing: capacity.routing, timeoutMs: preparation.resources.timeoutMs };
}

function responseReceipt(response: ProviderChatResponse, contractSha256: string) {
  const parsed = parseProviderResponseEvidence(response.responseEvidence);
  const evidence = parsed && parseProviderResponseEvidence({
    ...parsed, providerRequestId: parsed.providerRequestId ?? response.providerRequestId,
    finishReason: parsed.finishReason ?? response.finishReason,
    usage: { ...response.usage, ...parsed.usage },
  });
  if (!evidence) return { outcome: { kind: "dispatch_unknown" as const } };
  try {
    assertCompleteAnalyticalResponse({ ...response, finishReason: evidence.finishReason ?? response.finishReason });
    if (/content_filter|safety|refusal|tool_calls/i.test(evidence.finishReason ?? response.finishReason ?? "")) {
      throw new Error("Unexpected Dreaming final response.");
    }
    assertDreamingText(response.content);
  } catch (error) {
    return { outcome: { kind: "failed" as const, reason: isOutputLimitFailure(error) ? "output_limit" as const : "invalid_output" as const, evidence } };
  }
  return {
    receipt: {
      text: response.content,
      evidence,
      contractSha256,
      responseId: evidence.providerRequestId,
      inputTokens: evidence.usage?.inputTokens,
      outputTokens: evidence.usage?.outputTokens,
    },
  };
}

export interface DreamingExecutionInput {
  repository: AppRepository;
  scope: DreamingScope;
  runId: string;
  signal?: AbortSignal;
  attempt?: ProviderChatAttempt;
}

export async function loadDreamingRun({ repository, scope, runId }: DreamingExecutionInput) {
  const run = await repository.dreaming.get(scope, runId);
  if (!run) throw new Error("Dreaming run not found.");
  return run;
}

export async function withDreamingLease<T>(input: DreamingExecutionInput, execute: (lease: DreamingLease) => Promise<T>) {
  const { repository, scope, runId } = input;
  input.signal?.throwIfAborted();
  const owner = crypto.randomUUID();
  const lease = await repository.dreaming.claim(scope, runId, owner);
  try {
    return await execute(lease);
  } finally {
    const run = await repository.dreaming.get(scope, runId);
    if (run?.owner === owner && run.ownerEpoch === lease.epoch && run.expiresAt > Date.now()) {
      await repository.dreaming.stop(scope, runId, lease);
    }
  }
}

export async function dispatchDreamingAttempt(
  input: DreamingExecutionInput, lease: DreamingLease, run: DreamingRun, key: DreamingAttemptKey, messages: ProviderMessage[],
  beforeReserve?: () => Promise<boolean>,
) {
  const { repository, scope, runId } = input;
  const store = repository.dreaming;
  input.signal?.throwIfAborted();
  if (!input.attempt && !isTauriRuntime()) {
    throw new Error(run.snapshot.language === "pl" ? "Przegląd Dreaming wymaga aplikacji desktopowej." : "Dreaming review requires the desktop app.");
  }
  const dispatch = await preflightAttempt(repository, run, key, messages);
  const hash = await sha256Text(JSON.stringify({ run: run.snapshotSha256, key, messages, settings: dispatch.settings, routing: dispatch.routing }));
  let reserved = false;
  let blocked = false;
  const heartbeatAbort = new AbortController();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let renewal = Promise.resolve();
  const signal = input.signal ? AbortSignal.any([input.signal, heartbeatAbort.signal]) : heartbeatAbort.signal;
  let response: ProviderChatResponse;
  try {
    signal.throwIfAborted();
    response = await runWithStreamingRepetitionGuard({
      parentSignal: signal, language: run.snapshot.language,
      execute: (guardSignal, internalOnStreamEvent) => executeProviderChat({
        config: dispatch.config, modelId: dispatch.modelId,
        messages, settings: dispatch.settings, timeoutMs: dispatch.timeoutMs,
        operationId: `dreaming.${key.operation}`,
        operationKind: key.operation === "review" ? "post_reveal_viewer"
          : key.operation === "field_guide" ? "field_guide_update" : "viewer_notes_reflection",
        configuredRetries: 0, capacityProtectedRouting: true, requireVerifiedRouting: true,
        providerRouting: dispatch.routing, signal: guardSignal, internalOnStreamEvent, attempt: input.attempt,
        onAttemptStart: async () => {
          const current = await currentReviewRoute(repository, run);
          if (JSON.stringify(current.config) !== JSON.stringify(dispatch.config)
            || JSON.stringify(current.model.capabilities) !== JSON.stringify(dispatch.capabilities)) {
            throw new Error("Dreaming provider configuration changed during preflight.");
          }
          guardSignal.throwIfAborted();
          if (beforeReserve && !await beforeReserve()) {
            blocked = true;
            throw new Error("Dreaming memory dispatch was blocked by a conflict.");
          }
          guardSignal.throwIfAborted();
          await store.reserve(scope, runId, lease, key, hash);
          reserved = true;
          heartbeat = setInterval(() => {
            renewal = renewal.then(async () => {
              if (!signal.aborted) await store.renew(scope, runId, lease);
            }).catch(error => heartbeatAbort.abort(error));
          }, 10_000);
        },
      }),
    });
  } catch (error) {
    if (heartbeat) clearInterval(heartbeat);
    await renewal;
    if (blocked && !reserved) return;
    if (!reserved || heartbeatAbort.signal.aborted) throw error;
    const outcome = classifyProviderFailure(error);
    const evidence = outcome === "response_finished"
      ? providerAttemptOutcomes(error).find(attempt => attempt.outcome === "response_finished")?.responseEvidence : undefined;
    await store.record(scope, runId, lease, key, outcome === "dispatch_unknown"
      ? { kind: "dispatch_unknown" }
      : { kind: "failed", reason: isOutputLimitFailure(error) ? "output_limit" : "provider_failure", evidence });
    input.signal?.throwIfAborted();
    return;
  } finally {
    if (heartbeat) clearInterval(heartbeat);
  }
  await renewal;
  heartbeatAbort.signal.throwIfAborted();
  const receipt = responseReceipt(response, hash);
  if (receipt.receipt) {
    await store.recordResponse(scope, runId, lease, key, receipt.receipt);
  } else {
    await store.record(scope, runId, lease, key, receipt.outcome);
  }
}

export class DreamingV2MemoryConflict extends Error {}

async function assertCurrentV2Documents(repository: AppRepository, run: DreamingV2Run) {
  const { viewerId } = run.scope;
  const { memory } = run.snapshot.preparation;
  const [guide, notes] = await Promise.all([
    repository.getExistingFieldGuideBundle(viewerId),
    repository.getExistingViewerNoteBundle(viewerId),
  ]);
  const settled = run.memoryV2?.field_guide;
  const id = settled ? settled.versionId : memory.fieldGuide.versionId;
  const hash = settled ? settled.documentSha256 : memory.fieldGuide.sha256;
  const active = guide?.activeVersion;
  if ((guide?.settings.activeVersionId ?? null) !== id || (active?.id ?? null) !== id
    || (active && (await sha256Text(active.content) !== hash || active.contentSha256 !== hash))) {
    throw new DreamingV2MemoryConflict("Dreaming V2 Field Guide changed after preparation.");
  }
  if ((guide?.settings.capacityTokens ?? 2048) !== memory.fieldGuide.capacityTokens
    || (notes?.settings.capacityTokens ?? 1024) !== memory.viewerNotes.capacityTokens
    || (notes?.settings.activeVersionId ?? null) !== memory.viewerNotes.versionId
    || (notes?.activeVersion?.id ?? null) !== memory.viewerNotes.versionId
    || (notes?.activeVersion && await sha256Text(notes.activeVersion.content) !== memory.viewerNotes.sha256)) {
    throw new DreamingV2MemoryConflict("Dreaming V2 document base changed after preparation.");
  }
  return guide?.activeVersion?.content ?? memory.fieldGuide.content;
}

interface DreamingV2ReservationInput {
  repository: AppRepository;
  scope: HypothesisScope;
  runId: string;
  expectedRevision: number;
  lease: DreamingLease;
  key: { operation: DreamingV2Attempt["operation"]; turn: number; slot: 0 | 1 };
  acceptedPlan?: string;
  acceptedReflection?: string;
  diagnostic?: string;
  signal?: AbortSignal;
}

function stableJson(value: unknown) {
  return canonicalDreamingJson(JSON.parse(JSON.stringify(value)));
}

export class DreamingV2PreflightRefusal extends Error {
  constructor(readonly code: NonNullable<DreamingV2Run["preflightRefusal"]>, message: string) {
    super(message);
  }
}

/** Rebuild the exact request from durable state before consuming a slot. */
export async function reservePreparedDreamingV2Attempt(input: DreamingV2ReservationInput) {
  const { repository, scope, runId, lease, expectedRevision, key } = input;
  const store = repository.dreamingV2;
  const run = await store.get(scope, runId);
  const stage = key.operation === "field_guide" || key.operation === "viewer_notes" ? key.operation : undefined;
  if (!run || run.revision !== expectedRevision || run.owner !== lease.owner || run.ownerEpoch !== lease.epoch
    || run.phase !== "running" || run.expiresAt <= Date.now() || run.memoryConflict || run.preflightRefusal || (!stage && run.settlementSha256)) {
    throw new Error("Dreaming V2 lease or revision changed.");
  }
  const { resources, route } = run.snapshot.preparation;
  if (resources.preparationProtocol !== DREAMING_V2_PREPARATION_PROTOCOL) throw new Error("Unverified Dreaming V2 preparation.");
  const { catalog, rows } = await store.history(scope);
  if (stage && !ownV2MemoryHistory(run, rows)) throw new DreamingV2MemoryConflict("Dreaming V2 hypothesis catalog changed.");
  if (!stage && (!matchesDreamingEvidenceHistory(run.snapshot.hypothesisEvidence, rows)
    || catalog.sha256 !== run.snapshot.hypotheses.sha256 || catalog.revision !== run.snapshot.hypotheses.revision)) {
    throw new Error("Dreaming V2 hypothesis catalog changed.");
  }
  const review = dreamingReviewProgress(run);
  const prior = run.attempts.at(-1);
  const sameTurn = prior?.operation === key.operation && prior.turn === key.turn;
  if (key.operation === "review" ? review.state !== "ready" || review.unvalidated
    || review.turn !== key.turn || review.slot !== key.slot
    : review.state !== "done" || key.turn !== 0 || (key.slot === 0 && sameTurn)) {
    throw new Error("Dreaming V2 phase or slot is unavailable.");
  }
  if (key.operation === "reflection" && run.attempts.some(attempt => attempt.operation === "reconsideration")) {
    throw new Error("Dreaming V2 Reflection has already ended.");
  }
  const reflection = run.attempts.find(attempt => attempt.operation === "reflection"
    && attempt.outcome?.kind === "response_received" && attempt.outcome.validation?.kind === "accepted")?.outcome;
  if (key.operation === "reconsideration"
    && (reflection?.kind !== "response_received" || !input.acceptedReflection
      || reflection.validation?.kind !== "accepted"
      || await sha256Text(input.acceptedReflection) !== reflection.validation.acceptedSha256)) {
    throw new Error("Dreaming V2 needs the complete accepted Reflection.");
  }
  const guideResult = run.memoryV2?.field_guide;
  if (stage) {
    const reconsideration = run.attempts.find(attempt => attempt.operation === "reconsideration"
      && attempt.outcome?.kind === "response_received" && attempt.outcome.validation?.kind === "accepted")?.outcome;
    const analysisRow = rows.find(row => row.runId === run.id && !row.stage);
    const frozenPlanSha256 = resources.decisionPlanVersion === 2 && analysisRow
      ? readCanonicalDreamingJson<HypothesisSettlement>(analysisRow.payload).binding?.decisionPlanSha256
      : reconsideration?.kind === "response_received" && reconsideration.validation?.kind === "accepted" ? reconsideration.validation.normalization?.canonicalSha256 : undefined;
    if (![1, 2, 3].includes(resources.consolidationProtocol ?? 0) || !run.settlementSha256 || run.memoryV2?.[stage]
      || (stage === "viewer_notes" && (!guideResult || guideResult.status === "conflict"))
      || !input.acceptedPlan || reconsideration?.kind !== "response_received" || reconsideration.validation?.kind !== "accepted"
      || await sha256Text(input.acceptedPlan) !== frozenPlanSha256) {
      throw new Error("Dreaming document requires an accepted consolidation plan.");
    }
    const { task } = await readDreamingDocumentTask(run, stage, input.acceptedPlan, guideResult?.promotedKeys);
    if (!task.maintenance.length && !task.promotions.length) throw new Error("Dreaming document has no approved work.");
  }
  const settledGuide = stage ? await assertCurrentV2Documents(repository, run) : undefined;
  const budget = resources.budgets.find(item => item.phasePath === dreamingV2PathId({
    operation: key.operation, turn: key.turn, batch: key.operation === "review" ? review.batch : 0,
  }) && item.slot === key.slot);
  const maximum = dreamingV2Output(run.snapshot, key.operation, key.slot);
  if (!budget || (!budget.verified && !budget.unconfirmedOutput) || budget.requestedOutputTokens !== maximum || budget.settings.requested.maxOutputTokens !== maximum
    || budget.requestBytes === undefined || budget.replayUnits === undefined) throw new Error("Unverified Dreaming V2 payload budget.");
  const raw = key.slot === 1 && sameTurn && prior?.outcome?.kind === "response_received" ? prior.outcome.receipt.text : undefined;
  const reason = key.slot === 1 && sameTurn && prior?.slot === 0 ? dreamingReplyFailure(prior.outcome) : undefined;
  if ((key.slot === 1 && !reason) || (raw !== undefined && raw.length > budget.replayUnits)
    || (input.diagnostic?.length ?? 0) > DREAMING_V2_DIAGNOSTIC_UNITS) {
    throw new DreamingV2PreflightRefusal("complete_reply_exceeds_budget", "Dreaming V2 cannot replay the complete previous response within the frozen budget.");
  }
  const messages = buildDreamingV2Messages(run.snapshot, key.operation, key.slot, {
    review, acceptedReflection: input.acceptedReflection, acceptedPlan: input.acceptedPlan, settledGuide,
    guideAppliedKeys: guideResult?.promotedKeys, previous: { raw, reason, diagnostic: input.diagnostic },
  });
  const measured = measureDreamingV2Messages(messages);
  if (!measured.fitsTransport || measured.requestBytes > budget.requestBytes || measured.inputTokens > budget.inputTokens) {
    throw new DreamingV2PreflightRefusal("payload_exceeds_budget", "Dreaming V2 payload exceeds the frozen input or transport budget.");
  }

  const current = await currentReviewRoute(repository, run);
  if (stableJson(current.model.capabilities) !== stableJson(route.capabilities)) throw new Error("Dreaming V2 model capabilities changed.");
  const { config, model, viewer } = current;
  const capabilities = config.provider === "openrouter" ? { ...model.capabilities, maxOutputTokens: undefined } : model.capabilities;
  const settings = resolveGenerationSettings(capabilities, budget.settings.requested, { provider: config.provider });
  if (settings.effective.maxOutputTokens !== maximum || stableJson(settings.effective) !== stableJson(budget.settings.effective)
    || (config.provider === "openrouter" && !budget.routing?.only?.length)) throw new Error("Dreaming V2 provider settings changed.");
  const capacity = await preflightProviderCapacity({
    config, model, settings, requestedOutputTokens: maximum, inputTokens: measured.inputTokens,
    credentialScope: viewer.credentialFingerprint, endpointScope: viewer.normalizedBaseUrl ?? "",
    ...(config.provider === "openrouter" ? { requireFreshDiscovery: true, existingRouting: budget.routing,
      discover: id => discoverOpenRouterModelEndpoints(config, id) } : {}),
  });
  const conditionalCustom = config.provider === "custom_openai"
    && budget.capacityPolicy === DREAMING_CUSTOM_CAPACITY_POLICY;
  if (conditionalCustom) {
    const actual = assessCustomDreamingCapacity(model.capabilities, measured.inputTokens, maximum);
    if (!actual.allowed) throw new DreamingV2PreflightRefusal("payload_exceeds_budget",
      `Dreaming V2 Custom OpenAI actual request does not fit verified model limits (required context: ${actual.requiredContext}, available: ${actual.knownContext ?? "unknown"}, requested output: ${maximum}, output limit: ${actual.knownOutput ?? "unknown"}). No attempt was reserved; perform a fresh Dry Run after adjusting the provider.`);
  }
  if (!capacity.verified && !(budget.unconfirmedOutput && (capacity.unconfirmedOutput || conditionalCustom))) {
    throw new Error("Dreaming V2 provider capacity is no longer verified.");
  }
  await assertCurrentV2Documents(repository, run);
  if (stableJson(await currentReviewRoute(repository, run)) !== stableJson(current)) {
    throw new Error("Dreaming V2 provider route changed during preflight.");
  }
  const contractSha256 = await sha256Text(stableJson({ snapshotSha256: run.snapshotSha256, key, messages, settings, routing: capacity.routing }));
  input.signal?.throwIfAborted();
  const reservation: DreamingV2Attempt = {
    operation: key.operation, turn: key.turn, slot: key.slot, ownerEpoch: lease.epoch, contractSha256, outcome: null,
    ...(stage === "viewer_notes" ? { guideDependency: { versionId: expectedV2Memory(run).expectedGuideId,
      sha256: expectedV2Memory(run).expectedGuideHash } } : {}),
  };
  const attempts = [...run.attempts, reservation];
  await store.saveAttempts(scope, runId, lease, expectedRevision, attempts);
  return { messages, config, modelId: model.modelId, settings, routing: capacity.routing, timeout: budget.timeout,
    contractSha256, reservedRun: { ...run, revision: expectedRevision + 1, attempts } };
}

export type DreamingV2ExecutionInput = Omit<DreamingExecutionInput, "scope"> & { scope: HypothesisScope; onRun?: (run: DreamingV2Run) => void };

export async function dispatchDreamingV2Attempt(
  input: DreamingV2ExecutionInput, lease: DreamingLease, run: DreamingV2Run, key: DreamingV2ReservationInput["key"],
  acceptedReflection?: string, repairDiagnostic?: string, acceptedPlan?: string,
) {
  input.signal?.throwIfAborted();
  if (!input.attempt && !isTauriRuntime()) throw new Error("Dreaming V2 requires the desktop app.");
  const { repository, scope, runId } = input;
  const store = repository.dreamingV2;
  const dispatch = await reservePreparedDreamingV2Attempt({
    repository, runId, scope, lease, expectedRevision: run.revision, key, acceptedReflection, diagnostic: repairDiagnostic, acceptedPlan, signal: input.signal,
  });
  const heartbeatAbort = new AbortController();
  const signal = input.signal ? AbortSignal.any([input.signal, heartbeatAbort.signal]) : heartbeatAbort.signal;
  let renewed = false;
  let started: number | undefined;
  let requestSignal: AbortSignal | undefined;
  let requestId: string | null = null;
  let providerOutcome: DispatchDiagnostic["providerOutcome"] = "dispatch_unknown";
  let source: DispatchDiagnostic["source"] = "unknown";
  let rule: string | null = null;
  let characters: number | null = null;
  let renewal = Promise.resolve();
  const heartbeat = setInterval(() => {
    renewal = renewal.then(async () => {
      if (signal.aborted) return;
      await store.updateLease(scope, runId, lease, "renew");
      renewed = true;
    }).catch(error => heartbeatAbort.abort(error));
  }, 10_000);
  let outcome: DreamingV2Attempt["outcome"];
  let memoryConflict: DreamingV2MemoryConflict | undefined;
  try {
    input.onRun?.(dispatch.reservedRun);
    const response = await runWithStreamingRepetitionGuard({
      parentSignal: signal, language: run.snapshot.language,
      execute: (guardSignal, internalOnStreamEvent) => {
        requestSignal = guardSignal;
        return executeProviderChat({
            config: dispatch.config, modelId: dispatch.modelId, messages: dispatch.messages,
            settings: dispatch.settings, timeoutMs: run.snapshot.preparation.resources.timeoutMs,
            operationId: `dreaming.v2.${key.operation}`, operationKind: dreamingV2OperationKind(key.operation),
            configuredRetries: 0, capacityProtectedRouting: true, requireVerifiedRouting: true,
            providerRouting: dispatch.routing, signal: guardSignal, internalOnStreamEvent, attempt: input.attempt,
            onAttemptStart: async () => {
              guardSignal.throwIfAborted();
              if (key.operation === "field_guide" || key.operation === "viewer_notes") {
                try {
                  await assertCurrentV2Documents(repository, run);
                  if (!ownV2MemoryHistory(run, (await store.history(scope)).rows)) {
                    throw new DreamingV2MemoryConflict("Dreaming V2 hypothesis catalog changed before dispatch.");
                  }
                } catch (error) {
                  if (error instanceof DreamingV2MemoryConflict) memoryConflict = error;
                  throw error;
                }
              }
              const current = await currentReviewRoute(repository, run);
              if (stableJson(current.config) !== stableJson(dispatch.config)
                || stableJson(current.model.capabilities) !== stableJson(run.snapshot.preparation.route.capabilities)) {
                throw new Error("Dreaming V2 provider changed before dispatch.");
              }
              guardSignal.throwIfAborted();
              started = performance.now();
            },
          }).catch(error => {
            requestId = safeRequestId(providerAttemptOutcomes(error).at(-1)?.transportRequestId);
            throw error;
          });
      },
    });
    requestId = safeRequestId(response.transportRequestId);
    source = "response_received";
    const parsed = responseReceipt(response, dispatch.contractSha256);
    if (parsed.receipt || parsed.outcome?.kind === "failed") providerOutcome = "response_finished";
    outcome = parsed.receipt ? { kind: "response_received", receipt: {
      ...parsed.receipt, rawSha256: await sha256Text(parsed.receipt.text),
    } } : parsed.outcome;
  } catch (error) {
    const kind = classifyProviderFailure(error);
    const evidence = providerAttemptOutcomes(error).find(attempt => attempt.outcome === "response_finished")?.responseEvidence;
    const parent = input.signal?.reason;
    const details = error instanceof ProviderExecutionError ? error.causeError.details : normalizeProviderCallError(error).details;
    const loop = !signal.aborted && requestSignal?.aborted && requestSignal.reason === error
      && isStreamingRepetitionRunawayError(error) ? error : undefined;
    source = signal.aborted ? parent instanceof DreamingCancellation ? parent.source : "unknown"
      : loop ? "stream_repetition_detected" : details.code === "timeout" ? "provider_timeout"
      : kind === "dispatch_unknown" ? "unknown" : "provider_failure";
    if (loop) {
      rule = loop.finding.rule ?? "unspecified";
      characters = loop.originalLength;
    }
    if (!loop && !signal.aborted && details.httpStatus !== 499) providerOutcome = kind;
    outcome = loop ? { kind: "failed", reason: "provider_failure" }
      : details.httpStatus === 499 || kind === "dispatch_unknown" || signal.aborted ? { kind: "dispatch_unknown" } : {
      kind: "failed", reason: isOutputLimitFailure(error) ? "output_limit" : "provider_failure",
      ...(evidence ? { evidence } : {}),
    };
  } finally {
    clearInterval(heartbeat);
    await renewal;
  }
  const diagnostic: DispatchDiagnostic = {
    version: 1, source, rule, characters, requestId, providerOutcome, renewal: heartbeatAbort.signal.aborted ? "failed" : renewed ? "ok" : "none",
    elapsedMs: started === undefined ? null : Math.max(0, Math.round(performance.now() - started)),
    retry: outcome.kind === "response_received" ? "validation" : key.slot ? "blocked"
      : outcome.kind === "failed" ? "eligible" : "approval",
  };
  const problem = (code: string) => new Error(`Dreaming V2 ${code} · ${key.operation}/${key.turn}/${key.slot} · ${source} · ${diagnostic.elapsedMs ?? "?"} ms`);
  const current = await store.get(scope, runId).catch(() => {
    throw problem(heartbeatAbort.signal.aborted ? "lease_renewal_failed" : "checkpoint_read_failed");
  });
  const reservation = current?.attempts.at(-1);
  if (!current || current.owner !== lease.owner || current.ownerEpoch !== lease.epoch || current.expiresAt <= Date.now()
    || !reservation || reservation.outcome !== null || reservation.contractSha256 !== dispatch.contractSha256) {
    throw problem("ownership_lost");
  }
  if (heartbeatAbort.signal.aborted && outcome.kind !== "response_received") throw problem("lease_renewal_failed");
  await store.saveAttempts(scope, runId, lease, current.revision, [
    ...current.attempts.slice(0, -1), { ...reservation, outcome: { ...outcome, diagnostic } },
  ]).catch(() => { throw problem("checkpoint_write_failed"); });
  if (heartbeatAbort.signal.aborted) throw problem("lease_renewal_failed");
  input.signal?.throwIfAborted();
  if (memoryConflict) throw memoryConflict;
}
