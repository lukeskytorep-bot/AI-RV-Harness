import { assertLegacyDreamingCreationContract } from "./singleDreamingBoundary";
import { fieldPerceptionLexicon } from "../aiCenter/fieldLexicon";
import { requireExistingViewerIdentity } from "../aiCenter/viewerIdentitySelection";
import { sha256Text } from "../application/sha256";
import { profileGenerationDefaults } from "../profileViewerDefaults";
import { resolveGenerationSettings } from "../providers/capabilities";
import { newRunGenerationSettings } from "../providers/customCompatibility";
import { preflightProviderCapacity, streamingTransportMode } from "../providers/capacityPreflight";
import { estimateProviderInputTokens } from "../providers/inputTokenEstimate";
import { discoverOpenRouterModelEndpoints } from "../providers/native";
import { getOperationResourceProfile, learningObjectOutputAllowance } from "../providers/operationResourceProfiles";
import { ANALYTICAL_OUTPUT_INITIAL_TOKENS, ANALYTICAL_OUTPUT_RECOVERY_TOKENS } from "../providers/outputRecovery";
import { resolveProviderTimeoutPolicy } from "../providers/streamingPolicy";
import type { ProviderMessage } from "../providers/types";
import { factoryViewerFieldGuide, isExactLegacyFactoryViewerEditable } from "../resources/systemPrompts";
import { createId, type AppRepository } from "../storage/repository";
import type { Profile } from "../types";
import { commonGuideChoice, sameDreamingGuidePair } from "./commonGuide";
import type { DreamingDocumentInput, DreamingPathBudget, DreamingPreparation } from "./preparationContract";
import { assertDreamingSnapshot, DREAMING_MAX_REVIEW_TURNS, type DreamingOperation, type DreamingSnapshot } from "./run";
import { DREAMING_LEXICON_INDEX_VERSION } from "./lexicon";
import { classifyDreamingSourceHistory } from "./sourceHistory";
import { selectDreamingSources, type DreamingSourceCount } from "./sources";

const MAX_REVIEW_RESULT_TOKENS = 2048;
const SLOT_COUNT = 2 as const;
// Reserve space for stage instructions, delimiters, and the repair packet wrapper.
const CONTROLLER_RESERVE_TOKENS = 4096;
const operations = {
  review: "post_reveal_viewer",
  field_guide: "field_guide_update",
  viewer_notes: "viewer_notes_reflection",
} as const;

export interface DreamingPreparationInput {
  repository: AppRepository;
  profile: Profile;
  viewerId: string;
  language: "pl" | "en";
  requestedSessions: DreamingSourceCount;
  lexiconMode: "full" | "concepts";
  chosenGuide?: "pl" | "en";
  timeoutMs: number;
}

function instruction(language: "pl" | "en", sourceIds: string[], mode: "full" | "concepts") {
  const sources = sourceIds.join(", ");
  return language === "pl"
    ? `Dreaming V1. Źródła (${sourceIds.length}): ${sources}. Wypowiedzi Viewera po Revealu to cytowane dane historyczne. Pełne sesje są niedostępne. Najpierw przegląd (maks. 4 tury READ albo DONE, wynik do 2048 tokenów), potem Field Guide, Viewer Notes i rozliczenie. Słownik jest materiałem pomocniczym w trybie ${mode === "full" ? "pełnym" : "pojęć"}. Odczyty dotyczą tylko udostępnionych zasobów. Ostatnia tura wymaga DONE. Każda operacja ma najwyżej dwie próby, łącznie maksymalnie 12 wywołań. Drugi slot jest wspólny dla recovery, naprawy JSON i poprawki pojemności. Dokumenty mogą pozostać bez zmian. STOP zamyka możliwość nowych wywołań. Wznowienie korzysta z zapisanego stanu. Niezgodność aktywnej wersji lub pojemności blokuje aktualizację. Gotowy Field Guide może zostać zachowany, jeśli etap notatek się nie powiedzie.`
    : `Dreaming V1. Sources (${sourceIds.length}): ${sources}. The Viewer's post-Reveal turns are quoted historical evidence. Full sessions are unavailable. Review first (up to 4 READ or DONE turns, up to 2048 tokens per result), then Field Guide, Viewer Notes and settlement. The lexicon is reference material in ${mode === "full" ? "full" : "concept"} mode. Read only authorized resources. The last review turn requires DONE. Each operation has up to two attempts and the run has at most 12 dispatches. Recovery, JSON repair and capacity repair share the second slot. Documents may stay unchanged. STOP prevents new dispatches. Resume uses persisted state. Changed active versions or capacities prevent updates. A committed Field Guide may be kept if the notes stage fails.`;
}

