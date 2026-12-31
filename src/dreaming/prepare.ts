import { documentPrompt, reviewPrompt } from "./standardPrompts";
import { fieldPerceptionLexicon } from "../aiCenter/fieldLexicon";
import { normalizedViewerBaseUrl } from "../aiCenter/viewerIdentityRoute";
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
import { factoryViewerFieldGuide } from "../resources/systemPrompts";
import { createId, type AppRepository } from "../storage/repository";
import type { Profile } from "../types";
import { verifyDreamingGuide } from "./commonGuide";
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
  timeoutMs: number;
}

function instruction(language: "pl" | "en", sourceIds: string[]) {
  const sources = sourceIds.join(", ");
  return language === "pl"
    ? `Dreaming. Źródła (${sourceIds.length}): ${sources}. Wypowiedzi Viewera po Revealu to cytowane dane historyczne. Pełne sesje są niedostępne. Najpierw przegląd (maks. 4 tury DONE, wynik do 2048 tokenów), potem Field Guide, Viewer Notes i rozliczenie. Słownik jest materiałem pomocniczym w trybie pełnym. Odczyty dotyczą tylko udostępnionych zasobów. Ostatnia tura wymaga DONE. Po dwóch próbach FG lub VN można jeszcze raz skrócić dokument, jeśli nadal przekracza limit. Łącznie maksymalnie 15 wywołań, w tym jedna opcjonalna korekta notesu. Drugi slot jest wspólny dla recovery, naprawy JSON i poprawki pojemności. Dokumenty mogą pozostać bez zmian. STOP zamyka możliwość nowych wywołań. Wznowienie korzysta z zapisanego stanu. Niezgodność aktywnej wersji lub pojemności blokuje aktualizację. Gotowy Field Guide może zostać zachowany, jeśli etap notatek się nie powiedzie.`
    : `Dreaming. Sources (${sourceIds.length}): ${sources}. The Viewer's post-Reveal turns are quoted historical evidence. Full sessions are unavailable. Review first (up to 4 DONE turns, up to 2048 tokens per result), then Field Guide, Viewer Notes and settlement. The lexicon is reference material in full mode. Read only authorized resources. The last review turn requires DONE. FG and VN each allow one extra compression if the second attempt exceeds capacity. At most 15 dispatches including one optional notebook correction. Recovery, JSON repair and capacity repair share the second slot. Documents may stay unchanged. STOP prevents new dispatches. Resume uses persisted state. Changed active versions or capacities prevent updates. A committed Field Guide may be kept if the notes stage fails.`;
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
  const [selection, guide, notes] = await Promise.all([
    selectDreamingSources(repository, viewer, language, input.requestedSessions, strictSources),
    repository.getExistingFieldGuideBundle(viewerId),
    repository.getExistingViewerNoteBundle(viewerId),
  ]);
  await verifyDreamingGuide(guide);
  const [fieldGuide, viewerNotes] = await Promise.all([
    document(guide?.activeVersion, guide?.settings.capacityTokens ?? 2048, profile.cleanStart ? "" : factoryViewerFieldGuide(language)),
    document(notes?.activeVersion, notes?.settings.capacityTokens ?? 1024),
  ]);
  const lexicon = fieldPerceptionLexicon(language);
  const memory = {
    fieldGuide, viewerNotes,
  };
  return { scope, viewer, config, model, selection,
    memory, lexicon };
}

