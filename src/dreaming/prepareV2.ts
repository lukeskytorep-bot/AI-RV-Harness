import { learningMarker, pendingSeparator } from "./v2Learning";
import { acceptedPlan, InvalidDreamingCheckpoint } from "./v2Execution";
import { buildDreamingHypothesisView, projectDreamingEvidence } from "./v2EvidenceHistory";
import { buildDreamingV2AliasMap, DREAMING_V2_ALIAS_MAP_VERSION } from "./v2Aliases";
import { sha256Text } from "../application/sha256";
import { profileGenerationDefaults } from "../profileViewerDefaults";
import { resolveGenerationSettings } from "../providers/capabilities";
import { preflightProviderCapacity, streamingTransportMode } from "../providers/capacityPreflight";
import { newRunGenerationSettings } from "../providers/customCompatibility";
import { estimateProviderInputTokens } from "../providers/inputTokenEstimate";
import { discoverOpenRouterModelEndpoints } from "../providers/native";
import { getOperationResourceProfile } from "../providers/operationResourceProfiles";
import { resolveProviderTimeoutPolicy } from "../providers/streamingPolicy";
import { createId } from "../storage/repository";
import { DREAMING_LEXICON_INDEX_VERSION } from "./lexicon";
import { customDreamingExplicitlyNonText, DREAMING_CUSTOM_CAPACITY_POLICY } from "./v2CustomCapacity";
import { readDreamingPreparationInputs, splitDreamingSources, type DreamingPreparationInput } from "./prepare";
import { DREAMING_MAX_REVIEW_TURNS } from "./run";
import { classifyDreamingSourceHistory } from "./sourceHistory";
import { buildDreamingFragmentMap } from "./v2Fragments";
import { dreamingV2OperationKind, dreamingV2Output, dreamingV2PathId, dreamingV2Paths, DREAMING_V2_PREPARATION_PROTOCOL, forecastDreamingV2Messages } from "./v2Messages";
import {
  assertDreamingV2Snapshot, canonicalDreamingJson, DREAMING_V2_CONSOLIDATION_PROTOCOL, DREAMING_V2_DECISION_PLAN_VERSION,
  DREAMING_V2_EXECUTION_PROTOCOL, DREAMING_V2_EXPORT_FORMAT_VERSION, DREAMING_V2_FRAGMENT_MAP_VERSION,
  DREAMING_V2_LEGACY_RESULT_LIMITS, DREAMING_V2_LIMITS, DREAMING_V2_PROMPT_CONTRACT_VERSION,
  DREAMING_V2_RECONSIDERATION_PROTOCOL, DREAMING_V2_REFLECTION_PROTOCOL, DREAMING_V2_TARGET_RESULT_LIMITS,
  DREAMING_V2_VALIDATOR_VERSION, type DreamingV2BudgetProfile, type DreamingV2PathBudget, type DreamingV2Snapshot,
} from "./v2StorageContract";

export type DreamingV2Blocker = "sources" | "capacity" | "transport" | "snapshot_size" | "hypothesis_capacity";

const RESULT_BUDGET_LADDER = [
  { ...DREAMING_V2_TARGET_RESULT_LIMITS, calibrated: false },
  { reviewTokens: 3072, reflectionTokens: 6144, reconsiderationTokens: 10240, calibrated: true },
  { ...DREAMING_V2_LEGACY_RESULT_LIMITS, calibrated: true },
] as const;