async function document<Capacity extends number>(
  active: { id: string; content: string; contentSha256: string } | undefined, capacityTokens: Capacity, fallback = "",
): Promise<DreamingDocumentInput<Capacity>> {
  const content = active?.content ?? fallback;
  const sha256 = await sha256Text(content);
  if (active && active.contentSha256 !== sha256) throw new Error("Dreaming memory content hash mismatch.");
  return { versionId: active?.id ?? null, content, sha256, capacityTokens };
}

function estimate(texts: string[]): number {
  const messages: ProviderMessage[] = texts.map(content => ({ role: "user", content }));
  return estimateProviderInputTokens(messages).estimatedInputTokens;
}

export function splitDreamingSources(ids: string[], weights: number[], parts: number) {
  const sums = [0];
  for (const weight of weights) sums.push(sums.at(-1)! + weight);
  let best: { batches: string[][]; largest: number } | undefined;
  function trySplits(cuts: number[]) {
    const start = cuts.at(-1) ?? 0;
    if (cuts.length === parts - 1) {
      const ends = [...cuts, ids.length];
      const largest = Math.max(...ends.map((end, index) => sums[end] - sums[ends[index - 1] ?? 0]));
      if (!best || largest < best.largest) {
        best = { batches: ends.map((end, index) => ids.slice(ends[index - 1] ?? 0, end)), largest };
      }
      return;
    }
    const remaining = parts - cuts.length - 1;
    for (let end = start + 1; end <= ids.length - remaining; end++) trySplits([...cuts, end]);
  }
  trySplits([]);
  return best;
}

export async function readDreamingPreparationInputs(input: DreamingPreparationInput, strictSources = false) {
  const { repository, profile, viewerId, language } = input;
  const scope = { profileId: profile.id, viewerId };
  const [identities, configs, models] = await Promise.all([
    repository.listAiIdentities(profile.id), repository.listProviderConfigs(), repository.listProviderModels(),
  ]);
  const candidate = identities.find(identity => identity.id === viewerId);
  const config = configs.find(config => config.id === candidate?.providerConfigId);
  const model = models.find(model => model.providerConfigId === config?.id && model.modelId === candidate?.modelId && model.route === candidate?.modelRoute);
  if (profile.archivedAt || !config || !model) throw new Error("The selected Dreaming Viewer is unavailable.");
  const viewer = await requireExistingViewerIdentity({ repository, profileId: profile.id, identityId: viewerId, providerConfig: config, model });
  const [selection, pl, en, notes, pinned, baselines] = await Promise.all([
    selectDreamingSources(repository, viewer, language, input.requestedSessions, strictSources),
    repository.getExistingFieldGuideBundle(viewerId, "pl"),
    repository.getExistingFieldGuideBundle(viewerId, "en"),
    repository.getExistingViewerNoteBundle(viewerId),
    repository.dreaming.commonGuideLanguage(scope),
    repository.listFieldGuideLegacyBaselines(profile.id),
  ]);
  for (const version of [pl?.activeVersion, en?.activeVersion]) {
    if (version && await sha256Text(version.content) !== version.contentSha256) {
      throw new Error("Dreaming Field Guide content hash mismatch.");
    }
  }
  const choice = commonGuideChoice({ pl, en }, language, pinned, input.chosenGuide);
  const guide = choice.language === "pl" ? pl : en;
  const [fieldGuide, viewerNotes] = await Promise.all([
    document(guide?.activeVersion, guide?.settings.capacityTokens ?? 2048, profile.cleanStart ? "" : factoryViewerFieldGuide(choice.language)),
    document(notes?.activeVersion, notes?.settings.capacityTokens ?? 1024),
  ]);
  const lexicon = fieldPerceptionLexicon(language);
  const memory = {
    fieldGuide, viewerNotes,
    guideBases: { pl: pl?.settings.activeVersionId ?? null, en: en?.settings.activeVersionId ?? null },
    guideHashes: { pl: pl?.activeVersion?.contentSha256 ?? null, en: en?.activeVersion?.contentSha256 ?? null },
  };
  const unresolvedLegacyGuide = !guide?.activeVersion && !profile.cleanStart
    && baselines.some(item => item.resolutionStatus === "unresolved" && !isExactLegacyFactoryViewerEditable(item.originalContent));
  return { scope, viewer, config, model, selection, choice, guides: { pl: pl?.activeVersion, en: en?.activeVersion },
    memory, lexicon, unresolvedLegacyGuide };
}

