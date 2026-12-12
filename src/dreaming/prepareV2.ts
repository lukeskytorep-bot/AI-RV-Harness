import { assertLegacyDreamingCreationContract } from "./singleDreamingBoundary";
import { projectDreamingEvidence } from "./v2EvidenceHistory";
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
import { sameDreamingGuidePair } from "./commonGuide";
import { DREAMING_LEXICON_INDEX_VERSION } from "./lexicon";
import { customDreamingExplicitlyNonText, DREAMING_CUSTOM_CAPACITY_POLICY } from "./v2CustomCapacity";
import { readDreamingPreparationInputs, splitDreamingSources, type DreamingPreparationInput } from "./prepare";
import { DREAMING_MAX_REVIEW_TURNS } from "./run";
import { classifyDreamingSourceHistory } from "./sourceHistory";
import { dreamingV2OperationKind, dreamingV2Output, dreamingV2PathId, dreamingV2Paths, DREAMING_V2_PREPARATION_PROTOCOL, forecastDreamingV2Messages } from "./v2Messages";
import { assertDreamingV2Snapshot, canonicalDreamingJson, DREAMING_V2_EXECUTION_PROTOCOL, DREAMING_V2_LIMITS, estimateDreamingHypothesisContext, type DreamingV2PathBudget, type DreamingV2Run, type DreamingV2Snapshot } from "./v2StorageContract";

export type DreamingV2Blocker = "sources" | "guide_choice" | "legacy_guide" | "capacity" | "transport" | "snapshot_size" | "hypothesis_capacity";