export async function prepareDreaming(input: DreamingPreparationInput, mode: "preview" | "start" = "preview") {
  const { repository, profile, language } = input;
  const { scope, viewer, config, model, selection, memory, lexicon }
    = await readDreamingPreparationInputs(input);
  const { fieldGuide, viewerNotes } = memory;
  const sourceHistory = await classifyDreamingSourceHistory(selection.sources, await repository.dreaming.list(scope));
  const controllerInstruction = instruction(language, selection.selected);
  const notebook = await repository.dreaming.notebook(scope);
  const reviewSize = Math.max(...(["single", "batch", "synthesis"] as const).map(phase => {
    const prompt = reviewPrompt(language, phase, MAX_REVIEW_RESULT_TOKENS, notebook);
    return estimate([prompt.system, prompt.task]);
  }));
  const stageTokens = {
    review: reviewSize + estimate([JSON.stringify({ hypotheses: notebook.content }), fieldGuide.content, viewerNotes.content, lexicon.content]),
    field_guide: estimate([documentPrompt(language, true, fieldGuide.capacityTokens), fieldGuide.content, lexicon.content]),
    viewer_notes: estimate([documentPrompt(language, false, viewerNotes.capacityTokens), viewerNotes.content]),
  };
  const sourceTokens = selection.selected.map(id => estimate([JSON.stringify(
    selection.sources.filter(source => source.sessionId === id).map(source => ({ ...source, previousUse: sourceHistory[source.eventId] })),
  )]));
  // The full untruncated candidate can return on slot 1. Reserve its first-slot output
  // ceiling, plus bounded review summaries and the full lexicon.
  let discovery: ReturnType<typeof discoverOpenRouterModelEndpoints> | undefined;
  const pathBudgets = async (largestBatchInput: number): Promise<DreamingPathBudget[]> => {
    const paths = Object.keys(operations) as DreamingOperation[];
    return Promise.all(paths.flatMap(operation => ([0, 1] as const).map(async slot => {
      const capacity = operation === "field_guide" ? fieldGuide.capacityTokens : viewerNotes.capacityTokens;
      const requested = (attempt: 0 | 1) => operation === "review"
        ? (attempt === 0 ? ANALYTICAL_OUTPUT_INITIAL_TOKENS : ANALYTICAL_OUTPUT_RECOVERY_TOKENS)
        : learningObjectOutputAllowance(capacity, attempt, "training_reveal");
      const requestedOutputTokens = requested(slot);
      const inputTokens = stageTokens[operation] + CONTROLLER_RESERVE_TOKENS + (DREAMING_MAX_REVIEW_TURNS * MAX_REVIEW_RESULT_TOKENS)
        + (operation === "review" ? largestBatchInput : fieldGuide.capacityTokens)
        + (slot === 1 ? requested(0) : 0);
      const requestedSettings = newRunGenerationSettings(config, {
        ...profileGenerationDefaults(profile, model), maxOutputTokens: requestedOutputTokens,
      });
      // Advertised output limits inform diagnostics, never silently omit the requested budget.
      const capabilities = { ...model.capabilities, maxOutputTokens: undefined };
      const settings = resolveGenerationSettings(capabilities, requestedSettings, { provider: config.provider });
      const capacityForecast = await preflightProviderCapacity({
        dreaming: true, config, model, inputTokens, settings, requestedOutputTokens,
        credentialScope: viewer.credentialFingerprint, endpointScope: normalizedViewerBaseUrl(config.baseUrl) ?? "",
        ...(mode === "preview" && selection.selected.length ? { discover: id => (discovery ??= discoverOpenRouterModelEndpoints(config, id)) } : {}),
      });
      const timeout = resolveProviderTimeoutPolicy(getOperationResourceProfile(operations[operation]).timeoutClass, input.timeoutMs);
      // Recovery contains the actual previous reply, often much shorter than its maximum.
      const checkAtDispatch = config.provider === "custom_openai" && slot === 1
        && capabilities.contextTokens !== undefined && capabilities.contextTokens < capacityForecast.requiredContext
        && capabilities.contextTokens >= capacityForecast.requiredContext - requested(0)
        && capabilities.inputModalities.includes("text") && capabilities.outputModalities.includes("text")
        && capacityForecast.effectiveOutputTokens === requestedOutputTokens;
      return { operation, slot, inputTokens, requestedOutputTokens, settings, timeout, ...capacityForecast,
        ...(checkAtDispatch ? { checkAtDispatch: true as const } : {}) };
    })));
  };
  let batches = selection.selected.length ? [selection.selected] : [];
  let budgets = await pathBudgets(sourceTokens.reduce((sum, value) => sum + value, 0));
  // Partition only by the local context estimate. Discovery and optional retries
  // must never veto a request or change the execution plan after a dry run.
  const context = model.capabilities.contextTokens;
  const reviewFits = (plans: DreamingPathBudget[]) => !context
    || plans.filter(item => item.operation === "review").every(item => item.requiredContext <= context);
  for (let count = 2; count < DREAMING_MAX_REVIEW_TURNS && selection.selected.length >= count
    && !reviewFits(budgets); count++) {
    const split = splitDreamingSources(selection.selected, sourceTokens, count);
    if (!split) continue;
    const candidateBudgets = await pathBudgets(split.largest);
    if (reviewFits(candidateBudgets)) { batches = split.batches; budgets = candidateBudgets; }
  }
  const renderedContract = [
    controllerInstruction,
    JSON.stringify({
      fieldGuide: { version: fieldGuide.versionId, sha256: fieldGuide.sha256, capacity: fieldGuide.capacityTokens },
      viewerNotes: { version: viewerNotes.versionId, sha256: viewerNotes.sha256, capacity: viewerNotes.capacityTokens },
      estimator: "conservative-char-v1", lexicon: { id: lexicon.id, version: lexicon.version, sha256: lexicon.sha256, mode: "full" },
      reviewResultMaxTokens: MAX_REVIEW_RESULT_TOKENS, batches, synthesisTurn: batches.length > 1, fullSessionRead: false,
      budgets: budgets.map(({ operation, slot, inputTokens, requiredContext, requestedOutputTokens, effectiveOutputTokens, timeout }) =>
        ({ operation, slot, inputTokens, requiredContext, requestedOutputTokens, effectiveOutputTokens, timeout })),
    }),
  ].join("\n\n");

  const preparation: DreamingPreparation = {
    notebook,
    version: 1,
    route: {
      provider: config.provider, providerConfigId: config.id, credentialId: config.credentialId,
      ...(config.provider === "custom_openai" && config.stableViewerIdentity ? { transportBaseUrl: normalizedViewerBaseUrl(config.baseUrl) } : {}),
      credentialFingerprint: viewer.credentialFingerprint, normalizedBaseUrl: viewer.normalizedBaseUrl ?? null,
      modelId: model.modelId, capabilities: model.capabilities, streamingMode: streamingTransportMode(config, model.modelId),
      customOutputTokenField: config.customOutputTokenField ?? null,
    },
    memory,
    lexicon: { mode: "full", id: lexicon.id, version: lexicon.version, sha256: lexicon.sha256, content: lexicon.content },
    resources: {
      reviewProtocol: 1, promptVersion: 2, lexiconIndexVersion: DREAMING_LEXICON_INDEX_VERSION,
      timeoutMs: input.timeoutMs, sourceHistory,
      fullSessionRead: false, maxReviewTurns: DREAMING_MAX_REVIEW_TURNS,
      shortSources: true, finalCompression: true, maxDispatches: 3 + 2 * (DREAMING_MAX_REVIEW_TURNS + 2), maxReviewResultTokens: MAX_REVIEW_RESULT_TOKENS,
      slotsPerOperation: SLOT_COUNT, sourceBatches: batches, budgets, controllerInstruction: renderedContract,
    },
  };
  const snapshot: DreamingSnapshot = {
    version: 1, language, modelRoute: model.route, sources: selection.sources,
    fieldGuideVersionId: fieldGuide.versionId, viewerNotesVersionId: viewerNotes.versionId, preparation,
  };
  const blockers: ("sources" | "snapshot_size")[] = [];
  if (!selection.selected.length) blockers.push("sources");
  if (selection.selected.length) {
    try { assertDreamingSnapshot(snapshot); } catch { blockers.push("snapshot_size"); }
  }
  // Compare operator intent independently of discovery. Only the freshly resolved
  // request is persisted, and this preview key never enters the run or a prompt.
  const generationIntent = JSON.stringify([
    profile.credentialProvider, profile.defaultViewerModelId, profile.defaultViewerTemperature,
    profile.defaultViewerReasoningEffort, profile.defaultViewerCustomTemperatureMode,
    profile.defaultViewerCustomReasoningMode, profile.defaultViewerOpenRouterSampling,
    config.customCompatibilityProfile,
  ]);
  return { scope, selection, snapshot, preparation, blockers, generationIntent };
}