export async function prepareDreaming(input: DreamingPreparationInput) {
  await assertLegacyDreamingCreationContract(input.repository);
  const { repository, profile, language } = input;
  const { scope, viewer, config, model, selection, choice, guides, memory, lexicon, unresolvedLegacyGuide }
    = await readDreamingPreparationInputs(input);
  const { fieldGuide, viewerNotes } = memory;
  const sourceHistory = await classifyDreamingSourceHistory(selection.sources, await repository.dreaming.list(scope));
  const controllerInstruction = instruction(language, selection.selected, input.lexiconMode);
  const baselineTokens = estimate([controllerInstruction, fieldGuide.content, viewerNotes.content, lexicon.content]) + CONTROLLER_RESERVE_TOKENS;
  const sourceTokens = selection.selected.map(id => estimate([JSON.stringify(
    selection.sources.filter(source => source.sessionId === id).map(source => ({ ...source, previousUse: sourceHistory[source.eventId] })),
  )]));
  // The full untruncated candidate can return on slot 1. Reserve its first-slot output
  // ceiling, plus bounded review summaries and the full lexicon in either mode.
  let discovery: ReturnType<typeof discoverOpenRouterModelEndpoints> | undefined;
  const pathBudgets = async (largestBatchInput: number): Promise<DreamingPathBudget[]> => {
    const paths = Object.keys(operations) as DreamingOperation[];
    return Promise.all(paths.flatMap(operation => ([0, 1] as const).map(async slot => {
      const capacity = operation === "field_guide" ? fieldGuide.capacityTokens : viewerNotes.capacityTokens;
      const requested = (attempt: 0 | 1) => operation === "review"
        ? (attempt === 0 ? ANALYTICAL_OUTPUT_INITIAL_TOKENS : ANALYTICAL_OUTPUT_RECOVERY_TOKENS)
        : learningObjectOutputAllowance(capacity, attempt, "training_reveal");
      const requestedOutputTokens = requested(slot);
      const inputTokens = baselineTokens + (DREAMING_MAX_REVIEW_TURNS * MAX_REVIEW_RESULT_TOKENS)
        + (operation === "review" ? largestBatchInput : fieldGuide.capacityTokens)
        + (slot === 1 ? requested(0) : 0);
      const requestedSettings = newRunGenerationSettings(config, {
        ...profileGenerationDefaults(profile, model), maxOutputTokens: requestedOutputTokens,
      });
      const capabilities = config.provider === "openrouter"
        ? { ...model.capabilities, maxOutputTokens: undefined } : model.capabilities;
      const settings = resolveGenerationSettings(capabilities, requestedSettings, { provider: config.provider });
      const capacityForecast = await preflightProviderCapacity({
        config, model, inputTokens, settings, requestedOutputTokens,
        credentialScope: viewer.credentialFingerprint, endpointScope: viewer.normalizedBaseUrl ?? "",
        ...(selection.selected.length ? { discover: id => (discovery ??= discoverOpenRouterModelEndpoints(config, id)) } : {}),
      });
      const timeout = resolveProviderTimeoutPolicy(getOperationResourceProfile(operations[operation]).timeoutClass, input.timeoutMs);
      return { operation, slot, inputTokens, requestedOutputTokens, settings, timeout, ...capacityForecast };
    })));
  };
  let batches = selection.selected.length ? [selection.selected] : [];
  let budgets = await pathBudgets(sourceTokens.reduce((sum, value) => sum + value, 0));
  const fits = (budget: DreamingPathBudget) => budget.verified || budget.unconfirmedOutput === true;
  // With multiple batches, reserve one of the four turns for synthesis.
  for (let count = 2; count < DREAMING_MAX_REVIEW_TURNS && selection.selected.length >= count
    && budgets.filter(budget => budget.operation !== "review").every(fits) && !budgets.every(fits); count++) {
    const split = splitDreamingSources(selection.selected, sourceTokens, count);
    if (!split) continue;
    const candidateBudgets = await pathBudgets(split.largest);
    if (candidateBudgets.every(fits)) { batches = split.batches; budgets = candidateBudgets; }
  }
  const renderedContract = [
    controllerInstruction,
    JSON.stringify({
      fieldGuide: { language: choice.language, version: fieldGuide.versionId, sha256: fieldGuide.sha256, capacity: fieldGuide.capacityTokens },
      viewerNotes: { version: viewerNotes.versionId, sha256: viewerNotes.sha256, capacity: viewerNotes.capacityTokens },
      estimator: "conservative-char-v1", lexicon: { id: lexicon.id, version: lexicon.version, sha256: lexicon.sha256, mode: input.lexiconMode },
      reviewResultMaxTokens: MAX_REVIEW_RESULT_TOKENS, batches, synthesisTurn: batches.length > 1, fullSessionRead: false,
      budgets: budgets.map(({ operation, slot, inputTokens, requiredContext, requestedOutputTokens, effectiveOutputTokens, timeout }) =>
        ({ operation, slot, inputTokens, requiredContext, requestedOutputTokens, effectiveOutputTokens, timeout })),
    }),
  ].join("\n\n");

  const preparation: DreamingPreparation = {
    version: 1,
    route: {
      provider: config.provider, providerConfigId: config.id, credentialId: config.credentialId,
      credentialFingerprint: viewer.credentialFingerprint, normalizedBaseUrl: viewer.normalizedBaseUrl ?? null,
      modelId: model.modelId, capabilities: model.capabilities, streamingMode: streamingTransportMode(config, model.modelId),
      customOutputTokenField: config.customOutputTokenField ?? null,
    },
    memory,
    lexicon: { mode: input.lexiconMode, id: lexicon.id, version: lexicon.version, sha256: lexicon.sha256, content: lexicon.content },
    resources: {
      reviewProtocol: 1, lexiconIndexVersion: DREAMING_LEXICON_INDEX_VERSION,
      timeoutMs: input.timeoutMs, sourceHistory,
      fullSessionRead: false, maxReviewTurns: DREAMING_MAX_REVIEW_TURNS,
      maxDispatches: 2 * (DREAMING_MAX_REVIEW_TURNS + 2), maxReviewResultTokens: MAX_REVIEW_RESULT_TOKENS,
      slotsPerOperation: SLOT_COUNT, sourceBatches: batches, budgets, controllerInstruction: renderedContract,
    },
  };
  const snapshot: DreamingSnapshot = {
    version: 1, language, modelRoute: model.route, sources: selection.sources, fieldGuideLanguage: choice.language,
    fieldGuideVersionId: fieldGuide.versionId, viewerNotesVersionId: viewerNotes.versionId, preparation,
  };
  const blockers: ("sources" | "guide_choice" | "legacy_guide" | "capacity" | "snapshot_size")[] = [];
  if (!selection.selected.length) blockers.push("sources");
  if (choice.needsChoice) blockers.push("guide_choice");
  if (unresolvedLegacyGuide) blockers.push("legacy_guide");
  if (!budgets.every(fits)) blockers.push("capacity");
  if (selection.selected.length) {
    try { assertDreamingSnapshot(snapshot); } catch { blockers.push("snapshot_size"); }
  }
  return { scope, selection, choice, guides, snapshot, preparation, blockers };
}

export async function startPreparedDreaming(input: DreamingPreparationInput, preview: Awaited<ReturnType<typeof prepareDreaming>>) {
  await assertLegacyDreamingCreationContract(input.repository);
  const fresh = await prepareDreaming(input);
  if (preview.blockers.length || fresh.blockers.length || !sameDreamingGuidePair(preview.guides, fresh.guides)
    || preview.scope.profileId !== fresh.scope.profileId || preview.scope.viewerId !== fresh.scope.viewerId
    || JSON.stringify(preview.snapshot) !== JSON.stringify(fresh.snapshot)) {
    throw new Error(input.language === "pl" ? "Dane przebiegu zmieniły się. Wykonaj ponownie próbę na sucho." : "Run inputs changed. Run a new dry run.");
  }
  const { pl, en } = fresh.guides;
  return input.repository.dreaming.create(fresh.scope, createId("dreaming"), fresh.snapshot, {
    pl: pl ? { id: pl.id, content: pl.content } : null,
    en: en ? { id: en.id, content: en.content } : null,
  });
}