export async function prepareDreamingV2(input: DreamingPreparationInput) {
  await assertLegacyDreamingCreationContract(input.repository);
  const { repository, profile, language, requestedSessions } = input;
  if (![10, 20, 30].includes(requestedSessions)) throw new Error("Invalid Dreaming V2 source window.");
  const { scope, viewer, config, model, selection, choice, guides, memory, lexicon, unresolvedLegacyGuide }
    = await readDreamingPreparationInputs(input, true);
  const hypothesisScope = { ...scope, language, modelRoute: model.route };
  const [{ catalog, rows }, earlierV1, earlierV2] = await Promise.all([
    repository.dreamingV2.history(hypothesisScope), repository.dreaming.list(scope), repository.dreamingV2.list(hypothesisScope),
  ]);
  const sourceHistory = await classifyDreamingSourceHistory(selection.sources,
    [...earlierV1.filter(run => run.snapshot.language === language && run.snapshot.modelRoute === model.route), ...earlierV2]);
  const snapshot: DreamingV2Snapshot = {
    version: 2, language, modelRoute: model.route, sources: selection.sources, fieldGuideLanguage: choice.language,
    fieldGuideVersionId: memory.fieldGuide.versionId, viewerNotesVersionId: memory.viewerNotes.versionId,
    hypotheses: catalog, hypothesisEvidence: projectDreamingEvidence(catalog, rows, selection.sources),
    preparation: {
      version: 2, reflectionProtocol: 2, reconsiderationProtocol: 2,
      route: {
        provider: config.provider, providerConfigId: config.id, credentialId: config.credentialId,
        credentialFingerprint: viewer.credentialFingerprint, normalizedBaseUrl: viewer.normalizedBaseUrl ?? null,
        modelId: model.modelId, capabilities: model.capabilities, streamingMode: streamingTransportMode(config, model.modelId),
        customOutputTokenField: config.customOutputTokenField ?? null,
      },
      memory,
      lexicon: { mode: input.lexiconMode, id: lexicon.id, version: lexicon.version, sha256: lexicon.sha256, content: lexicon.content },
      resources: {
        preparationProtocol: DREAMING_V2_PREPARATION_PROTOCOL, executionProtocol: DREAMING_V2_EXECUTION_PROTOCOL, consolidationProtocol: 1, promptContractVersion: 2,
        ...(config.provider === "custom_openai" ? { customCapacityPolicyVersion: 1 as const } : {}),
        reviewProtocol: 1, lexiconIndexVersion: DREAMING_LEXICON_INDEX_VERSION,
        timeoutMs: input.timeoutMs, sourceHistory, fullSessionRead: false, maxReviewTurns: DREAMING_MAX_REVIEW_TURNS,
        maxDispatches: DREAMING_V2_LIMITS.slots, maxReviewResultTokens: 2048, slotsPerOperation: 2,
        sourceBatches: [], budgets: [],
        controllerInstruction: language === "pl"
          ? "Dreaming V2. Przegląd, Refleksja, Ponowne rozpatrzenie, Field Guide i Viewer Notes. Dostępne są wyłącznie zamrożone wypowiedzi po Revealu. Maksymalnie 16 slotów. Drugi slot łączy recovery, naprawę formatu i pojemności. Dokumenty mogą pozostać bez zmian."
          : "Dreaming V2. Review, Reflection, Reconsideration, Field Guide and Viewer Notes. Only frozen post-Reveal turns are available. At most 16 slots. Recovery, format repair and capacity repair share the second slot. Documents may stay unchanged.",
      },
    },
  };
  const resources = snapshot.preparation.resources;
  const blockers: DreamingV2Blocker[] = [];
  if (selection.selected.length !== requestedSessions) blockers.push("sources");
  if (choice.needsChoice) blockers.push("guide_choice");
  if (unresolvedLegacyGuide) blockers.push("legacy_guide");
  const hypothesisContextTokens = estimateDreamingHypothesisContext(snapshot);
  if (hypothesisContextTokens > DREAMING_V2_LIMITS.catalogTokens) blockers.push("hypothesis_capacity");

  let discovery: ReturnType<typeof discoverOpenRouterModelEndpoints> | undefined;
  const capabilities = config.provider === "openrouter" ? { ...model.capabilities, maxOutputTokens: undefined } : model.capabilities;
  const forecast = async (batches: string[][]): Promise<DreamingV2PathBudget[]> => {
    const projected = { ...snapshot, preparation: { ...snapshot.preparation, resources: { ...resources, sourceBatches: batches } } };
    return Promise.all(dreamingV2Paths(projected).flatMap(path => ([0, 1] as const).map(async slot => {
      const { operation } = path;
      const { inputTokens, requestBytes, replayUnits, fitsTransport } = forecastDreamingV2Messages(projected, path, slot);
      const requestedOutputTokens = dreamingV2Output(snapshot, operation, slot);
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
  let budgets = batches.length ? await forecast(batches) : [];
  if (budgets.some(budget => budget.operation === "review" && !fits(budget))
    && budgets.every(budget => budget.operation === "review" || fits(budget))) {
    const inputs = selection.selected.map(id => estimateProviderInputTokens([{ role: "user", content: JSON.stringify(
      selection.sources.filter(source => source.sessionId === id),
    ) }]).estimatedInputTokens);
    for (let count = 2; count < DREAMING_MAX_REVIEW_TURNS && selection.selected.length >= count; count++) {
      const split = splitDreamingSources(selection.selected, inputs, count);
      if (!split) continue;
      const candidate = await forecast(split.batches);
      if (candidate.every(fits)) {
        batches = split.batches;
        budgets = candidate;
        break;
      }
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
  return { scope: hypothesisScope, selection, choice, guides, snapshot: frozen, snapshotSha256, blockers, hypothesisContextTokens };
}

export async function startPreparedDreamingV2(input: DreamingPreparationInput, preview: Awaited<ReturnType<typeof prepareDreamingV2>>) {
  await assertLegacyDreamingCreationContract(input.repository);
  const fresh = await prepareDreamingV2(input);
  if (preview.blockers.length || fresh.blockers.length || !preview.snapshotSha256
    || preview.snapshotSha256 !== await sha256Text(canonicalDreamingJson(preview.snapshot))
    || preview.snapshotSha256 !== fresh.snapshotSha256 || !sameDreamingGuidePair(preview.guides, fresh.guides)
    || canonicalDreamingJson(preview.scope) !== canonicalDreamingJson(fresh.scope)) {
    throw new Error(input.language === "pl" ? "Dane przebiegu zmieniły się. Wykonaj ponownie próbę na sucho." : "Run inputs changed. Run a new dry run.");
  }
  const { pl, en } = fresh.guides;
  return input.repository.dreamingV2.create(fresh.scope, createId("dreaming"), fresh.snapshot, {
    pl: pl ? { id: pl.id, content: pl.content } : null,
    en: en ? { id: en.id, content: en.content } : null,
  });
}