type Plan = Awaited<ReturnType<typeof prepareDreaming>>;

function executionInputs(plan: Plan) {
  const { route, resources, ...documents } = plan.preparation;
  const { capabilities, ...binding } = route;
  const { controllerInstruction, sourceBatches, budgets: _budgets, ...policy } = resources;
  return JSON.stringify({ ...plan.snapshot, preparation: {
    ...documents, binding, policy, generationIntent: plan.generationIntent,
  } });
}

export async function startPreparedDreaming(input: DreamingPreparationInput, preview?: Plan) {
  const fresh = await prepareDreaming(input, "start");
  const pl = input.language === "pl";
  if (fresh.blockers.includes("sources")) throw new Error(pl ? "Brak zgodnych ukończonych sesji." : "No matching completed sessions.");
  if (fresh.blockers.includes("snapshot_size")) throw new Error(pl ? "Nieprawidłowy lub zbyt duży pakiet Dreaming." : "Invalid or oversized Dreaming snapshot.");
  if (preview && !preview.blockers.length && (preview.scope.profileId !== fresh.scope.profileId
    || preview.scope.viewerId !== fresh.scope.viewerId || executionInputs(preview) !== executionInputs(fresh))) {
    throw new Error(pl ? "Dane przebiegu zmieniły się. Sprawdź wybór i naciśnij Start ponownie." : "Run inputs changed. Check your selection and press Start again.");
  }
  return input.repository.dreaming.create(fresh.scope, createId("dreaming"), fresh.snapshot);
}