export async function prepareDreamingV2(input: DreamingPreparationInput) {
  const { repository, profile, language, requestedSessions } = input;
  if (![10, 20, 30].includes(requestedSessions)) throw new Error("Invalid Dreaming V2 source window.");
  const { scope, viewer, config, model, selection, memory, lexicon }
    = await readDreamingPreparationInputs(input, true);
  const hypothesisScope = { ...scope, language, modelRoute: model.route };
  const [{ catalog, rows }, earlierV1, earlierV2] = await Promise.all([
    repository.dreamingV2.history(hypothesisScope), repository.dreaming.list(scope), repository.dreamingV2.list(hypothesisScope),
  ]);
  const sourceHistory = await classifyDreamingSourceHistory(selection.sources,
    [...earlierV1.filter(run => run.snapshot.language === language && run.snapshot.modelRoute === model.route), ...earlierV2]);
  const [fieldGuideFragments, viewerNotesFragments, aliasMap] = await Promise.all([
    buildDreamingFragmentMap(memory.fieldGuide.content, "FG", DREAMING_V2_FRAGMENT_MAP_VERSION),
    buildDreamingFragmentMap(memory.viewerNotes.content, "VN", DREAMING_V2_FRAGMENT_MAP_VERSION),
    buildDreamingV2AliasMap(selection.sources, catalog.active.map(i => i.id), catalog.terminal.map(i => i.id)),
  ]);
  const hypothesisEvidence = projectDreamingEvidence(catalog, rows, selection.sources);
  const estimateView = (payload: unknown) => estimateProviderInputTokens([{ role: "user", content: JSON.stringify(payload) }]).estimatedInputTokens;
  let hypothesisViewResult = buildDreamingHypothesisView(catalog, hypothesisEvidence, DREAMING_V2_LIMITS.catalogTokens, estimateView);
  const initialBudgetProfile: DreamingV2BudgetProfile = {
    version: 1, estimatorVersion: "conservative-char-v1",
    reviewTokens: DREAMING_V2_TARGET_RESULT_LIMITS.reviewTokens,
    reflectionTokens: DREAMING_V2_TARGET_RESULT_LIMITS.reflectionTokens,
    reconsiderationTokens: DREAMING_V2_TARGET_RESULT_LIMITS.reconsiderationTokens,
    viewTokens: hypothesisViewResult.limitTokens,
    calibrated: false,
  };
  const snapshot: DreamingV2Snapshot = {
    version: 2, language, modelRoute: model.route, sources: selection.sources,
    fieldGuideVersionId: memory.fieldGuide.versionId, viewerNotesVersionId: memory.viewerNotes.versionId,
    hypotheses: catalog, hypothesisEvidence,
    preparation: {
      version: 2, reflectionProtocol: DREAMING_V2_REFLECTION_PROTOCOL, reconsiderationProtocol: DREAMING_V2_RECONSIDERATION_PROTOCOL,
      route: {
        provider: config.provider, providerConfigId: config.id, credentialId: config.credentialId,
        credentialFingerprint: viewer.credentialFingerprint, normalizedBaseUrl: viewer.normalizedBaseUrl ?? null,
        modelId: model.modelId, capabilities: model.capabilities, streamingMode: streamingTransportMode(config, model.modelId),
        customOutputTokenField: config.customOutputTokenField ?? null,
      },
      memory,
      lexicon: { mode: input.lexiconMode, id: lexicon.id, version: lexicon.version, sha256: lexicon.sha256, content: lexicon.content },
      resources: {
        preparationProtocol: DREAMING_V2_PREPARATION_PROTOCOL, executionProtocol: DREAMING_V2_EXECUTION_PROTOCOL, consolidationProtocol: DREAMING_V2_CONSOLIDATION_PROTOCOL, promptContractVersion: DREAMING_V2_PROMPT_CONTRACT_VERSION,
        validatorVersion: DREAMING_V2_VALIDATOR_VERSION, decisionPlanVersion: DREAMING_V2_DECISION_PLAN_VERSION, fragmentMapVersion: DREAMING_V2_FRAGMENT_MAP_VERSION,
        fragmentMaps: {
          field_guide: fieldGuideFragments.map(({ text: _text, ...fragment }) => fragment),
          viewer_notes: viewerNotesFragments.map(({ text: _text, ...fragment }) => fragment),
        }, normalizerVersion: 1, evidenceMergeVersion: 1, exportFormatVersion: DREAMING_V2_EXPORT_FORMAT_VERSION,
        aliasMapVersion: DREAMING_V2_ALIAS_MAP_VERSION, aliasMap,
        budgetProfile: initialBudgetProfile,
        hypothesisView: {
          version: 1, detailedIds: hypothesisViewResult.detailedIds, omittedIds: hypothesisViewResult.omittedIds,
          viewTokens: hypothesisViewResult.viewTokens, limitTokens: hypothesisViewResult.limitTokens,
        },
        ...(config.provider === "custom_openai" ? { customCapacityPolicyVersion: 1 as const } : {}),
        reviewProtocol: 1, lexiconIndexVersion: DREAMING_LEXICON_INDEX_VERSION,
        timeoutMs: input.timeoutMs, sourceHistory, fullSessionRead: false, maxReviewTurns: DREAMING_MAX_REVIEW_TURNS,
        maxDispatches: DREAMING_V2_LIMITS.slots, maxReviewResultTokens: initialBudgetProfile.reviewTokens, slotsPerOperation: 2,
        sourceBatches: [], budgets: [],
        controllerInstruction: language === "pl"
          ? "Dreaming V2. Przegląd, Refleksja, Ponowne rozpatrzenie, Field Guide i Viewer Notes. Dostępne są wyłącznie zamrożone wypowiedzi po Revealu. Maksymalnie 16 slotów. Drugi slot łączy recovery, naprawę formatu i pojemności. Dokumenty mogą pozostać bez zmian."
          : "Dreaming V2. Review, Reflection, Reconsideration, Field Guide and Viewer Notes. Only frozen post-Reveal turns are available. At most 16 slots. Recovery, format repair and capacity repair share the second slot. Documents may stay unchanged.",
      },
    },
  };
  const resources = snapshot.preparation.resources;
  // A legacy skipped Notes stage (e.g. after a successful Guide update) did not revisit pending work.
  const history = earlierV2.filter(r => r.phase !== "cancelled" && !r.memoryConflict)
    .sort((a,b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  const pending: Array<{destination: string; text: string}> = [];
  for (const stage of ["field_guide", "viewer_notes"] as const) {
    const prior = history.find(r => {
      const result = r.memoryV2?.[stage];
      return result && result.status !== "conflict" && (result.status !== "skipped"
        || r.snapshot.preparation.resources.controllerInstruction.startsWith(learningMarker));
    });
    const deferred = prior?.memoryV2?.[stage]?.deferred?.filter(d => d.kind === "promotion" && d.cause === "capacity");
    if (!prior || !deferred?.length) continue;
    // Only the optional historical hint can be skipped. Never bypass live checkpoint validation.
    let plan: Awaited<ReturnType<typeof acceptedPlan>>;
    try {
      plan = await acceptedPlan(prior);
    } catch (error) {
      if (!(error instanceof InvalidDreamingCheckpoint)) throw error;
      continue;
    }
    const current = stage === "field_guide" ? memory.fieldGuide : memory.viewerNotes;
    for (const {key, promotion} of plan?.plan.decisions ?? []) {
      if (promotion?.destination !== stage || !deferred.some(d => d.key === key)) continue;
      if (!current.content.includes(promotion.text)) pending.push({destination: stage, text: promotion.text});
    }
  }
  resources.controllerInstruction = learningMarker + resources.controllerInstruction
    + (pending.length ? pendingSeparator + JSON.stringify(pending) : "");
  const blockers: DreamingV2Blocker[] = [];
  if (selection.selected.length !== requestedSessions) blockers.push("sources");
  const hypothesisContextTokens = hypothesisViewResult.viewTokens;
  if (!hypothesisViewResult.fits) blockers.push("hypothesis_capacity");

  let discovery: ReturnType<typeof discoverOpenRouterModelEndpoints> | undefined;
  const capabilities = config.provider === "openrouter" ? { ...model.capabilities, maxOutputTokens: undefined } : model.capabilities;
  const forecast = async (batches: string[][], profileOverride?: DreamingV2BudgetProfile): Promise<DreamingV2PathBudget[]> => {
    const activeProfile = profileOverride ?? resources.budgetProfile!;
    const projected: DreamingV2Snapshot = {
      ...snapshot,
      preparation: {
        ...snapshot.preparation,
        resources: { ...resources, sourceBatches: batches, budgetProfile: activeProfile, maxReviewResultTokens: activeProfile.reviewTokens },
      },
    };
    return Promise.all(dreamingV2Paths(projected).flatMap(path => ([0, 1] as const).map(async slot => {
      const { operation } = path;
      const { inputTokens, requestBytes, replayUnits, fitsTransport } = forecastDreamingV2Messages(projected, path, slot);
      const requestedOutputTokens = dreamingV2Output(projected, operation, slot);
      const requested = newRunGenerationSettings(config, { ...profileGenerationDefaults(profile, model), maxOutputTokens: requestedOutputTokens });
      const settings = resolveGenerationSettings(capabilities, requested, { provider: config.provider });
      const capacity = await preflightProviderCapacity({
        config, model, inputTokens, settings, requestedOutputTokens,
        credentialScope: viewer.credentialFingerprint, endpointScope: viewer.normalizedBaseUrl ?? "",
        ...(config.provider === "openrouter" && !blockers.length
          ? { discover: id => (discovery ??= discoverOpenRouterModelEndpoints(config, id)), requireFreshDiscovery: true } : {}),
      });
      const kind = dreamingV2OperationKind(operation);
      const timeout = resolveProviderTimeoutPolicy(getOperationResourceProfile(kind).timeoutClass, input.timeoutMs);
      // A Custom server may omit model limits or not fit the *hypothetical largest retry*.
      // That is not proof that its real request cannot run. Keep transport/integrity hard,
      // warn for capacity, and check the REAL measured request before reserving every slot.
      const customAdvisory = config.provider === "custom_openai";
      const unsupportedText = customAdvisory && customDreamingExplicitlyNonText(model.capabilities);
      const advisory = customAdvisory && !unsupportedText && !capacity.verified && fitsTransport;
      return {
        operation, slot, phasePath: dreamingV2PathId(path), inputTokens, requestBytes, replayUnits, requestedOutputTokens,
        settings, timeout, ...capacity, verified: capacity.verified && fitsTransport,
        ...(customAdvisory ? { capacityPolicy: DREAMING_CUSTOM_CAPACITY_POLICY } : {}),
        ...(advisory ? { unconfirmedOutput: true as const } : {}),
        ...(!fitsTransport ? { refusal: "transport" as const, unconfirmedOutput: undefined }
          : unsupportedText || (!capacity.verified && !advisory && !capacity.unconfirmedOutput)
            ? { refusal: "capacity" as const } : {}),
      };
    })));
  };

  let batches = selection.selected.length ? [selection.selected] : [];
  const fits = (budget: DreamingV2PathBudget) => budget.verified || budget.unconfirmedOutput === true;
  let budgets: DreamingV2PathBudget[] = [];
  if (batches.length) {
    // FIX7-I: Calibrate from target result budgets down to legacy baseline so raised defaults never block a run that legacy fit.
    for (const step of RESULT_BUDGET_LADDER) {
      const candidateProfile: DreamingV2BudgetProfile = {
        version: 1, estimatorVersion: "conservative-char-v1",
        reviewTokens: step.reviewTokens, reflectionTokens: step.reflectionTokens, reconsiderationTokens: step.reconsiderationTokens,
        viewTokens: hypothesisViewResult.limitTokens, calibrated: step.calibrated,
      };
      let stepBatches = [selection.selected];
      let stepBudgets = await forecast(stepBatches, candidateProfile);
      if (stepBudgets.some(budget => budget.operation === "review" && !fits(budget))
        && stepBudgets.every(budget => budget.operation === "review" || fits(budget))) {
        const inputs = selection.selected.map(id => estimateProviderInputTokens([{ role: "user", content: JSON.stringify(
          selection.sources.filter(source => source.sessionId === id),
        ) }]).estimatedInputTokens);
        for (let count = 2; count < DREAMING_MAX_REVIEW_TURNS && selection.selected.length >= count; count++) {
          const split = splitDreamingSources(selection.selected, inputs, count);
          if (!split) continue;
          const candidate = await forecast(split.batches, candidateProfile);
          if (candidate.every(fits)) {
            stepBatches = split.batches;
            stepBudgets = candidate;
            break;
          }
        }
      }
      batches = stepBatches;
      budgets = stepBudgets;
      resources.budgetProfile = candidateProfile;
      resources.maxReviewResultTokens = candidateProfile.reviewTokens;
      if (budgets.every(fits)) break;
    }
  }
  resources.sourceBatches = batches;
  resources.budgets = budgets;
  if (budgets.some(budget => budget.refusal === "transport")) blockers.push("transport");
  if (budgets.some(budget => budget.refusal === "capacity")) blockers.push("capacity");

  // Omit absent capability and provider settings before computing the durable hash.
  const frozen = JSON.parse(JSON.stringify(snapshot)) as DreamingV2Snapshot;
  let snapshotSha256: string | null = null;
  if (selection.selected.length && !blockers.includes("hypothesis_capacity")) {
    try {
      await assertDreamingV2Snapshot(frozen);
      snapshotSha256 = await sha256Text(canonicalDreamingJson(frozen));
    } catch {
      blockers.push("snapshot_size");
    }
  }
  return { scope: hypothesisScope, selection, snapshot: frozen, snapshotSha256, blockers, hypothesisContextTokens };
}

export async function startPreparedDreamingV2(input: DreamingPreparationInput, preview: Awaited<ReturnType<typeof prepareDreamingV2>>) {
  const fresh = await prepareDreamingV2(input);
  if (preview.blockers.length || fresh.blockers.length || !preview.snapshotSha256
    || preview.snapshotSha256 !== await sha256Text(canonicalDreamingJson(preview.snapshot))
    || preview.snapshotSha256 !== fresh.snapshotSha256
    || canonicalDreamingJson(preview.scope) !== canonicalDreamingJson(fresh.scope)) {
    throw new Error(input.language === "pl" ? "Dane przebiegu zmieniły się. Wykonaj ponownie próbę na sucho." : "Run inputs changed. Run a new dry run.");
  }
  return input.repository.dreamingV2.create(fresh.scope, createId("dreaming"), fresh.snapshot);
}
