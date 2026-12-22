import { inheritAutomaticRun } from "../application/automaticRun";
import { requireExistingViewerIdentity } from "../aiCenter/viewerIdentitySelection";
import { normalizedViewerBaseUrl, viewerMemoryScope } from "../aiCenter/viewerIdentityRoute";
import { sha256Text } from "../application/sha256";
import { preflightProviderCapacity, streamingTransportMode } from "../providers/capacityPreflight";
import { resolveGenerationSettings } from "../providers/capabilities";
import { estimateProviderInputTokens } from "../providers/inputTokenEstimate";
import { discoverOpenRouterModelEndpoints } from "../providers/native";
import { ANALYTICAL_OUTPUT_INITIAL_TOKENS, ANALYTICAL_OUTPUT_RECOVERY_TOKENS, assertCompleteAnalyticalResponse, isOutputLimitFailure } from "../providers/outputRecovery";
import { executeProviderChat, type ProviderChatAttempt } from "../providers/requestExecutor";
import { classifyProviderFailure, parseProviderResponseEvidence, providerAttemptOutcomes } from "../providers/responseEvidence";
import type { ProviderChatResponse, ProviderMessage } from "../providers/types";
import { runWithStreamingRepetitionGuard } from "../sessions/streamingRepetitionGuard";
import { isTauriRuntime } from "../storage";
import type { AppRepository } from "../storage/repository";
import { assertDreamingReviewPlan, type DreamingReviewRun } from "./review";
import { assertDreamingText, type DreamingAttemptKey, type DreamingLease, type DreamingRun, type DreamingScope } from "./run";
import { learningObjectOutputAllowance } from "../providers/operationResourceProfiles";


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
    || (viewerMemoryScope(config, model.modelId) ?? null) !== route.normalizedBaseUrl
    || (normalizedViewerBaseUrl(config.baseUrl) ?? null) !== (route.transportBaseUrl ?? route.normalizedBaseUrl)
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
  const maximum = (key.operation === "review" || key.operation === "hypotheses_repair")
    ? key.slot === 0 ? ANALYTICAL_OUTPUT_INITIAL_TOKENS : ANALYTICAL_OUTPUT_RECOVERY_TOKENS
    : learningObjectOutputAllowance(capacityTokens, key.slot === 2 ? 1 : key.slot, "training_reveal");
  const budget = preparation.resources.budgets.find(item => item.operation === (key.operation === "hypotheses_repair" ? "review" : key.operation) && item.slot === (key.slot === 2 ? 1 : key.slot));
  if (!budget || (!budget.verified && !budget.unconfirmedOutput && !(config.provider === "custom_openai" && (budget.unconfirmedContext || budget.checkAtDispatch))) || budget.requestedOutputTokens !== maximum || budget.settings.requested.maxOutputTokens !== maximum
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
    dreaming: true, config, model, settings, requestedOutputTokens: maximum,
    inputTokens: estimateProviderInputTokens(messages).estimatedInputTokens,
    credentialScope: viewer.credentialFingerprint, endpointScope: config.baseUrl ?? "",
    ...(config.provider === "openrouter" ? {
      discover: (id: string) => discoverOpenRouterModelEndpoints(config, id),
      requireFreshDiscovery: true, existingRouting: budget.routing,
    } : {}),
  });
  const advisory = (budget.unconfirmedOutput || budget.checkAtDispatch || budget.unconfirmedContext) && capacity.unconfirmedOutput
    || budget.unconfirmedContext && capacity.unconfirmedContext;
  if (!capacity.verified && !advisory) throw new Error("Dreaming payload no longer fits the frozen provider route.");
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
  let dispatch: Awaited<ReturnType<typeof preflightAttempt>>;
  try {
    dispatch = await preflightAttempt(repository, run, key, messages);
  } catch (error) {
    input.signal?.throwIfAborted();
    if (key.operation !== "hypotheses_repair") throw error;
    // No dispatch was made. Settle the optional correction without inventing a receipt.
    await store.settleNotebook(scope, runId, lease, true);
    return;
  }
  const hash = await sha256Text(JSON.stringify({ run: run.snapshotSha256, key, messages, settings: dispatch.settings, routing: dispatch.routing }));
  let reserved = false;
  let blocked = false;
  const heartbeatAbort = new AbortController();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let renewal = Promise.resolve();
  const signal = input.signal ? AbortSignal.any([input.signal, heartbeatAbort.signal]) : heartbeatAbort.signal;
  inheritAutomaticRun(signal, input.signal);
  let response: ProviderChatResponse;
  try {
    signal.throwIfAborted();
    response = await runWithStreamingRepetitionGuard({
      parentSignal: signal, language: run.snapshot.language,
      execute: (guardSignal, internalOnStreamEvent) => executeProviderChat({
        config: dispatch.config, modelId: dispatch.modelId,
        messages, settings: dispatch.settings, timeoutMs: dispatch.timeoutMs,
        operationId: `dreaming.${key.operation}`,
        operationKind: (key.operation === "review" || key.operation === "hypotheses_repair") ? "post_reveal_viewer"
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
