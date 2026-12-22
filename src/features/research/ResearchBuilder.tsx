import { beginAutomaticRun } from "../../application/automaticRun";
import { researchConditionDisplayLabel, researchAssignmentDisplayStatus } from "../../i18n/researchDisplay";
import { formatResearchPreflightMessage } from "../../i18n/researchPreflight";
import { withResearchSelectedBlocks } from "../../research/contextRuntime";
import { ResearchContextConditionsEditor, createDefaultResearchContextConditions, contextBlockLabel, contextModeLabel } from "./ResearchContextDesignBuilder";
import { targetCodePolicy } from "../../resources/rvLiteTargetCode";
import { TargetCodePreview, TargetCodeResultsView } from "./TargetCodeResearch";
import { newRunGenerationSettings } from "../../providers/customCompatibility";
import { ResearchEvaluationPanels } from "./ResearchEvaluationPanels";
import { ResearchContextEvidencePanel } from "./ResearchContextEvidencePanel";
import { ResearchPartialScores } from "./ResearchPartialScores";
import { useWorkflowOwnership } from "../../components/useWorkflowOwnership";
import { researchScope, canEndResearchExecution, type ResearchExecutionTermination } from "../../research/executionLifecycle";
import { getUncertainResearchJudges } from "../../research/judgeRecovery";
import { VIEWER_OUTPUT_INITIAL_TOKENS } from "../../sessions/viewerOutputRecovery";
import { Archive, Check, ChevronRight, CircleStop, FlaskConical, LockKeyhole, Play, RotateCcw, Search, ShieldCheck, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { getCopy } from "../../i18n";
import type { GenerationSettings, ProviderConfig, ProviderModel, ReasoningEffort } from "../../providers/types";
import type { JudgeScoreRecord } from "../../judge/types";
import { resolveGenerationSettings } from "../../providers/capabilities";
import { createAndLockResearch, freezeResearchViewerOutputPolicy, executeResearchSessions, judgeResearch, prepareInterruptedResearchRetry, unblindAndComputeResearch } from "../../research/engine";
import { stableStringify, validateConfig } from "../../research/planner";
import { runResearchPreflight, type ResearchPreflightInventory } from "../../research/preflight";
import { RESEARCH_CONTEXT_BLOCK_KEYS, type ResearchAssignmentRecord, type ResearchConditionDefinition, type ResearchConfig, type ResearchFieldGuideSnapshot, type ResearchPreflightResult, type ResearchProjectRecord, type ResearchProtocolSelection, type ResearchResults, type ResearchTemplateType, type ResearchViewerControl } from "../../research/types";
import { isTauriRuntime } from "../../storage";
import type { AppRepository } from "../../storage/repository";
import type { TargetRecord, TargetUsageRecord } from "../../targets/types";
import { targetHasSupportedReveal, userTargetKind } from "../../targets/service";
import { localizedTargetTitle } from "../../targets/localization";
import type { AppSettings, InterfaceLanguage, Profile, Workspace } from "../../types";
import { resolveSessionLanguage } from "../../domain/localization";
import { exportResearchPackage } from "../../exports/research";
import { sampleResearchTargetIds, type ResearchTargetSelectionMode, type ResearchTargetSource } from "../../research/targetSelection";
import { profileGenerationDefaults } from "../../profileViewerDefaults";
import { sharedResearchCapabilities, type SharedResearchCapabilities } from "../../research/studyControls";
import { assertResearchSamplingSupported, researchRequestedSamplingValue, researchSamplingFromProfile } from "../../research/samplingPolicy";
import { buildResearchSamplingConditions, researchSamplingConfigurationCount, researchSamplingSessionCount } from "../../research/samplingDesign";
import { buildResearchSamplingDesignFromForm, ResearchSamplingDesignControls, researchSamplingFormFromRequested, type ResearchSamplingFormState } from "./ResearchSamplingDesignControls";
import { reasoningOptions } from "../../providers/modelReasoningRegistry";
import { chooseDirectory } from "../../storage/native";
import { SessionInspection } from "../../components/SessionInspection";
import { useAppDialogs } from "../../components/AppDialogProvider";
import { prepareViewerNotesForSession } from "../../aiCenter/viewerNotes";
import type { ViewerNotesSessionSnapshot } from "../../aiCenter/types";
import { ModelRouteSelect } from "../../components/ModelRouteSelect";
import { findModelByRouteKey, isRouteAllowedForCredential, modelRouteKeyFor, modelsForCredential, providerConfigsForCredential } from "../../modelRoutes";
import { resolveTechnicalWorkspaceForProfile } from "../../application/technicalWorkspace";
import { aiIsBeDisplayName } from "../../domain/isBeIdentity";
import {
  captureCurrentResearchFieldGuide,
  listResearchFieldGuideHistory,
  lockedOnlyResearchPrompt,
  manualResearchPromptSnapshot,
  researchLockedViewerVersions,
  researchPromptFromFieldGuide,
  validateResearchFieldGuideSelection,
} from "../../research/fieldGuidePolicy";
import { createResearchProtocolSelection, researchProtocolLabel, researchProtocolViewerCalls } from "../../research/protocolPolicy";
import { assertPreparedContextResearchDraft, prepareContextResearchDraft } from "../../research/contextLockPreparation";
import type { ResearchContextEditorCondition } from "../../research/contextDesignDraft";
import { lockedViewerBaseVocabulary, lockedViewerIdentity } from "../../resources/systemPrompts";

type Copy = ReturnType<typeof getCopy>;

function researchReasoningLabel(copy: Copy, model: ProviderModel | null, effort: ReasoningEffort): string {
  const option = model ? reasoningOptions(model.capabilities.reasoning).find((item) => item.value === effort) : undefined;
  if (!option) return effort.toUpperCase();
  return option.verification === "unverified" ? `${option.label} · ${copy.unverified}` : option.label;
}

const TEMPLATE_ORDER: ResearchTemplateType[] = ["reasoning", "temperature", "profile", "model", "practice", "system_prompt", "viewer_notes", "context_instructions", "sampling", "target_code"];

export function researchBaseModelInventorySignature(models: ProviderModel[]): string {
  return models.map(modelRouteKeyFor).sort().join("|");
}

export function resolveResearchBaseModelKey(profile: Profile | null, models: ProviderModel[]): string {
  const preferred = models.find((model) => model.modelId === profile?.defaultViewerModelId) ?? models[0];
  return preferred ? modelRouteKeyFor(preferred) : "";
}

export function reconcileResearchBaseModelKey(profile: Profile | null, models: ProviderModel[], currentKey: string): string {
  return models.some((model) => modelRouteKeyFor(model) === currentKey)
    ? currentKey
    : resolveResearchBaseModelKey(profile, models);
}

export function ResearchBuilder({ copy, settings, profiles, workspaces, repository }: { copy: Copy; settings: AppSettings; profiles: Profile[]; workspaces: Workspace[]; repository: AppRepository | null }) {
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [models, setModels] = useState<ProviderModel[]>([]);
  const [targets, setTargets] = useState<TargetRecord[]>([]);
  const [usage, setUsage] = useState<TargetUsageRecord[]>([]);
  const [projects, setProjects] = useState<ResearchProjectRecord[]>([]);
  const [template, setTemplate] = useState<ResearchTemplateType | null>(null);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = async () => {
    if (!repository) return;
    const [nextProviders, nextModels, nextTargets, nextUsage, nextProjects] = await Promise.all([
      repository.listProviderConfigs(), repository.listProviderModels(), repository.listTargets(), repository.listTargetUsage(), repository.listResearchProjects(),
    ]);
    setProviders(nextProviders); setModels(nextModels); setTargets(nextTargets); setUsage(nextUsage); setProjects(nextProjects);
  };

  useEffect(() => {
    let cancelled = false;
    if (!repository) { setLoading(false); return; }
    void refresh().finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [repository]);

  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null;
  if (loading) return <div className="research-builder-loading">…</div>;
  if (activeProject && repository) return <ResearchProjectView copy={copy} repository={repository} project={activeProject} onRefresh={refresh} onBack={() => setActiveProjectId(null)} />;
  if (template && repository) return <ResearchConfigBuilder copy={copy} settings={settings} repository={repository} profiles={profiles} workspaces={workspaces} providers={providers} models={models} targets={targets} usage={usage} template={template} onBack={() => setTemplate(null)} onLocked={async (project) => { await refresh(); setTemplate(null); setActiveProjectId(project.id); }} />;

  return <div className="research-hub">
    <section className="panel research-projects-panel"><div className="research-section-head"><div><strong>{copy.existingResearch}</strong><small>{projects.length}</small></div></div>{projects.length ? <div className="research-project-list">{projects.map((project) => <button key={project.id} onClick={() => setActiveProjectId(project.id)}><span><strong>{project.name}</strong><small>{templateName(copy, project.templateType)} · {researchStateLabel(copy, project.state)}</small></span><ChevronRight size={15} /></button>)}</div> : <p className="research-empty">{copy.noResearchProjects}</p>}</section>
    <div className="template-grid">{TEMPLATE_ORDER.map((type, index) => <button className="template-card research-template-button" key={type} onClick={() => setTemplate(type)}><span className="template-number">{String(index + 1).padStart(2, "0")}</span><FlaskConical size={22} /><h3>{templateName(copy, type)}</h3><p>{templateMeta(copy, type)}</p><span className="status-chip ready"><Check size={12} />{copy.newResearch}</span></button>)}</div>
  </div>;
}

export function ResearchHelpContent({ language }: { language: InterfaceLanguage }) {
  if (language === "pl") return <>
    <p className="module-help-lead">Instrukcja krok po kroku i słownik pojęć</p>
    <p>Badania służą do porównywania warunków, które mogą wpływać na jakość sesji AI Viewera: poziomu wysiłku rozumowania, temperatury (jeśli model ją obsługuje), modelu, Profilu i powiązanego klucza API, efektu praktyki, konfiguracji próbkowania oraz wariantów instrukcji systemowej i kontekstu. Kalibrację należy traktować osobno dla każdej pary Profil–model. Można na przykład porównać dwa Profile używające tego samego modelu albo pięć modeli dostępnych w jednym Profilu.</p>
    <p>Wbudowana instrukcja systemowa Viewera wykorzystuje wiedzę z dokumentu <em>AI Field Perception Lexicon</em>, który można przeczytać w Ustawieniach. Warianty instrukcji systemowej pozwalają sprawdzić, które wskazówki pomagają danemu modelowi, a które nie poprawiają wyników.</p>
    <ol><li>Wybierz rodzaj badania.</li><li>Ustaw porównywane warunki, cele i liczbę powtórzeń.</li><li>Opcjonalnie uruchom <strong>Podgląd planu</strong> — nic nie wysyła do modeli i nie generuje kosztów.</li><li>Uruchom wymaganą <strong>kontrolę wstępną</strong>.</li><li>Po zaliczeniu kontroli wstępnej wykonaj wymaganą <strong>blokadę eksperymentu</strong>.</li><li>W widoku zablokowanego projektu wybierz <strong>Uruchom badanie</strong>.</li><li>Po sesjach przejdź do oceny i wyników. Możesz użyć maksymalnie trzech sędziów AI; oceniają anonimowe pakiety, wyniki są zamrażane, a warunki ujawniane dopiero później.</li></ol>
    <dl><div><dt>Podgląd planu</dt><dd>Podgląd planu bez wywołań modeli i kosztów.</dd></div><div><dt>Kontrola wstępna</dt><dd>Kontrola kompletności tras, modeli, celów, ustawień i zgodności przed startem.</dd></div><div><dt>Blokada eksperymentu</dt><dd>Niezmienny zapis planu eksperymentu, warunków i kolejności.</dd></div><div><dt>Zaślepienie</dt><dd>Ukrycie warunku i tożsamości wykonawcy przed sędzią.</dd></div><div><dt>Sędzia AI</dt><dd>Model oceniający zgodność zapisu sprzed ujawnienia z prawdziwym celem.</dd></div><div><dt>Zamrożone oceny</dt><dd>Oceny zostały zapisane i nie można ich zmienić.</dd></div><div><dt>Ujawnienie warunków</dt><dd>Ujawnienie mapowania anonimowych sesji na warunki po zamrożeniu ocen.</dd></div></dl>
  </>;
  return <>
    <p className="module-help-lead">Step-by-step guide and glossary</p>
    <p>Research compares conditions that may affect an AI Viewer session: reasoning effort, temperature (when supported), model, Profile and its API key, practice effects, sampling configurations, and system-prompt variants. Calibration should be treated separately for every Profile–model pair. For example, you can compare two Profiles using the same model or five models available through one Profile.</p>
    <p>The built-in Viewer system prompt draws on the <em>AI Field Perception Lexicon</em>, which can be read in Settings. System-prompt variants let you test which guidance helps a particular model and which guidance does not improve results.</p>
    <ol><li>Choose a research type.</li><li>Configure the compared conditions, targets, and repetitions.</li><li>Optionally run <strong>Preview / Dry Run</strong> — it makes no model calls and incurs no cost.</li><li>Run the required <strong>Preflight</strong>.</li><li>After Preflight passes, apply the required <strong>Experiment Lock</strong>.</li><li>In the locked project view, select <strong>Start Research</strong>.</li><li>After the sessions, continue to evaluation and results. You may use up to three AI Judges; they score anonymous packets, scores are frozen, and conditions are revealed only afterward.</li></ol>
    <dl><div><dt>Dry Run</dt><dd>A plan preview without model calls or cost.</dd></div><div><dt>Preflight</dt><dd>Checks routes, models, targets, settings, and compatibility before the run.</dd></div><div><dt>Experiment Lock</dt><dd>An immutable record of the experimental plan, conditions, and order.</dd></div><div><dt>Blinding</dt><dd>Hides the condition and performer identity from the Judge.</dd></div><div><dt>AI Judge</dt><dd>A model that scores correspondence between pre-reveal evidence and the true target.</dd></div><div><dt>Scores Frozen</dt><dd>Scores have been stored and can no longer be changed.</dd></div><div><dt>Unblind</dt><dd>Reveals the mapping between anonymous sessions and conditions after scores are frozen.</dd></div></dl>
  </>;
}



export function researchCustomReasoningModeForProfile(profile: Profile | null | undefined, model: ProviderModel | null | undefined, template: ResearchTemplateType) {
  if (!profile || !model || model.provider !== "custom_openai" || template === "reasoning") return undefined;
  return profile.defaultViewerCustomReasoningMode;
}

export function researchTemperatureExperimentSupportsModel(model: ProviderModel | null | undefined): boolean {
  return Boolean(model && (model.capabilities.temperature.supported || model.provider === "custom_openai"));
}

export function researchTemperatureConditionSettings(
  requested: GenerationSettings,
  model: ProviderModel,
  temperature: number,
): GenerationSettings {
  return {
    ...requested,
    temperature,
    ...(model.provider === "custom_openai" ? { customTemperatureMode: "manual" as const } : {}),
  };
}

export function ResearchConfigBuilder({ copy, settings, repository, profiles, workspaces, providers, models, targets, usage, template, onBack, onLocked }: { copy: Copy; settings: AppSettings; repository: AppRepository; profiles: Profile[]; workspaces: Workspace[]; providers: ProviderConfig[]; models: ProviderModel[]; targets: TargetRecord[]; usage: TargetUsageRecord[]; template: ResearchTemplateType; onBack: () => void; onLocked: (project: ResearchProjectRecord) => Promise<void> }) {
  const [name, setName] = useState(`${templateName(copy, template)} · ${new Date().toLocaleDateString()}`);
  const [baseProfileId, setBaseProfileId] = useState(profiles[0]?.id ?? "");
  const [language, setLanguage] = useState<InterfaceLanguage>(resolveSessionLanguage(settings.interfaceLanguage, settings.sessionLanguage));
  const [researchProtocolId, setResearchProtocolId] = useState<ResearchProtocolSelection["id"]>(template === "target_code" ? "rv-lite" : "full-rcp");
  const [baseModelKey, setBaseModelKey] = useState("");
  const [fixedReasoning, setFixedReasoning] = useState<"" | ReasoningEffort>("");
  const [fixedTemperature, setFixedTemperature] = useState("");
  const [researchMaxOutputTokens, setResearchMaxOutputTokens] = useState(String(Math.max(VIEWER_OUTPUT_INITIAL_TOKENS, settings.defaultMaxOutputTokens)));
  const [reasoningLevels, setReasoningLevels] = useState<ReasoningEffort[]>([]);
  const [temperatureValues, setTemperatureValues] = useState("0.7, 1.1, 1.5");
  const [profileIds, setProfileIds] = useState<string[]>([]);
  const [modelKeys, setModelKeys] = useState<string[]>([]);
  const [variants, setVariants] = useState(["", ""]);
  const [contextConditions, setContextConditions] = useState<ResearchContextEditorCondition[]>(() => createDefaultResearchContextConditions(copy));
  const [samplingForm, setSamplingForm] = useState<ResearchSamplingFormState>(() => researchSamplingFormFromRequested({}));
  const [viewerNotesMode, setViewerNotesMode] = useState<"none" | "current">("current");
  const [fieldGuideMode, setFieldGuideMode] = useState<"none" | "current">("current");
  const [promptResearchSource, setPromptResearchSource] = useState<"manual" | "field_guide_history">("manual");
  const [fieldGuideHistory, setFieldGuideHistory] = useState<ResearchFieldGuideSnapshot[]>([]);
  const [selectedFieldGuideVersionIds, setSelectedFieldGuideVersionIds] = useState<string[]>([]);
  const [fieldGuideHistoryError, setFieldGuideHistoryError] = useState<string | null>(null);
  const [targetIds, setTargetIds] = useState<string[]>([]);
  const [targetSource, setTargetSource] = useState<ResearchTargetSource>("training");
  const [targetSelectionMode, setTargetSelectionMode] = useState<ResearchTargetSelectionMode>("random");
  const [targetSearch, setTargetSearch] = useState("");
  const [randomTargetCount, setRandomTargetCount] = useState(6);
  const [repetitions, setRepetitions] = useState(1);
  const [unusedOnly, setUnusedOnly] = useState(true);
  const [evaluationMode, setEvaluationMode] = useState<"save_only" | "ai_judges">("save_only");
  const [judgeCount, setJudgeCount] = useState(1);
  const [judgeKeys, setJudgeKeys] = useState(["", "", ""]);
  const [preflight, setPreflight] = useState<ResearchPreflightResult | null>(null);
  const [preflightConfig, setPreflightConfig] = useState<ResearchConfig | null>(null);
  const [dryRun, setDryRun] = useState<ResearchConfig | null>(null);
  const [reviewStage, setReviewStage] = useState<"configuration" | "preview" | "preflight">("configuration");
  const activeStage = !dryRun ? "configuration" : reviewStage === "preflight" && !preflight ? "preview" : reviewStage;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const baseProfile = profiles.find((profile) => profile.id === baseProfileId) ?? null;
  const workspace = resolveTechnicalWorkspaceForProfile(workspaces, baseProfile?.id);
  const baseProvider = providerConfigsForCredential(baseProfile?.credentialId, providers)[0] ?? null;
  const baseModels = modelsForCredential(baseProfile?.credentialId, providers, models).filter((model) => model.providerConfigId === baseProvider?.id);
  const baseModel = findModelByRouteKey(baseModelKey, baseModels);
  const profileComparisonModels = template === "profile" ? profileIds.flatMap((profileId) => {
    const profile = profiles.find((item) => item.id === profileId);
    const provider = providerConfigsForCredential(profile?.credentialId, providers)[0];
    const matched = models.find((item) => item.providerConfigId === provider?.id && item.modelId === baseModel?.modelId);
    return matched ? [matched] : [];
  }) : [];
  const modelComparisonModels = template === "model" ? modelKeys.flatMap((key) => {
    const selected = findModelByRouteKey(key, baseModels);
    return selected ? [selected] : [];
  }) : [];
  const controlModels = template === "profile" && profileComparisonModels.length
    ? profileComparisonModels
    : template === "model" && modelComparisonModels.length
      ? modelComparisonModels
      : baseModel ? [baseModel] : [];
  const sharedCapabilities = sharedResearchCapabilities(controlModels);
  const participatingProfileIds = new Set(template === "profile" ? profileIds : baseProfile ? [baseProfile.id] : []);
  const usedByParticipants = new Set(usage.filter((item) => !item.profileId || participatingProfileIds.has(item.profileId)).map((item) => item.targetId));
  const eligibleTargets = targets
    .filter(targetHasSupportedReveal)
    .filter((target) => target.collection !== "user" || userTargetKind(target) === "general")
    .filter((target) => targetSource === "all" || target.collection === targetSource)
    .filter((target) => !unusedOnly || !usedByParticipants.has(target.id));
  const targetPoolSignature = eligibleTargets.map((target) => target.id).sort().join("|");
  const normalizedSearch = targetSearch.trim().toLowerCase();
  const visibleManualTargets = normalizedSearch
    ? eligibleTargets.filter((target) => `${localizedTargetTitle(target, settings.interfaceLanguage)} ${target.tags.join(" ")}`.toLowerCase().includes(normalizedSearch))
    : eligibleTargets;
  const baseModelInventorySignature = researchBaseModelInventorySignature(baseModels);

  useEffect(() => {
    const nextBaseModelKey = reconcileResearchBaseModelKey(baseProfile, baseModels, baseModelKey);
    if (nextBaseModelKey !== baseModelKey) setBaseModelKey(nextBaseModelKey);
  }, [baseProfileId, baseProvider?.id, baseProfile?.defaultViewerModelId, baseModelInventorySignature, baseModelKey]);
  useEffect(() => {
    const defaults = profileGenerationDefaults(baseProfile, baseModel);
    setFixedReasoning(defaults.reasoningEffort ?? "");
    setFixedTemperature(defaults.temperature === undefined ? "" : String(defaults.temperature));
    setResearchMaxOutputTokens(String(Math.min(baseModel?.capabilities.maxOutputTokens ?? Math.max(VIEWER_OUTPUT_INITIAL_TOKENS, settings.defaultMaxOutputTokens), Math.max(VIEWER_OUTPUT_INITIAL_TOKENS, settings.defaultMaxOutputTokens))));
    setReasoningLevels([]); setProfileIds(baseProfile ? [baseProfile.id] : []); setModelKeys([]);
    if (template === "sampling") setSamplingForm(researchSamplingFormFromRequested(researchSamplingFromProfile(baseProfile, baseModel?.provider).requested));
    setPreflight(null); setPreflightConfig(null); setDryRun(null);
  }, [template, baseModelKey, baseProfile?.id, baseProfile?.defaultViewerReasoningEffort, baseProfile?.defaultViewerTemperature, baseProfile?.defaultViewerCustomTemperatureMode, settings.defaultMaxOutputTokens]);
  useEffect(() => {
    // A capabilities refresh must never turn a frozen experiment condition
    // into provider-default Auto. Keep the saved choice, even when it is now
    // unsupported; buildConfig validates it before Preview/Preflight/Lock.
    // The operator must explicitly correct a stale choice in the form.
    if (sharedCapabilities.maxOutputTokens) {
      setResearchMaxOutputTokens((current) => String(Math.min(Number(current) || Math.max(VIEWER_OUTPUT_INITIAL_TOKENS, settings.defaultMaxOutputTokens), sharedCapabilities.maxOutputTokens!)));
    }
    setPreflight(null); setPreflightConfig(null); setDryRun(null);
  }, [baseModel?.provider, baseProfile?.defaultViewerCustomTemperatureMode, sharedCapabilities.reasoningEfforts.join("|"), sharedCapabilities.temperatureSupported, sharedCapabilities.temperatureMin, sharedCapabilities.temperatureMax, sharedCapabilities.maxOutputTokens]);
  useEffect(() => {
    setTargetIds([]); setPreflight(null); setPreflightConfig(null); setDryRun(null);
  }, [targetSelectionMode, targetSource, targetPoolSignature, randomTargetCount]);
  useEffect(() => {
    let cancelled = false;
    setFieldGuideHistoryError(null);
    if (template !== "system_prompt" || promptResearchSource !== "field_guide_history" || !baseProfile || !baseProvider || !baseModel) {
      setFieldGuideHistory([]);
      setSelectedFieldGuideVersionIds([]);
      return () => { cancelled = true; };
    }
    void listResearchFieldGuideHistory({ repository, profileId: baseProfile.id, providerConfig: baseProvider, model: baseModel, language })
      .then((versions) => {
        if (cancelled) return;
        setFieldGuideHistory(versions);
        setSelectedFieldGuideVersionIds((current) => current.filter((id) => versions.some((version) => version.versionId === id)));
      })
      .catch((cause) => {
        if (!cancelled) { setFieldGuideHistory([]); setSelectedFieldGuideVersionIds([]); setFieldGuideHistoryError(message(cause)); }
      });
    return () => { cancelled = true; };
  }, [template, promptResearchSource, repository, baseProfile?.id, baseProvider?.id, baseModel?.route, language]);

  const inventory: ResearchPreflightInventory = { profiles, providerConfigs: providers, models, targets, targetUsage: usage };

  const buildConfig = async (): Promise<ResearchConfig> => {
    if (!baseProfile || !baseProvider || !baseModel) throw new Error(copy.configureProviderFirst);
    if (!workspace) throw new Error(copy.researchTechnicalWorkspaceMissing);
    const selectedTargetIds = targetSelectionMode === "random"
      ? targetIds.length === Math.min(randomTargetCount, eligibleTargets.length) && targetIds.every((id) => eligibleTargets.some((target) => target.id === id))
        ? targetIds
        : sampleResearchTargetIds(eligibleTargets, randomTargetCount)
      : targetIds;
    if (!selectedTargetIds.length) throw new Error(copy.researchTargets);
    if (targetSelectionMode === "random" && selectedTargetIds !== targetIds) setTargetIds(selectedTargetIds);
    const judges = evaluationMode === "save_only" ? [] : judgeKeys.slice(0, judgeCount).map((key) => {
      const model = findModelByRouteKey(key, models);
      if (!model || !isRouteAllowedForCredential(key, baseProfile.credentialId, providers, models)) throw new Error(copy.judgeRequiresModels);
      return { providerConfigId: model.providerConfigId, modelId: model.modelId, generationSettings: newRunGenerationSettings(providers.find(item => item.id === model.providerConfigId)!, {}) };
    });
    const configuredOutputTokens = Number(researchMaxOutputTokens);
    if (!Number.isInteger(configuredOutputTokens) || configuredOutputTokens < 1 || (sharedCapabilities.maxOutputTokens !== undefined && configuredOutputTokens > sharedCapabilities.maxOutputTokens)) throw new Error(copy.researchOutputOutOfRange);
    const maxOutputTokens = Math.min(Math.max(VIEWER_OUTPUT_INITIAL_TOKENS, configuredOutputTokens), sharedCapabilities.maxOutputTokens ?? Infinity);
    if (maxOutputTokens !== configuredOutputTokens) setResearchMaxOutputTokens(String(maxOutputTokens));
    if (template !== "reasoning" && fixedReasoning && !sharedCapabilities.reasoningEfforts.includes(fixedReasoning)) throw new Error(copy.researchReasoningUnavailable);
    const fixedTemperatureNumber = fixedTemperature.trim() ? Number(fixedTemperature) : undefined;
    const inheritedCustomTemperatureMode = baseModel.provider === "custom_openai" ? baseProfile.defaultViewerCustomTemperatureMode : undefined;
    const inheritedCustomReasoningMode = researchCustomReasoningModeForProfile(baseProfile, baseModel, template);
    if (template !== "temperature" && fixedTemperatureNumber !== undefined) {
      const customManualTemperature = inheritedCustomTemperatureMode === "manual";
      if ((!sharedCapabilities.temperatureSupported && !customManualTemperature)
        || !Number.isFinite(fixedTemperatureNumber)
        || (!customManualTemperature && sharedCapabilities.temperatureMin !== undefined && fixedTemperatureNumber < sharedCapabilities.temperatureMin)
        || (!customManualTemperature && sharedCapabilities.temperatureMax !== undefined && fixedTemperatureNumber > sharedCapabilities.temperatureMax)) throw new Error(copy.researchTemperatureUnavailable);
    }
    const profileSampling = researchSamplingFromProfile(baseProfile, baseModel.provider);
    const fixedRequestedSettings = {
      ...(template !== "reasoning" && fixedReasoning ? { reasoningEffort: fixedReasoning } : {}),
      ...(template !== "temperature" && fixedTemperatureNumber !== undefined ? { temperature: fixedTemperatureNumber } : {}),
      ...(template !== "temperature" && inheritedCustomTemperatureMode ? { customTemperatureMode: inheritedCustomTemperatureMode } : {}),
      ...(template !== "reasoning" && inheritedCustomReasoningMode ? { customReasoningMode: inheritedCustomReasoningMode } : {}),
      ...(template !== "sampling" ? profileSampling.requested : {}),
      maxOutputTokens,
    };
    const shouldCaptureViewerNotes = template === "viewer_notes" || viewerNotesMode === "current";
    const currentViewerNotes = shouldCaptureViewerNotes && template !== "profile" && template !== "model"
      ? await captureCurrentViewerNotes(repository, baseProfile.id, baseProvider, baseModel, copy.viewerNotesCurrentMissing)
      : undefined;
    const ordinaryFieldGuide = template === "system_prompt" || template === "profile" || template === "model"
      ? undefined
      : fieldGuideMode === "current"
        ? await captureCurrentResearchFieldGuide({ repository, profileId: baseProfile.id, providerConfig: baseProvider, model: baseModel, language })
        : undefined;
    const ordinaryPrompt = template === "system_prompt"
      ? undefined
      : ordinaryFieldGuide
        ? await researchPromptFromFieldGuide(ordinaryFieldGuide, baseProfile.cleanStart)
        : await lockedOnlyResearchPrompt(language, baseProfile.cleanStart);
    const base = (key: string, label: string, overrides: Partial<ResearchConditionDefinition> = {}): ResearchConditionDefinition => ({
      key, label, profileId: baseProfile.id, providerConfigId: baseProvider.id, modelId: baseModel.modelId, requestedSettings: fixedRequestedSettings,
      ...(ordinaryPrompt ? { systemPrompt: structuredClone(ordinaryPrompt) } : {}),
      ...(ordinaryFieldGuide ? { fieldGuide: structuredClone(ordinaryFieldGuide), promptSource: "active_field_guide" as const } : template !== "system_prompt" ? { promptSource: "locked_only" as const } : {}),
      ...(template !== "viewer_notes" && currentViewerNotes ? { viewerNotes: structuredClone(currentViewerNotes) } : {}),
      ...overrides,
    });
    let conditions: ResearchConditionDefinition[] = [];
    let contextPreparation: ResearchConfig["contextPreparation"];
    const samplingDesign = template === "sampling" ? buildResearchSamplingDesignFromForm(samplingForm) : undefined;
    if (template === "reasoning") {
      conditions = reasoningLevels.map((effort) => base(`reasoning_${effort}`, researchReasoningLabel(copy, baseModel, effort), { requestedSettings: { ...fixedRequestedSettings, reasoningEffort: effort } }));
    } else if (template === "temperature") {
      const values = [...new Set(temperatureValues.split(",").map((value) => Number(value.trim())).filter(Number.isFinite))];
      conditions = values.map((temperature) => base(`temperature_${String(temperature).replace(".", "_")}`, `T=${temperature}`, { requestedSettings: researchTemperatureConditionSettings(fixedRequestedSettings, baseModel, temperature) }));
    } else if (template === "profile") {
      conditions = profileIds.flatMap((profileId) => {
        const profile = profiles.find((item) => item.id === profileId);
        const provider = providerConfigsForCredential(profile?.credentialId, providers)[0];
        const matchedModel = models.find((item) => item.providerConfigId === provider?.id && item.modelId === baseModel.modelId);
        if (!profile || !provider || !matchedModel) return [];
        const requestedSettings = { ...fixedRequestedSettings };
        delete requestedSettings.customReasoningMode;
        const profileReasoningMode = researchCustomReasoningModeForProfile(profile, matchedModel, template);
        if (profileReasoningMode) requestedSettings.customReasoningMode = profileReasoningMode;
        return [base(`profile_${profile.id}`, profile.name || copy.unnamedProfile, { profileId: profile.id, providerConfigId: provider.id, modelId: matchedModel.modelId, requestedSettings })];
      });
    } else if (template === "model") {
      conditions = modelKeys.flatMap((key) => {
        const selected = findModelByRouteKey(key, baseModels);
        return selected ? [base(`model_${safeKey(selected.modelId)}`, selected.displayName, { modelId: selected.modelId })] : [];
      });
    } else if (template === "context_instructions") {
      const baseBlocks = {
        system_prompt: { content: ordinaryFieldGuide?.content ?? "", source: ordinaryFieldGuide ? `field_guide:${ordinaryFieldGuide.versionId}` : "field_guide:off", ...(ordinaryFieldGuide ? { version: String(ordinaryFieldGuide.versionNumber) } : {}), availability: ordinaryFieldGuide?.content ? "available" as const : "disabled" as const },
        viewer_notes: { content: currentViewerNotes?.enabled ? currentViewerNotes.content : "", source: currentViewerNotes?.enabled ? `viewer_notes:${currentViewerNotes.versionId ?? "current"}` : "viewer_notes:off", ...(currentViewerNotes?.enabled && currentViewerNotes.versionNumber !== undefined ? { version: String(currentViewerNotes.versionNumber) } : {}), availability: currentViewerNotes?.enabled ? "available" as const : "disabled" as const },
        viewer_identity: { content: lockedViewerIdentity(language), source: "locked_viewer_identity", version: researchLockedViewerVersions().lockedCoreIdentityVersion, availability: "available" as const },
        base_vocabulary: baseProfile.cleanStart
          ? { content: "", source: "profile_clean_start", availability: "disabled" as const }
          : { content: lockedViewerBaseVocabulary(language), source: "locked_base_vocabulary", version: researchLockedViewerVersions().lockedBaseVocabularyVersion, availability: "available" as const },
      };
      contextPreparation = await prepareContextResearchDraft(contextConditions.map(({ id, label, design }) => ({ id, label, design })), baseBlocks);
      conditions = contextPreparation.conditions.map((prepared) => base(prepared.id, prepared.label, {
        contextDesign: structuredClone(prepared.composition.design),
        contextComposition: structuredClone(prepared.composition),
      }));
    } else if (template === "target_code") {
      conditions = (["with_code", "without_code"] as const).map(mode => base(mode, mode === "with_code" ? copy.targetCodeWith : copy.targetCodeWithout, { targetCode: targetCodePolicy(mode) }));
    } else if (template === "practice") {
      conditions = [base("first", "FIRST", { practiceOrder: "FIRST" }), base("second", "SECOND", { practiceOrder: "SECOND" })];
    } else if (template === "system_prompt") {
      if (promptResearchSource === "manual") {
        const values = variants.map((value) => value.trim()).filter(Boolean).slice(0, 4);
        conditions = await Promise.all(values.map(async (content, index) => base(
          `prompt_${index + 1}`,
          `Prompt ${String.fromCharCode(65 + index)}`,
          { systemPrompt: await manualResearchPromptSnapshot(language, content, `research_prompt_${index + 1}`), promptSource: "manual_research_prompt" },
        )));
      } else {
        const expectedIdentityId = fieldGuideHistory[0]?.aiIdentityId ?? "";
        const selected = validateResearchFieldGuideSelection(fieldGuideHistory, selectedFieldGuideVersionIds, expectedIdentityId, language);
        conditions = await Promise.all(selected.map(async (snapshot) => base(
          `field_guide_v${snapshot.versionNumber}`,
          `Field Guide v${snapshot.versionNumber}`,
          { systemPrompt: await researchPromptFromFieldGuide(snapshot, baseProfile.cleanStart), fieldGuide: structuredClone(snapshot), promptSource: "historical_field_guide" },
        )));
      }
    } else if (template === "sampling") {
      conditions = buildResearchSamplingConditions(base("sampling_base", "Sampling"), samplingDesign!);
    } else if (template === "viewer_notes") {
      const frozen = currentViewerNotes!;
      const withoutNotes: ViewerNotesSessionSnapshot = { ...structuredClone(frozen), enabled: false, content: "", contentSha256: await sha256Text(""), estimatedTokens: 0 };
      conditions = [
        base("no_notes", language === "pl" ? "Bez notatek" : "No Notes", { viewerNotes: withoutNotes }),
        base("frozen_notes", language === "pl" ? `Zamrożone notatki v${frozen.versionNumber}` : `Frozen Notes v${frozen.versionNumber}`, { viewerNotes: structuredClone(frozen) }),
      ];
    } else {
      const values = variants.map((value) => value.trim()).filter(Boolean).slice(0, 4);
      conditions = await Promise.all(values.map(async (content, index) => base(`custom_${index + 1}`, `Condition ${index + 1}`, { customValue: content, conditionInstruction: { id: `custom_condition_${index + 1}`, version: "1", content, contentSha256: await sha256Text(content) } })));
    }
    if (viewerNotesMode === "current" && (template === "profile" || template === "model")) {
      conditions = await Promise.all(conditions.map(async (condition) => {
        const conditionProfile = profiles.find((item) => item.id === condition.profileId);
        const conditionProvider = providers.find((item) => item.id === condition.providerConfigId);
        const conditionModel = models.find((item) => item.providerConfigId === condition.providerConfigId && item.modelId === condition.modelId);
        if (!conditionProfile || !conditionProvider || !conditionModel) throw new Error(copy.configureProviderFirst);
        return {
          ...condition,
          viewerNotes: await captureCurrentViewerNotes(repository, conditionProfile.id, conditionProvider, conditionModel, copy.viewerNotesCurrentMissing),
        };
      }));
    }
    if (template !== "system_prompt" && (template === "profile" || template === "model")) {
      conditions = await Promise.all(conditions.map(async (condition) => {
        const conditionProfile = profiles.find((item) => item.id === condition.profileId);
        const conditionProvider = providers.find((item) => item.id === condition.providerConfigId);
        const conditionModel = models.find((item) => item.providerConfigId === condition.providerConfigId && item.modelId === condition.modelId);
        if (!conditionProfile || !conditionProvider || !conditionModel) throw new Error(copy.configureProviderFirst);
        if (fieldGuideMode === "current") {
          const fieldGuide = await captureCurrentResearchFieldGuide({ repository, profileId: conditionProfile.id, providerConfig: conditionProvider, model: conditionModel, language });
          return { ...condition, fieldGuide, systemPrompt: await researchPromptFromFieldGuide(fieldGuide, conditionProfile.cleanStart), promptSource: "active_field_guide" as const };
        }
        return { ...condition, systemPrompt: await lockedOnlyResearchPrompt(language, conditionProfile.cleanStart), promptSource: "locked_only" as const };
      }));
    }
    if (conditions.length < 2) throw new Error(copy.selectAtLeastTwo);
    conditions = conditions.map((condition) => {
      const conditionModel = models.find((item) => item.providerConfigId === condition.providerConfigId && item.modelId === condition.modelId);
      if (!conditionModel) return condition;
      const requestedSettings = conditionModel.provider === "custom_openai"
        ? newRunGenerationSettings(providers.find(item => item.id === condition.providerConfigId)!, condition.requestedSettings)
        : (() => { const next = { ...condition.requestedSettings }; delete next.customTemperatureMode; delete next.customReasoningMode; delete next.customCompatibilityProfile; return next; })();
      // Validate the final per-condition request, including its selected reasoning
      // mode and model route. The inherited profile top_p alone cannot establish
      // DeepSeek compatibility (Pro OFF vs Flash OFF have opposite rules).
      assertResearchSamplingSupported(requestedSettings, [conditionModel]);
      return {
        ...condition,
        requestedSettings,
        effectiveSettings: resolveGenerationSettings(conditionModel.capabilities, requestedSettings, { provider: conditionModel.provider }),
        capabilitySnapshot: structuredClone(conditionModel.capabilities),
      };
    });
    const viewerControl: ResearchViewerControl = {
      model: template === "model" ? { mode: "condition_variable" } : { mode: "fixed", modelId: baseModel.modelId },
      systemPrompt: template === "system_prompt"
        ? { mode: "condition_variable", source: promptResearchSource === "manual" ? "research_manual" : "field_guide_history" }
        : template === "context_instructions"
          ? { mode: "condition_variable", source: fieldGuideMode === "current" ? "field_guide_current" : "locked_only" }
          : { mode: "fixed", source: fieldGuideMode === "current" ? "field_guide_current" : "locked_only", contentSha256: conditions.length === 1 || new Set(conditions.map((condition) => condition.systemPrompt?.contentSha256)).size === 1 ? conditions[0]?.systemPrompt?.contentSha256 : undefined },
      reasoning: template === "reasoning"
        ? { mode: "condition_variable" }
        : fixedReasoning ? { mode: "fixed", value: fixedReasoning } : { mode: "provider_default" },
      temperature: template === "temperature"
        ? { mode: "condition_variable" }
        : fixedTemperatureNumber !== undefined ? { mode: "fixed", value: fixedTemperatureNumber } : { mode: "provider_default" },
      sampling: template === "sampling"
        ? { source: "research", profileId: baseProfile.id, mode: "condition_variable" }
        : profileSampling.snapshot,
      maxOutputTokens,
    };
    return freezeResearchViewerOutputPolicy({
      schemaVersion: 1, name: name.trim(), workspaceId: workspace.id, templateType: template, sessionLanguage: language,
      protocol: createResearchProtocolSelection(template === "target_code" ? "rv-lite" : researchProtocolId, language), targetIds: [...selectedTargetIds], targetSelection: { source: targetSource, mode: targetSelectionMode, ...(targetSelectionMode === "random" ? { requestedCount: randomTargetCount } : {}) }, repetitions, requireUnusedTargets: unusedOnly,
      sessionPolicy: { requestTimeoutMs: settings.requestTimeoutMs, maxRetries: settings.maxRetries, defaultMaxOutputTokens: settings.defaultMaxOutputTokens, sessionCodePrefix: settings.sessionCodePrefix },
      viewerControl,
      fieldGuideControl: {
        mode: template === "system_prompt" ? (promptResearchSource === "field_guide_history" ? "history" : "off") : fieldGuideMode === "current" ? "current" : "off",
        source: template === "system_prompt" ? (promptResearchSource === "field_guide_history" ? "history" : "none") : fieldGuideMode === "current" ? "active" : "none",
        language,
        ...researchLockedViewerVersions(),
        ...(template === "system_prompt" && promptResearchSource === "field_guide_history" && conditions[0]?.fieldGuide ? { identityId: conditions[0].fieldGuide.aiIdentityId, selectedVersionIds: conditions.map((condition) => condition.fieldGuide!.versionId) } : {}),
      },
      viewerNotesControl: { mode: template === "viewer_notes" ? "experiment" : viewerNotesMode === "current" ? "current" : "off" },
      ...(template === "system_prompt" ? { promptResearchSource } : {}),
      ...(samplingDesign ? { samplingDesign } : {}),
      ...(contextPreparation ? { contextPreparation } : {}),
      conditions, evaluationMode, judges, randomization: { matchedTargets: true, randomizedExecution: true, randomizedJudgeOrder: true },
    }, models);
  };

  const editConfiguration = () => {
    if (busy) return;
    setReviewStage("configuration");
    setDryRun(null); setPreflight(null); setPreflightConfig(null); setError(null);
  };
  const preview = async () => {
    if (busy) return;
    setBusy(true); setError(null); setPreflight(null); setPreflightConfig(null); setDryRun(null);
    try {
      setDryRun(await buildConfig());
      setReviewStage("preview");
    } catch (cause) { setError(message(cause)); } finally { setBusy(false); }
  };
  const check = async () => {
    if (busy || !dryRun) return;
    setBusy(true); setError(null); setPreflight(null); setPreflightConfig(null);
    try {
      const config = await buildConfig();
      setDryRun(config);
      if (researchPreflightSignature(config) !== researchPreflightSignature(dryRun)) {
        setReviewStage("preview"); setError(copy.researchReviewChanged); return;
      }
      setPreflightConfig(config); setPreflight(runResearchPreflight(config, inventory));
      setReviewStage("preflight");
    } catch (cause) { setError(message(cause)); } finally { setBusy(false); }
  };
  const lock = async () => {
    if (activeStage !== "preflight" || !preflight?.ok || !preflightConfig || busy) return;
    setBusy(true); setError(null);
    try {
      const current = await buildConfig();
      if (researchPreflightSignature(current) !== researchPreflightSignature(preflightConfig)) {
        setDryRun(current); setPreflightConfig(null); setPreflight(null);
        setReviewStage("preview"); setError(copy.researchReviewChanged); return;
      }
      const currentPreflight = runResearchPreflight(current, inventory);
      if (!currentPreflight.ok) { setPreflight(currentPreflight); return; }
      const { project } = await createAndLockResearch(repository, current, inventory);
      await onLocked(project);
    } catch (cause) { setError(message(cause)); } finally { setBusy(false); }
  };
  const updateSelectedTargets = (next: string[]) => {
    setTargetIds(next); setPreflight(null); setPreflightConfig(null); setDryRun(null); setError(null);
  };
  const samplingPreviewTargetCount = targetSelectionMode === "random" ? Math.min(randomTargetCount, eligibleTargets.length) : targetIds.length;

  return <div className="research-config-builder">
    <div className="research-builder-toolbar"><button className="secondary-button" disabled={busy} onClick={onBack}>← {copy.research}</button><div><strong>{templateName(copy, template)}</strong><small>{copy.lockWarning}</small></div></div>
    <nav className="research-builder-steps" aria-label={copy.researchPreparationSteps}>
      <button type="button" className="secondary-button" aria-current={activeStage === "configuration" ? "step" : undefined} disabled={busy} onClick={editConfiguration}>1. {copy.researchStageConfiguration}</button>
      <button type="button" className="secondary-button" aria-current={activeStage === "preview" ? "step" : undefined} disabled={busy || !dryRun} onClick={() => { setReviewStage("preview"); setPreflight(null); setPreflightConfig(null); setError(null); }}>2. {copy.researchStagePreview}</button>
      <button type="button" className="secondary-button" aria-current={activeStage === "preflight" ? "step" : undefined} disabled={busy || !preflight} onClick={() => setReviewStage("preflight")}>3. {copy.researchStagePreflight}</button>
    </nav>
    {error && <div className="provider-error" role="alert">{error}</div>}
    <div className="research-builder-grid" aria-busy={busy}><section className="panel research-form-panel" hidden={activeStage !== "configuration"} inert={busy || activeStage !== "configuration"}><FormRow label={copy.researchName}><input value={name} onChange={(event) => setName(event.target.value)} /></FormRow><FormRow label={copy.researchBaseProfile}><select value={baseProfileId} onChange={(event) => { setBaseProfileId(event.target.value); setBaseModelKey(""); setPreflight(null); setPreflightConfig(null); setDryRun(null); setError(null); }}><option value="">—</option>{profiles.map((item) => <option value={item.id} key={item.id}>{aiIsBeDisplayName(item)}</option>)}</select></FormRow>{!workspace && baseProfile && <div className="provider-error">{copy.researchTechnicalWorkspaceMissing}</div>}{template !== "viewer_notes" && <div className="research-form-section research-viewer-notes-setting"><strong>{copy.viewerNotesSetting}</strong><div className="research-check-grid"><label><input type="radio" name="research-viewer-notes" checked={viewerNotesMode === "none"} onChange={() => { setViewerNotesMode("none"); setPreflight(null); setPreflightConfig(null); setDryRun(null); }} /><span>{copy.viewerNotesDoNotUse}</span></label><label><input type="radio" name="research-viewer-notes" checked={viewerNotesMode === "current"} onChange={() => { setViewerNotesMode("current"); setPreflight(null); setPreflightConfig(null); setDryRun(null); }} /><span>{copy.viewerNotesUseCurrent}</span></label></div><small>{copy.viewerNotesCurrentLead}</small></div>}<FormRow label={copy.sessionLanguage}><select value={language} onChange={(event) => { setLanguage(event.target.value as InterfaceLanguage); setPreflight(null); setPreflightConfig(null); setDryRun(null); }}><option value="pl">Polski</option><option value="en">English</option></select></FormRow><FormRow label={copy.protocol}><select disabled={template === "target_code"} value={researchProtocolId} onChange={(event) => { setResearchProtocolId(event.target.value as ResearchProtocolSelection["id"]); setPreflight(null); setPreflightConfig(null); setDryRun(null); }}><option value="full-rcp">{copy.fullRcp} · 1.5a</option><option value="rv-lite">{copy.rvLite} · 1.1.0</option></select></FormRow>
      <ResearchViewerSettings
        copy={copy}
        template={template}
        baseProfile={baseProfile}
        baseProvider={baseProvider}
        baseModels={baseModels}
        providers={providers}
        models={models}
        baseModelKey={baseModelKey}
        onBaseModelKey={(value) => { setBaseModelKey(value); setPreflight(null); setPreflightConfig(null); setDryRun(null); }}
        sharedCapabilities={sharedCapabilities}
        fixedReasoning={fixedReasoning}
        onFixedReasoning={(value) => { setFixedReasoning(value); setPreflight(null); setPreflightConfig(null); setDryRun(null); }}
        fixedTemperature={fixedTemperature}
        onFixedTemperature={(value) => { setFixedTemperature(value); setPreflight(null); setPreflightConfig(null); setDryRun(null); }}
        maxOutputTokens={researchMaxOutputTokens}
        onMaxOutputTokens={(value) => { setResearchMaxOutputTokens(value); setPreflight(null); setPreflightConfig(null); setDryRun(null); }}
      />
      {template !== "system_prompt" ? <ResearchFieldGuideControlPanel copy={copy} contextExperiment={template === "context_instructions"} mode={fieldGuideMode} onMode={(mode) => { setFieldGuideMode(mode); setPreflight(null); setPreflightConfig(null); setDryRun(null); }} /> : <PromptResearchSourcePanel copy={copy} source={promptResearchSource} onSource={(source) => { setPromptResearchSource(source); setSelectedFieldGuideVersionIds([]); setPreflight(null); setPreflightConfig(null); setDryRun(null); }} />}
      <TemplateConditions profileName={baseProfile ? aiIsBeDisplayName(baseProfile) : "AI IS-BE"} copy={copy} template={template} baseModel={baseModel} baseProvider={baseProvider} models={models} providers={providers} profiles={profiles} reasoningLevels={reasoningLevels} setReasoningLevels={setReasoningLevels} temperatureValues={temperatureValues} setTemperatureValues={setTemperatureValues} profileIds={profileIds} setProfileIds={setProfileIds} modelKeys={modelKeys} setModelKeys={setModelKeys} variants={variants} setVariants={setVariants} language={language} promptResearchSource={promptResearchSource} fieldGuideHistory={fieldGuideHistory} selectedFieldGuideVersionIds={selectedFieldGuideVersionIds} setSelectedFieldGuideVersionIds={(ids) => { setSelectedFieldGuideVersionIds(ids); setPreflight(null); setPreflightConfig(null); setDryRun(null); }} fieldGuideHistoryError={fieldGuideHistoryError} contextConditions={contextConditions} setContextConditions={(next) => { setContextConditions(next); setPreflight(null); setPreflightConfig(null); setDryRun(null); setError(null); }} samplingForm={samplingForm} setSamplingForm={(next) => { setSamplingForm(next); setPreflight(null); setPreflightConfig(null); setDryRun(null); setError(null); }} samplingTargetCount={samplingPreviewTargetCount} repetitions={repetitions} viewerCallsPerSession={researchProtocolViewerCalls(createResearchProtocolSelection(researchProtocolId, language))} judgeCount={evaluationMode === "save_only" ? 0 : judgeCount} />
      <div className="research-form-section research-target-selector"><div className="research-section-head"><div><strong>{copy.researchTargets}</strong><small>{targetSelectionMode === "random" ? `${randomTargetCount} · ${copy.randomSelection}` : `${targetIds.length} ${copy.selectedOf} ${eligibleTargets.length}`}</small></div></div><div className="research-target-controls"><label><span>{copy.researchTargetSource}</span><select value={targetSource} onChange={(event) => setTargetSource(event.target.value as ResearchTargetSource)}><option value="training">{copy.trainingTargets}</option><option value="user">{copy.myTargets}</option><option value="all">{copy.bothTargetPools}</option></select></label><label><span>{copy.targetSelectionMethod}</span><select value={targetSelectionMode} onChange={(event) => setTargetSelectionMode(event.target.value as ResearchTargetSelectionMode)}><option value="random">{copy.randomSelection}</option><option value="manual">{copy.manualSelection}</option></select></label></div>{targetSelectionMode === "random" ? <div className="research-random-targets"><label><span>{copy.numberOfTargets}</span><input type="number" min={1} max={Math.max(1, eligibleTargets.length)} value={randomTargetCount} onChange={(event) => setRandomTargetCount(Math.max(1, Math.min(eligibleTargets.length || 1, Number(event.target.value) || 1)))} /></label><small>{copy.randomTargetsAtPreflight}</small></div> : <><div className="research-target-search"><Search size={14} /><input value={targetSearch} onChange={(event) => setTargetSearch(event.target.value)} placeholder={copy.searchTargets} /><button className="secondary-button" type="button" disabled={!visibleManualTargets.length} onClick={() => updateSelectedTargets([...new Set([...targetIds, ...visibleManualTargets.map((target) => target.id)])])}>{copy.selectVisible}</button><button className="secondary-button" type="button" disabled={!targetIds.length} onClick={() => updateSelectedTargets([])}>{copy.clearSelection}</button></div><div className="research-check-grid target-manual-grid">{visibleManualTargets.map((target) => <label key={target.id}><input type="checkbox" checked={targetIds.includes(target.id)} onChange={() => updateSelectedTargets(toggle(targetIds, target.id))} /><span>{target.collection === "training" ? copy.trainingTargets : copy.myTargets} · {localizedTargetTitle(target, settings.interfaceLanguage)}</span></label>)}</div></>}{!eligibleTargets.length && <small>{copy.noEligibleTargets}</small>}</div>
      <FormRow label={copy.repetitions}><input type="number" min={1} max={100} value={repetitions} onChange={(event) => setRepetitions(Math.max(1, Math.min(100, Number(event.target.value) || 1)))} /></FormRow><div className="research-inline-check"><label><input type="checkbox" checked={unusedOnly} onChange={(event) => setUnusedOnly(event.target.checked)} />{copy.unusedOnly}</label></div>
      <div className="research-form-section research-evaluation-section"><div className="research-section-head"><div><strong>{copy.researchEvaluation}</strong><small>{copy.researchEvaluationLead}</small></div><select value={evaluationMode} onChange={(event) => setEvaluationMode(event.target.value as "save_only" | "ai_judges")}><option value="save_only">{copy.saveOnlyExternal}</option><option value="ai_judges">{copy.useAiJudges}</option></select></div>{evaluationMode === "save_only" ? <p className="research-evaluation-note">{copy.saveOnlyResearchLead}</p> : <><div className="research-section-head judge-count-row"><strong>{copy.judgeModels}</strong><select value={judgeCount} onChange={(event) => setJudgeCount(Number(event.target.value))}><option value={1}>1</option><option value={2}>2</option><option value={3}>3</option></select></div>{Array.from({ length: judgeCount }, (_, index) => <ModelRouteSelect className="research-judge-select" key={index} role="judge" profile={baseProfile} providers={providers} models={models} value={judgeKeys[index]} onChange={(next) => setJudgeKeys((current) => current.map((value, itemIndex) => itemIndex === index ? next : value))} emptyLabel={`${copy.judgeModel} ${index + 1}`} />)}</>}</div>
      <div className="research-builder-actions"><button type="button" className="primary-button" disabled={busy} onClick={() => void preview()}>{copy.researchStagePreview} <ChevronRight size={15} /></button></div></section>
      {activeStage === "preview" && dryRun && <div className="research-review-column"><DryRunPanel copy={copy} config={dryRun} /><div className="research-builder-actions"><button type="button" className="secondary-button" disabled={busy} onClick={editConfiguration}>{copy.researchEditConfiguration}</button><button type="button" className="primary-button" disabled={busy} onClick={() => void check()}>{copy.runPreflight} <ChevronRight size={15} /></button></div></div>}
      {activeStage === "preflight" && preflight && <div className="research-review-column"><PreflightPanel copy={copy} preflight={preflight} /><div className="research-builder-actions"><button type="button" className="secondary-button" disabled={busy} onClick={editConfiguration}>{copy.researchEditConfiguration}</button><button type="button" className="secondary-button" disabled={busy} onClick={() => { setReviewStage("preview"); setPreflight(null); setPreflightConfig(null); setError(null); }}>{copy.researchStagePreview}</button><button type="button" className="primary-button" disabled={!preflight.ok || busy} onClick={() => void lock()}><LockKeyhole size={15} />{copy.experimentLock}</button></div></div>}
    </div>
  </div>;
}

function ResearchViewerSettings(props: {
  copy: Copy;
  template: ResearchTemplateType;
  baseProfile: Profile | null;
  baseProvider: ProviderConfig | null;
  baseModels: ProviderModel[];
  providers: ProviderConfig[];
  models: ProviderModel[];
  baseModelKey: string;
  onBaseModelKey: (value: string) => void;
  sharedCapabilities: SharedResearchCapabilities;
  fixedReasoning: "" | ReasoningEffort;
  onFixedReasoning: (value: "" | ReasoningEffort) => void;
  fixedTemperature: string;
  onFixedTemperature: (value: string) => void;
  maxOutputTokens: string;
  onMaxOutputTokens: (value: string) => void;
}) {
  const { copy, template, baseProvider, sharedCapabilities } = props;
  const reasoningIsVariable = template === "reasoning";
  const temperatureIsVariable = template === "temperature";
  const modelIsVariable = template === "model";
  const promptIsVariable = template === "system_prompt" || template === "context_instructions";
  const selectedBaseModel = findModelByRouteKey(props.baseModelKey, props.baseModels);
  const invalidReasoning = !reasoningIsVariable && !!props.fixedReasoning && !sharedCapabilities.reasoningEfforts.includes(props.fixedReasoning);
  const customManualTemperature = selectedBaseModel?.provider === "custom_openai" && props.baseProfile?.defaultViewerCustomTemperatureMode === "manual";
  const numericTemperature = Number(props.fixedTemperature);
  const invalidTemperature = !temperatureIsVariable && !!props.fixedTemperature && (
    !Number.isFinite(numericTemperature)
    || (!sharedCapabilities.temperatureSupported && !customManualTemperature)
    || (!customManualTemperature && sharedCapabilities.temperatureMin !== undefined && numericTemperature < sharedCapabilities.temperatureMin)
    || (!customManualTemperature && sharedCapabilities.temperatureMax !== undefined && numericTemperature > sharedCapabilities.temperatureMax)
  );
  return <div className="research-form-section research-viewer-control">
    <div className="research-section-head"><div><strong>{copy.researchViewerSettings}</strong><small>{copy.researchViewerSettingsLead}</small></div><span className="status-chip ready"><LockKeyhole size={12} />{copy.fixedForResearch}</span></div>
    <div className="research-control-grid">
      <label><span>{copy.baseViewerModel}</span>{modelIsVariable
        ? <input value={copy.testedVariableBelow} disabled readOnly />
        : <ModelRouteSelect role="viewer" profile={props.baseProfile} providerConfigId={baseProvider?.id} providers={props.providers} models={props.models} value={props.baseModelKey} onChange={props.onBaseModelKey} disabled={!baseProvider} emptyLabel={copy.selectModel} />}<small>{modelIsVariable ? copy.modelsToCompare : `${baseProvider?.label ?? copy.credentialPending} · ${copy.researchControlConstant}`}</small></label>
      <label><span>{copy.researchReasoning}</span>{reasoningIsVariable
        ? <input value={copy.testedVariableBelow} disabled readOnly />
        : <select value={props.fixedReasoning} onChange={(event) => props.onFixedReasoning(event.target.value as "" | ReasoningEffort)} disabled={!sharedCapabilities.reasoningEfforts.length && !invalidReasoning}><option value="">{copy.autoProviderDefault}</option>{invalidReasoning && <option value={props.fixedReasoning}>{props.fixedReasoning} · {copy.researchReasoningUnavailable}</option>}{sharedCapabilities.reasoningEfforts.map((effort) => <option key={effort} value={effort}>{researchReasoningLabel(copy, selectedBaseModel, effort)}</option>)}</select>}{invalidReasoning && <small role="alert">{copy.researchReasoningUnavailable}</small>}<small>{reasoningIsVariable ? copy.reasoningLevels : selectedBaseModel?.capabilities.reasoning.mandatory ? copy.reasoningMandatory : sharedCapabilities.reasoningEfforts.length ? copy.researchControlConstant : selectedBaseModel?.capabilities.reasoning.registryStatus === "known" ? copy.reasoningAutoOnly : copy.researchReasoningUnavailable}</small></label>
      <label><span>{copy.researchTemperature}</span>{temperatureIsVariable
        ? <input value={copy.testedVariableBelow} disabled readOnly />
        : <input type="number" step="0.1" value={props.fixedTemperature} onChange={(event) => props.onFixedTemperature(event.target.value)} placeholder={copy.autoProviderDefault} disabled={!sharedCapabilities.temperatureSupported && !customManualTemperature && !props.fixedTemperature} min={sharedCapabilities.temperatureMin} max={sharedCapabilities.temperatureMax} />}{invalidTemperature && <small role="alert">{copy.researchTemperatureUnavailable}</small>}<small>{temperatureIsVariable ? copy.temperatureValues : sharedCapabilities.temperatureSupported ? copy.researchControlConstant : copy.researchTemperatureUnavailable}</small></label>
      <label><span>{copy.researchMaxOutputTokens}</span><input type="number" min={1} max={sharedCapabilities.maxOutputTokens} value={props.maxOutputTokens} onChange={(event) => props.onMaxOutputTokens(event.target.value)} /><small>{copy.researchControlConstant}</small></label>
    </div>
    {promptIsVariable
      ? <div className="research-tested-variable"><strong>{copy.viewerSystemPrompt}</strong><span>{copy.testedVariableBelow}</span><small>{template === "context_instructions" ? copy.contextBaselineLead : copy.promptResearchSourceLead}</small></div>
      : <div className="research-tested-variable"><strong>{copy.viewerPromptComposition}</strong><span>{copy.lockedViewerBlocks}</span><small>{copy.fieldGuideControlLead}</small></div>}
  </div>;
}

function ResearchFieldGuideControlPanel({ copy, contextExperiment = false, mode, onMode }: { copy: Copy; contextExperiment?: boolean; mode: "none" | "current"; onMode: (value: "none" | "current") => void }) {
  return <div className="research-form-section research-field-guide-setting"><div className="research-section-head"><div><strong>{copy.fieldGuideSetting}</strong><small>{contextExperiment ? copy.contextBaselineLead : copy.fieldGuideControlLead}</small></div><span className="status-chip ready">{mode === "current" ? copy.fieldGuideCurrentBadge : copy.fieldGuideOffBadge}</span></div><div className="research-check-grid"><label><input type="radio" name="research-field-guide" checked={mode === "none"} onChange={() => onMode("none")} /><span>{copy.fieldGuideDoNotUse}</span></label><label><input type="radio" name="research-field-guide" checked={mode === "current"} onChange={() => onMode("current")} /><span>{copy.fieldGuideUseCurrent}</span></label></div><small>{contextExperiment ? copy.contextTabulaLead : copy.lockedBlocksAlwaysOn}</small></div>;
}

function PromptResearchSourcePanel({ copy, source, onSource }: { copy: Copy; source: "manual" | "field_guide_history"; onSource: (value: "manual" | "field_guide_history") => void }) {
  return <div className="research-form-section research-field-guide-setting"><div className="research-section-head"><div><strong>{copy.promptResearchSource}</strong><small>{copy.promptResearchSourceLead}</small></div><span className="status-chip ready">{source === "manual" ? copy.promptSourceManualBadge : copy.promptSourceHistoryBadge}</span></div><div className="research-check-grid"><label><input type="radio" name="research-prompt-source" checked={source === "manual"} onChange={() => onSource("manual")} /><span>{copy.manualPromptVariants}</span></label><label><input type="radio" name="research-prompt-source" checked={source === "field_guide_history"} onChange={() => onSource("field_guide_history")} /><span>{copy.trainedFieldGuideHistory}</span></label></div><small>{source === "manual" ? copy.manualPromptStandaloneLead : copy.lockedBlocksAlwaysOn}</small></div>;
}

function TemplateConditions(props: { profileName: string; copy: Copy; template: ResearchTemplateType; baseModel: ProviderModel | null; baseProvider: ProviderConfig | null; models: ProviderModel[]; providers: ProviderConfig[]; profiles: Profile[]; reasoningLevels: ReasoningEffort[]; setReasoningLevels: (value: ReasoningEffort[]) => void; temperatureValues: string; setTemperatureValues: (value: string) => void; profileIds: string[]; setProfileIds: (value: string[]) => void; modelKeys: string[]; setModelKeys: (value: string[]) => void; variants: string[]; setVariants: (value: string[]) => void; contextConditions: ResearchContextEditorCondition[]; setContextConditions: (value: ResearchContextEditorCondition[]) => void; language: InterfaceLanguage; promptResearchSource: "manual" | "field_guide_history"; fieldGuideHistory: ResearchFieldGuideSnapshot[]; selectedFieldGuideVersionIds: string[]; setSelectedFieldGuideVersionIds: (value: string[]) => void; fieldGuideHistoryError: string | null; samplingForm: ResearchSamplingFormState; setSamplingForm: (value: ResearchSamplingFormState) => void; samplingTargetCount: number; repetitions: number; viewerCallsPerSession: number; judgeCount: number }) {
  const { copy, template, baseModel, baseProvider } = props;
  if (template === "target_code") return <TargetCodePreview language={props.language} interfaceLanguage={copy.home === "Home" ? "en" : "pl"} name={props.profileName} />;
  if (template === "practice") return <div className="research-form-section"><strong>{copy.researchConditions}</strong><div className="condition-pills"><span>{copy.home === "Home" ? "FIRST" : "PIERWSZA"}</span><span>{copy.home === "Home" ? "SECOND" : "DRUGA"}</span></div></div>;
  if (template === "reasoning") return <div className="research-form-section"><strong>{copy.reasoningLevels}</strong><div className="research-check-grid">{baseModel?.capabilities.reasoning.efforts.map((effort) => <label key={effort}><input type="checkbox" checked={props.reasoningLevels.includes(effort)} onChange={() => props.setReasoningLevels(toggle(props.reasoningLevels, effort))} /><span>{researchReasoningLabel(copy, baseModel, effort)}</span></label>)}</div>{baseModel?.capabilities.reasoning.mandatory && <small>{copy.reasoningMandatory}</small>}{!baseModel?.capabilities.reasoning.efforts.length && <small>{baseModel?.capabilities.reasoning.registryStatus === "known" ? copy.reasoningAutoOnly : copy.unknown}</small>}</div>;
  if (template === "temperature") return <FormRow label={copy.temperatureValues}><input value={props.temperatureValues} onChange={(event) => props.setTemperatureValues(event.target.value)} disabled={!researchTemperatureExperimentSupportsModel(baseModel)} /></FormRow>;
  if (template === "profile") return <div className="research-form-section"><strong>{copy.profilesToCompare}</strong><div className="research-check-grid">{props.profiles.map((profile) => { const provider = props.providers.find((item) => item.credentialId === profile.credentialId); const matched = props.models.some((model) => model.providerConfigId === provider?.id && model.modelId === baseModel?.modelId); return <label key={profile.id} className={!matched ? "disabled" : ""}><input type="checkbox" disabled={!matched} checked={props.profileIds.includes(profile.id)} onChange={() => props.setProfileIds(toggle(props.profileIds, profile.id))} /><span>{profile.name || copy.unnamedProfile}</span></label>; })}</div></div>;
  if (template === "model") return <div className="research-form-section"><strong>{copy.modelsToCompare}</strong><div className="research-check-grid models">{props.models.filter((model) => model.providerConfigId === baseProvider?.id).map((model) => <label key={modelRouteKeyFor(model)}><input type="checkbox" checked={props.modelKeys.includes(modelRouteKeyFor(model))} onChange={() => props.setModelKeys(toggle(props.modelKeys, modelRouteKeyFor(model)))} /><span>{model.displayName}</span></label>)}</div></div>;
  if (template === "context_instructions") return <ResearchContextConditionsEditor copy={copy} conditions={props.contextConditions} onChange={props.setContextConditions} />;
  if (template === "sampling") return <ResearchSamplingDesignControls copy={props.copy} form={props.samplingForm} onChange={props.setSamplingForm} targetCount={props.samplingTargetCount} repetitions={props.repetitions} viewerCallsPerSession={props.viewerCallsPerSession} judgeCount={props.judgeCount} />;
  if (template === "viewer_notes") return <div className="research-form-section"><div className="research-section-head"><div><strong>{copy.home !== "Home" ? "Aktualne notatki Viewera przy blokowaniu eksperymentu" : "Current Viewer Notes at Experiment Lock"}</strong><small>{copy.viewerNotesImpactCurrentLead}</small></div></div><div className="condition-pills"><span>{copy.home !== "Home" ? "BEZ NOTATEK" : "NO NOTES"}</span><span>{copy.home !== "Home" ? "ZAMROŻONE AKTUALNE NOTATKI" : "FROZEN CURRENT NOTES"}</span></div></div>;
  if (template === "system_prompt" && props.promptResearchSource === "field_guide_history") {
    return <div className="research-form-section"><div className="research-section-head"><div><strong>{copy.fieldGuideHistoryVersions}</strong><small>{copy.fieldGuideHistorySelectionLead}</small></div><span className="status-chip ready">{props.selectedFieldGuideVersionIds.length}/4</span></div>{props.fieldGuideHistoryError && <div className="provider-error">{props.fieldGuideHistoryError}</div>}<div className="research-check-grid">{props.fieldGuideHistory.map((version) => <label key={version.versionId}><input type="checkbox" checked={props.selectedFieldGuideVersionIds.includes(version.versionId)} disabled={!props.selectedFieldGuideVersionIds.includes(version.versionId) && props.selectedFieldGuideVersionIds.length >= 4} onChange={() => props.setSelectedFieldGuideVersionIds(toggle(props.selectedFieldGuideVersionIds, version.versionId))} /><span>v{version.versionNumber} · {new Date(version.versionCreatedAt).toLocaleDateString()} · {version.sourceTrainingRunId ? `${copy.training} ${version.sourceTrainingRunId}` : version.sourceKind} · {version.contentSha256.slice(0, 10)}…</span></label>)}</div>{!props.fieldGuideHistory.length && !props.fieldGuideHistoryError && <small>{copy.fieldGuideHistoryEmpty}</small>}</div>;
  }
  const label = template === "system_prompt" ? copy.manualPromptVariants : copy.customConditionInstructions;
  return <div className="research-form-section"><div className="research-section-head"><strong>{label}</strong><button className="secondary-button" disabled={props.variants.length >= 4} onClick={() => props.setVariants([...props.variants, ""])}>{copy.addVariant}</button></div><div className="research-variants">{props.variants.map((variant, index) => <div key={index}><textarea className={template === "system_prompt" ? "system-prompt-variant-editor" : undefined} rows={template === "system_prompt" ? 8 : 3} maxLength={100000} value={variant} onChange={(event) => props.setVariants(props.variants.map((value, itemIndex) => itemIndex === index ? event.target.value : value))} placeholder={`${copy.condition} ${index + 1}`} /><button className="icon-button danger" disabled={props.variants.length <= 2} onClick={() => props.setVariants(props.variants.filter((_, itemIndex) => itemIndex !== index))}><X size={14} /></button></div>)}</div></div>;
}

export function DryRunPanel({ copy, config }: { copy: Copy; config: ResearchConfig }) {
  const sessions = config.targetIds.length * config.repetitions * config.conditions.length;
  const viewerCallsPerSession = researchProtocolViewerCalls(config.protocol);
  const saveOnly = config.judges.length === 0;
  const control = config.viewerControl;
  return <section className="panel research-review-panel"><div className="research-review-head"><ShieldCheck size={18} /><div><strong>{copy.home !== "Home" ? "Podgląd planu" : copy.dryRun}</strong><small>{copy.dryRunLead}</small></div></div><dl>{config.samplingDesign && <div><dt>{copy.samplingConfigurations}</dt><dd>{researchSamplingConfigurationCount(config.samplingDesign)}</dd></div>}<div><dt>{copy.plannedSessions}</dt><dd>{sessions}</dd></div><div><dt>{copy.viewerCalls}</dt><dd>{sessions * viewerCallsPerSession}</dd></div><div><dt>{copy.judgeCalls}</dt><dd>{sessions * config.judges.length}</dd></div><div><dt>{copy.sessionLanguage}</dt><dd>{config.sessionLanguage.toUpperCase()}</dd></div><div><dt>{copy.viewerNotesSetting}</dt><dd>{config.viewerNotesControl?.mode === "current" ? copy.contextCurrent : config.viewerNotesControl?.mode === "experiment" ? copy.testedVariableBelow : copy.contextOff}</dd></div><div><dt>{copy.fieldGuideSetting}</dt><dd>{config.fieldGuideControl?.mode === "history" ? copy.contextHistory : config.fieldGuideControl?.mode === "current" ? copy.contextCurrent : copy.contextOff}</dd></div>{config.promptResearchSource && <div><dt>{copy.promptResearchSource}</dt><dd>{config.promptResearchSource === "manual" ? copy.contextManual : copy.contextHistory}</dd></div>}{control && <><div><dt>{copy.baseViewerModel}</dt><dd>{control.model.mode === "fixed" ? control.model.modelId : copy.testedVariableBelow}</dd></div><div><dt>{copy.researchReasoning}</dt><dd>{control.reasoning.mode === "fixed" ? control.reasoning.value?.toUpperCase() : control.reasoning.mode === "provider_default" ? copy.autoProviderDefault : copy.testedVariableBelow}</dd></div><div><dt>{copy.researchTemperature}</dt><dd>{control.temperature.mode === "fixed" ? control.temperature.value : control.temperature.mode === "provider_default" ? copy.autoProviderDefault : copy.testedVariableBelow}</dd></div>{control.sampling && <><div><dt>top_p</dt><dd>{samplingControlDisplay(copy, config, "topP")}</dd></div><div><dt>top_k</dt><dd>{samplingControlDisplay(copy, config, "topK")}</dd></div><div><dt>seed</dt><dd>{samplingControlDisplay(copy, config, "seed")}</dd></div></>}<div><dt>{copy.researchMaxOutputTokens}</dt><dd>{control.maxOutputTokens}</dd></div><div><dt>{copy.viewerSystemPrompt}</dt><dd>{control.systemPrompt.mode === "fixed" ? `${control.systemPrompt.contentSha256?.slice(0, 12)}…` : copy.testedVariableBelow}</dd></div></>}</dl>{config.templateType === "context_instructions" && config.contextPreparation && <div className="research-form-section"><strong>{copy.contextPreview}</strong><small>{copy.contextPreviewLead}</small>{config.conditions.map((condition) => <div key={condition.key} className="research-form-section"><small>{condition.label} · {condition.contextComposition ? contextModeLabel(copy, condition.contextComposition.design.mode) : "—"} · {condition.contextComposition?.compositionSha256.slice(0, 12)}…</small>{condition.contextComposition && RESEARCH_CONTEXT_BLOCK_KEYS.map((key) => { const base = condition.contextComposition!.baseBlocks[key]; const effective = condition.contextComposition!.effectiveBlocks[key]; return <div key={`${condition.key}-${key}`}><strong>{contextBlockLabel(copy, key)}</strong><small>{copy.contextBase} · {base.enabled ? copy.contextEnabled : copy.contextDisabled} · {base.sha256.slice(0, 8)}…</small><pre>{base.content || copy.contextEmptyText}</pre><small>{copy.contextEffective} · {effective.enabled ? copy.contextEnabled : copy.contextDisabled} · {effective.sha256.slice(0, 8)}…</small><pre>{effective.content || copy.contextEmptyText}</pre></div>; })}<div className="condition-pills">{condition.contextComposition?.applicationMessages.length ? condition.contextComposition.applicationMessages.map((message, index) => <div key={`${condition.key}-${index}`}><span>{index + 1}. {copy.contextLogicalBlock} · {contextBlockLabel(copy, message.origin)} · {message.sha256.slice(0, 8)}…</span><pre>{message.content}</pre></div>) : <span>{copy.contextNoExtra}</span>}</div></div>)}</div>}<div className="dry-run-roles"><span>🔒 Viewer → {researchProtocolLabel(config.protocol)} × {viewerCallsPerSession}</span>{saveOnly ? <><span>💾 {copy.saveOnlyExternal}</span><span>📁 {copy.externalEvaluationFolder}</span></> : <><span>🔒 {copy.home !== "Home" ? "Sędzia → anonimowy pakiet" : "Judge → anonymous allowlist packet"}</span><span>🧊 {copy.home !== "Home" ? "Oceny → zamrożenie" : "Scores → freeze"}</span><span>🔓 {copy.home !== "Home" ? "Klucz mapowania → wyniki po zamrożeniu ocen" : "Blinding Key → results only after freeze"}</span></>}</div></section>;
}

function PreflightPanel({ copy, preflight }: { copy: Copy; preflight: ResearchPreflightResult }) {
  return <section className="panel research-review-panel"><div className="research-review-head"><span className={preflight.ok ? "preflight-ok" : "preflight-fail"}>{preflight.ok ? <Check size={18} /> : <X size={18} />}</span><div><strong>{preflight.ok ? copy.preflightPassed : copy.preflightFailed}</strong><small>{copy.viewerCalls}: {preflight.estimatedViewerCalls} · {copy.judgeCalls}: {preflight.estimatedJudgeCalls}{preflight.estimatedCostUsd !== undefined ? ` · ≈ $${preflight.estimatedCostUsd.toFixed(4)}` : ""}</small></div></div><div className="preflight-list">{preflight.checks.map((check) => <div key={check.id} className={check.level}><span>{check.level === "pass" ? "✓" : check.level === "warning" ? "!" : "×"}</span><p>{formatResearchPreflightMessage(check.message, copy.home === "Home" ? "en" : "pl")}</p></div>)}</div></section>;
}

export function ResearchProjectView({ copy, repository, project, onRefresh, onBack }: { copy: Copy; repository: AppRepository; project: ResearchProjectRecord; onRefresh: () => Promise<void>; onBack: () => void }) {
  const dialogs = useAppDialogs();
  const [busy, setBusy] = useState<"sessions" | "judging" | "unblind" | "export" | "recovery" | "end" | "archive" | null>(null);
  const [progress, setProgress] = useState(0);
  const [total, setTotal] = useState(0);
  const [currentAnonymous, setCurrentAnonymous] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<ResearchResults | null>(null);
  const [exportPath, setExportPath] = useState("");
  const [recoverableCount, setRecoverableCount] = useState(0);
  const [assignments, setAssignments] = useState<ResearchAssignmentRecord[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const operationGuard=useRef(false);
  const [stopping,setStopping]=useState(false);
  const [termination,setTermination]=useState<ResearchExecutionTermination|null|undefined>(undefined);
  const [evaluationBusy,setEvaluationBusy]=useState(false);
  const [uncertainJudges,setUncertainJudges]=useState<Array<{sessionId:string;modelRoute:string}>>([]);
  const ownership=useWorkflowOwnership(repository,`research:${project.id}`);
  const pl=copy.home!=="Home";
  const unavailable=ownership.unavailable || termination===undefined || evaluationBusy;
  const refreshRuntime=async()=>{
    const marker=await repository.getResearchExecutionTermination(project.id);
    setTermination(current=>current ?? marker);
    setUncertainJudges(marker?[]:await getUncertainResearchJudges(repository,project.id));
  };
  useEffect(()=>{
    let closed=false;
    const refresh=async()=>{try{const marker=await repository.getResearchExecutionTermination(project.id);if(!closed)setTermination(current=>current ?? marker);}catch{if(!closed)setTermination(undefined);}};
    void refresh();const timer=setInterval(()=>void refresh(),500);
    return()=>{closed=true;clearInterval(timer);abortRef.current?.abort(new DOMException("Research view closed","AbortError"));};
  },[repository,project.id]);
  useEffect(()=>{let closed=false;void getUncertainResearchJudges(repository,project.id).then(rows=>{if(!closed)setUncertainJudges(rows);}).catch(()=>undefined);return()=>{closed=true;};},[repository,project.id,project.state,busy]);
  useEffect(() => {
    let closed = false;
    if (project.templateType !== "context_instructions") return () => { closed = true; };
    const prepared = project.config.contextPreparation;
    if (!prepared) { setError(copy.contextMissingManifest); return () => { closed = true; }; }
    void (async () => {
      try {
        // Reopening a locked project must validate the binding between the full
        // config.conditions array and the preparation manifest, not the manifest alone.
        validateConfig(project.config);
        await assertPreparedContextResearchDraft(prepared);
      } catch (cause) {
        if (!closed) setError(`${copy.contextIntegrityFailed}: ${message(cause)}`);
      }
    })();
    return () => { closed = true; };
  }, [project.id, project.templateType, project.config.contextPreparation]);
  const perform=async(phase:NonNullable<typeof busy>,work:(owned:AppRepository,signal?:AbortSignal)=>Promise<void>,admin=false)=>{
    if(operationGuard.current || unavailable || termination && !["end","archive","export"].includes(phase))return;
    operationGuard.current=true;setBusy(phase);setStopping(false);setError(null);
    let refreshed=false;
    const controller=["sessions","judging","unblind"].includes(phase)?new AbortController():null;abortRef.current=controller;
    const endAutomatic = controller && beginAutomaticRun(controller.signal);
    try{
      if(phase==="end" || phase==="export"){await work(repository);await onRefresh();await refreshRuntime();refreshed=true;}
      else {
        const scope=researchScope(project.id,controller?.signal);
        if(admin)scope.entity.allowEnded=true;
        await repository.withWorkflowOwnership(scope,async(owned,signal)=>{try{await work(owned,signal);}finally{await onRefresh();await refreshRuntime();refreshed=true;}});
      }
    }catch(cause){setError(message(cause));if(!refreshed)await onRefresh().catch(refreshError=>setError(message(refreshError)));}
    finally{endAutomatic?.();abortRef.current=null;setStopping(false);setBusy(null);operationGuard.current=false;}
  };
  const stop=()=>{if(!abortRef.current || abortRef.current.signal.aborted)return;setStopping(true);abortRef.current.abort(new DOMException("Research stopped by user","AbortError"));};


  useEffect(() => { void repository.getResearchResults(project.id).then(setResults); }, [repository, project.id, project.state]);
  useEffect(() => { void repository.listResearchAssignments(project.id).then(setAssignments); }, [repository, project.id, project.state, busy]);
  useEffect(() => {
    if (!["Running", "Interrupted"].includes(project.state)) { setRecoverableCount(0); return; }
    void repository.listResearchAssignments(project.id).then((items) => setRecoverableCount(items.filter((item) => item.sessionId && !["SessionComplete", "Judged", "ResumeApproved"].includes(item.status)).length));
  }, [repository, project.id, project.state]);
  const progressUpdate=(value:{completed:number;total:number;anonymousSessionId:string})=>{setProgress(value.completed);setTotal(value.total);setCurrentAnonymous(value.anonymousSessionId);};
  const runSessions=()=>perform("sessions",(owned,signal)=>executeResearchSessions({repository:owned,projectId:project.id,signal,onProgress:progressUpdate}));
  const runJudging=()=>perform("judging",(owned,signal)=>judgeResearch({repository:owned,recoveryOwner:repository.recoveryOwner ?? repository,projectId:project.id,signal,completeMissing:project.state==="Judging",onProgress:progressUpdate}));
  const unblind=()=>perform("unblind",async(owned,signal)=>{setResults(await unblindAndComputeResearch(owned,project.id,signal));});
  const exportPackage=()=>perform("export",async owned=>{const destination=await chooseDirectory(copy.researchExportChooseFolder);if(!destination)return;const exported=await exportResearchPackage(owned,project.id,destination);setExportPath(exported.directory);});
  const recover=()=>perform("recovery",async owned=>{
    if(!recoverableCount)return;
    const confirmed=await dialogs.confirm({title:copy.dialogWarningTitle,description:copy.researchRecoveryConfirm,confirmLabel:copy.dialogContinue,cancelLabel:copy.cancel,severity:"warning"});
    if(confirmed){
      await prepareInterruptedResearchRetry(owned,project.id,decision=>dialogs.confirm({...decision,severity:"warning"}));
      const assignments=await owned.listResearchAssignments(project.id);
      setRecoverableCount(assignments.filter(item=>item.sessionId && !["SessionComplete","Judged","ResumeApproved"].includes(item.status)).length);
    }
  });

  const endExecution=()=>perform("end",async owned=>{const marker=await owned.endResearchExecution(project.id);setTermination(marker);});
  const archiveProject = () => perform("archive",async repository=>{
    const pl = copy.home !== "Home";
    const confirmed = await dialogs.confirm({
      title: pl ? "Archiwizować badanie?" : "Archive Research?",
      description: pl
        ? "Projekt badania i jego sesje znikną z aktywnych widoków. Blokada eksperymentu, zaślepienie, zamrożone oceny i wyniki pozostaną bez zmian i będzie można je później przywrócić."
        : "The Research project and its sessions will leave active views. Experiment Lock, blinding, frozen scores and results remain unchanged and can be restored later.",
      details: [project.name, `${researchStateLabel(copy, project.state)} · ${project.config.targetIds.length * project.config.repetitions * project.config.conditions.length} ${pl ? "planowanych sesji" : "planned sessions"}`],
      confirmLabel: pl ? "Archiwizuj" : "Archive",
      cancelLabel: copy.cancel,
      severity: "warning",
    });
    if (!confirmed) return;
    await repository.archiveResearchProject(project.id);onBack();
  },true);

  const sessionsReady = !termination && ["Locked", "Running", "Interrupted"].includes(project.state);
  const saveOnly = project.config.judges.length === 0;
  const judgingReady = !termination && !saveOnly && ["SessionsComplete", "Judging"].includes(project.state);
  const saveOnlyExportReady = saveOnly && project.state === "SessionsComplete";
  const completedAssignments = assignments.filter((assignment) => assignment.sessionId && ["SessionComplete", "Judged"].includes(assignment.status));
  const resultBySessionId = new Map((results?.sessions ?? []).map((session) => [session.sessionId, session]));

  return <div className="research-project-view">
    <div className="research-builder-toolbar"><button className="secondary-button" onClick={onBack}>← {copy.research}</button><div><strong>{project.name}</strong><small>{templateName(copy, project.templateType)}</small></div></div>
    <div className="research-project-grid">
      <section className="panel research-run-card">
        <div className="research-state-head"><div><small>{copy.currentState}</small><strong>{researchStateLabel(copy, project.state)}</strong></div>{project.lockedAt && <span className="status-chip ready"><LockKeyhole size={12} />{copy.configLocked}</span>}</div>
        <div className="research-run-meta"><span>{copy.plannedSessions}<strong>{project.config.targetIds.length * project.config.repetitions * project.config.conditions.length}</strong></span><span>{copy.researchConditions}<strong>{project.config.conditions.length}</strong></span><span>{copy.researchEvaluation}<strong>{saveOnly ? copy.saveOnly : `${project.config.judges.length} ${pl ? "sędziów AI" : "AI Judges"}`}</strong></span></div>
        {busy && <div className="research-live-progress"><span className="loader-orb" /><div><strong>{busy === "export" ? (saveOnly ? copy.exportSavedSessions : copy.exportResearchPackage) : `${copy.researchProgress} · ${progress}/${total || "…"}`}</strong><small>{currentAnonymous}</small></div>{["sessions","judging","unblind"].includes(busy) && <button className="stop-button" disabled={stopping} title={pl?"Zatrzymaj wykonywanie. Rozpoczęte wywołanie może zostać naliczone przez dostawcę.":"Stop execution. A started request may still be charged by the provider."} onClick={stop}><CircleStop size={15} />{stopping?(pl?"Zatrzymywanie…":"Stopping…"):"STOP"}</button>}</div>}
        {!busy && <div className="research-stage-actions">{!termination && recoverableCount > 0 && <button className="secondary-button recovery-button" disabled={unavailable} onClick={() => void recover()}>{copy.preserveResearchRecovery} · {recoverableCount}</button>}{sessionsReady && <button className="primary-button" disabled={unavailable || !isTauriRuntime() || recoverableCount > 0} onClick={() => void runSessions()}><Play size={15} />{project.state === "Locked" ? copy.startResearch : copy.resumeResearch}</button>}{saveOnlyExportReady && <button className="primary-button" disabled={unavailable || !isTauriRuntime()} onClick={() => void exportPackage()}>{copy.exportSavedSessions}</button>}{judgingReady && <button className="primary-button" disabled={unavailable || !isTauriRuntime()} onClick={() => void runJudging()}><ShieldCheck size={15} />{project.state==="Judging"?(pl?"Dokończ brakujące":"Complete missing scores"):copy.runResearchJudging}</button>}{!termination && ["ScoresFrozen","Unblinded"].includes(project.state) && <button disabled={unavailable} className="primary-button unblind-button" onClick={() => void unblind()}><LockKeyhole size={15} />{project.state==="Unblinded"?(pl?"Wznów obliczenie wyników":"Resume results calculation"):copy.unblindCalculate}</button>}{project.state === "Complete" && <><button className="secondary-button" onClick={() => void repository.getResearchResults(project.id).then(setResults)}><RotateCcw size={14} />{copy.researchResults}</button><button className="primary-button" disabled={unavailable || !isTauriRuntime()} onClick={() => void exportPackage()}>{copy.exportResearchPackage}</button></>}{!termination && uncertainJudges.length>0 && <p role="status">{pl ? "Część ocen wymaga dokończenia. Zachowano sesje, odpowiedzi i prawidłowe oceny. Dokończenie wykorzysta zapisane odpowiedzi i może wykonać nowe, ograniczone próby tylko dla brakujących ocen." : "Some scores need completion. Sessions, responses and valid scores are retained. Completion uses saved responses and may make new bounded attempts for missing scores only."}</p>}{!termination && canEndResearchExecution(project) && <button className="secondary-button" disabled={unavailable} onClick={()=>void endExecution()}>{pl?"Zakończ wykonanie":"End execution"}</button>}{termination && <button className="primary-button" disabled={unavailable || !isTauriRuntime()} onClick={()=>void exportPackage()}>{pl?"Zapisz zachowany przebieg":"Export saved work"}</button>}<button className="secondary-button" disabled={unavailable} onClick={() => void archiveProject()}><Archive size={14} />{copy.home === "Home" ? "Archive" : "Archiwizuj"}</button></div>}
        {termination && <p className="research-recovery-note" role="status">{pl?"Wykonanie zakończone przez użytkownika. Zapisane sesje i wyniki pozostają dostępne.":"Execution ended by user. Saved sessions and results remain available."}</p>}{ownership.unavailable && <small role="status">{ownership.state==="other"?(pl?"Praca trwa w innym oknie":"Work is running in another window"):(pl?"Sprawdzanie stanu wykonania":"Checking execution state")}</small>}{saveOnlyExportReady && <p className="research-recovery-note">{copy.saveOnlyReadyLead}</p>}{!termination && recoverableCount > 0 && <p className="research-recovery-note">{copy.researchRecoveryRequired}</p>}{exportPath && <div className="export-success"><Check size={14} /><span><strong>{copy.exportComplete}</strong><small>{exportPath}</small></span></div>}{!isTauriRuntime() && (sessionsReady || saveOnlyExportReady) && <p className="research-runtime-note">{copy.researchRequiresDesktop}</p>}{error && <div className="provider-error">{error}</div>}
      </section>
      <aside className="panel research-lock-summary"><strong>{copy.experimentLock}</strong><code>{project.configHash ?? "—"}</code><p>{copy.lockWarning}</p>{project.config.viewerControl && <div className="research-lock-controls"><span><small>{copy.baseViewerModel}</small><strong>{project.config.viewerControl.model.mode === "fixed" ? project.config.viewerControl.model.modelId : copy.testedVariableBelow}</strong></span><span><small>{copy.researchReasoning}</small><strong>{project.config.viewerControl.reasoning.mode === "fixed" ? project.config.viewerControl.reasoning.value?.toUpperCase() : project.config.viewerControl.reasoning.mode === "provider_default" ? copy.autoProviderDefault : copy.testedVariableBelow}</strong></span><span><small>{copy.researchTemperature}</small><strong>{project.config.viewerControl.temperature.mode === "fixed" ? project.config.viewerControl.temperature.value : project.config.viewerControl.temperature.mode === "provider_default" ? copy.autoProviderDefault : copy.testedVariableBelow}</strong></span>{project.config.viewerControl.sampling && <><span><small>top_p</small><strong>{samplingControlDisplay(copy, project.config, "topP")}</strong></span><span><small>top_k</small><strong>{samplingControlDisplay(copy, project.config, "topK")}</strong></span><span><small>seed</small><strong>{samplingControlDisplay(copy, project.config, "seed")}</strong></span></>}</div>}<div className="research-lock-controls"><span><small>{copy.viewerNotesSetting}</small><strong>{project.config.viewerNotesControl?.mode === "current" ? copy.contextCurrent : project.config.viewerNotesControl?.mode === "experiment" ? copy.testedVariableBelow : copy.contextOff}</strong></span><span><small>{copy.fieldGuideSetting}</small><strong>{project.config.fieldGuideControl?.mode === "history" ? copy.contextHistory : project.config.fieldGuideControl?.mode === "current" ? copy.contextCurrent : copy.contextOff} · {copy.frozenStatus}</strong></span>{project.config.promptResearchSource && <span><small>{copy.promptResearchSource}</small><strong>{project.config.promptResearchSource === "manual" ? copy.contextManual : copy.contextHistory}</strong></span>}</div>{project.config.samplingDesign && <div className="research-lock-controls"><span><small>{copy.samplingConfigurationsCount}</small><strong>{researchSamplingConfigurationCount(project.config.samplingDesign)}</strong></span><span><small>{copy.plannedSessions}</small><strong>{researchSamplingSessionCount(project.config.samplingDesign, project.config.targetIds.length, project.config.repetitions)}</strong></span></div>}<ul>{project.config.conditions.slice(0, project.config.samplingDesign ? 12 : project.config.conditions.length).map((condition) => <li key={condition.key}>{researchConditionDisplayLabel(pl ? "pl" : "en", project.config.templateType, condition.key, condition.label)}{condition.fieldGuide ? ` · FG v${condition.fieldGuide.versionNumber} · ${condition.fieldGuide.contentSha256.slice(0, 10)}…` : ""}{condition.targetCode || condition.researchProfileTargetCode ? ` · ${pl ? "kod celu" : "target code"}: ${(condition.targetCode?.mode ?? condition.researchProfileTargetCode?.policy.mode)}` : ""}</li>)}</ul>{project.config.samplingDesign && project.config.conditions.length > 12 && <small>+{project.config.conditions.length - 12} {copy.samplingMoreConfigurations}</small>}</aside>
    </div>
    {completedAssignments.length > 0 && <section className="panel research-session-history"><div className="research-section-head"><strong>{copy.completedSessions}</strong><small>{completedAssignments.length}</small></div><div>{completedAssignments.map((assignment, index) => { const unblinded = assignment.sessionId ? resultBySessionId.get(assignment.sessionId) : undefined; return <button key={assignment.id} className={selectedSessionId === assignment.sessionId ? "active" : ""} onClick={() => setSelectedSessionId(assignment.sessionId!)}><span>{index + 1}. {assignment.anonymousSessionId} · {researchAssignmentDisplayStatus(pl ? "pl" : "en", assignment.status)}</span>{unblinded && <small>{copy.condition}: {researchConditionDisplayLabel(pl ? "pl" : "en", project.config.templateType, unblinded.conditionKey, unblinded.conditionLabel)}</small>}</button>; })}</div></section>}
    {!saveOnly && ["SessionsComplete", "Judging", "ScoresFrozen"].includes(project.state) && <ResearchPartialScores repository={repository} project={project} pl={pl} revision={`${busy}:${progress}:${currentAnonymous}`} />}
    {!busy && !termination && !saveOnly && project.state === "Judging" && <button className="secondary-button" disabled={unavailable || !isTauriRuntime()} onClick={() => void exportPackage()}>{pl ? "Eksportuj wyniki częściowe" : "Export partial results"}</button>}
    {selectedSessionId && <SessionInspection repository={repository} workspaceId={project.workspaceId} sessionId={selectedSessionId} language={project.config.sessionLanguage} />}
    {selectedSessionId && project.templateType === "context_instructions" && <ResearchContextEvidencePanel repository={repository} sessionId={selectedSessionId} pl={pl} />}
    {completedAssignments.length > 0 && <ResearchEvaluationPanels repository={repository} project={project} pl={pl} sourceBusy={Boolean(busy)} onBusyChange={setEvaluationBusy} />}
    {results && <ResearchResultsView copy={copy} results={withResearchSelectedBlocks(results, project.config)} repository={repository} />}
  </div>;
}

export function ResearchResultsView({ copy, results, repository }: { copy: Copy; results: ResearchResults; repository: AppRepository }) {
  const [scoresBySession, setScoresBySession] = useState<Record<string, JudgeScoreRecord[]>>({});
  const [pairPage, setPairPage] = useState(0);
  const [sessionPage, setSessionPage] = useState(0);
  const pl = copy.home !== "Home";
  const pageSize = 100;
  const pairPageCount = Math.max(1, Math.ceil(results.pairwise.length / pageSize));
  const sessionPageCount = Math.max(1, Math.ceil(results.sessions.length / pageSize));
  const pairwisePage = results.pairwise.slice(pairPage * pageSize, (pairPage + 1) * pageSize);
  const sessionRows = results.sessions.slice(sessionPage * pageSize, (sessionPage + 1) * pageSize);
  useEffect(() => { setPairPage(0); setSessionPage(0); }, [results.projectId, results.computedAt]);
  useEffect(() => {
    let cancelled = false;
    void Promise.all(sessionRows.map(async (session) => [session.sessionId, await repository.listJudgeScores(session.sessionId)] as const)).then((pairs) => {
      if (!cancelled) setScoresBySession((current) => ({ ...current, ...Object.fromEntries(pairs) }));
    });
    return () => { cancelled = true; };
  }, [repository, results.projectId, results.computedAt, sessionPage]);
  return <section className="panel research-results">
    {results.targetCodeComparison && <TargetCodeResultsView comparison={results.targetCodeComparison} repository={repository} language={pl ? "pl" : "en"} />}
    <div className="research-section-head"><strong>{copy.researchResults}</strong><small>{results.sessions.length} {pl ? "sesji" : "sessions"}</small></div>
    {results.templateType === "context_instructions" && <div className="research-context-results-summary">
      <strong>{copy.contextComparison}</strong>
      {results.sessions.some((session) => session.contextAudit?.selectedBlocksMismatch) && <p role="alert">{pl ? "Wybór bloków w co najmniej jednej sesji jest niespójny z Experiment Lock." : "The block selection in at least one session is inconsistent with Experiment Lock."}</p>}
      <div className="research-results-table-wrap"><table><thead><tr><th>{copy.condition}</th><th>{pl ? "Tryb" : "Mode"}</th><th>{pl ? "Bloki kontekstu" : "Context blocks"}</th><th>{pl ? "SHA-256 kompozycji" : "composition SHA-256"}</th><th>{pl ? "Kontekst" : "Context"}</th><th>{pl ? "Ukończone" : "Completed"}</th><th>{copy.mean}</th><th>{copy.median}</th><th>{copy.stdDev}</th></tr></thead><tbody>{results.conditions.map((condition) => <tr key={`context-${condition.conditionKey}`}>
        <td><strong>{researchConditionDisplayLabel(pl ? "pl" : "en", results.templateType, condition.conditionKey, condition.label)}</strong></td><td>{condition.contextMode ? contextModeLabel(copy, condition.contextMode) : "—"}</td><td>{condition.contextSelectedBlocksMismatch ? (pl ? "Niespójność z Experiment Lock" : "Inconsistent with Experiment Lock") : condition.contextSelectedBlocks ? (condition.contextSelectedBlocks.map((key) => contextBlockLabel(copy, key)).join(", ") || copy.contextEmpty) : condition.contextAdditionTargets?.map((key) => contextBlockLabel(copy, key)).join(", ") || "—"}</td><td><code>{condition.compositionSha256 ?? "—"}</code></td><td>{condition.logicalContextMessages ?? "—"} {pl ? "wiad." : "msg"} · {condition.logicalContextCharacters ?? "—"} {pl ? "znaków" : "chars"}</td><td>{condition.n}/{condition.plannedN ?? "—"}{condition.completionRate !== undefined ? ` · ${condition.completionRate.toFixed(2)}%` : ""}</td><td>{condition.meanTotal.toFixed(2)}</td><td>{condition.medianTotal.toFixed(2)}</td><td>{condition.stdDevTotal.toFixed(2)}</td>
      </tr>)}</tbody></table></div>
      <small>{pl ? "Kreska (—) oznacza brak zapisanej wartości, a nie zero." : "A dash (—) means a value was not recorded, not zero."}</small>
      <small>{pl ? "Porównania sparowane poniżej używają tego samego pairKey (cel/powtórzenie), więc nie są wyłącznie porównaniem globalnych średnich." : "Paired comparisons below use the same pairKey (target/repetition), rather than only comparing global means."}</small>
    </div>}
    <div className="research-results-table-wrap"><table><thead><tr>
      <th>{copy.condition}</th><th>top_p</th><th>top_k</th><th>seed</th><th>{copy.viewerTemperature}</th><th>{copy.viewerReasoningLevel}</th><th>{pl ? "Model / trasa" : "Model / route"}</th><th>{copy.sampleN}</th><th>{copy.mean}</th><th>{copy.median}</th><th>{copy.stdDev}</th><th>{copy.minMax}</th>
    </tr></thead><tbody>{results.conditions.map((condition) => <tr key={condition.conditionKey}>
      <td><strong>{researchConditionDisplayLabel(pl ? "pl" : "en", results.templateType, condition.conditionKey, condition.label)}</strong></td>
      <td>{researchRequestedEffective(researchRequestedSamplingValue(condition.requestedSettings, condition.samplingValues, "topP"), condition.effectiveSettings?.topP, copy)}</td><td>{researchRequestedEffective(researchRequestedSamplingValue(condition.requestedSettings, condition.samplingValues, "topK"), condition.effectiveSettings?.topK, copy)}</td><td>{researchRequestedEffective(researchRequestedSamplingValue(condition.requestedSettings, condition.samplingValues, "seed"), condition.effectiveSettings?.seed, copy)}</td>
      <td>{researchRequestedEffective(condition.requestedSettings?.temperature, condition.effectiveSettings?.temperature, copy)}</td><td>{researchRequestedEffectiveText(condition.requestedSettings?.reasoningEffort, condition.effectiveSettings?.reasoningEffort, copy)}</td><td><small>{condition.modelId ?? "—"}<br />{condition.providerConfigId ?? "—"}</small></td>
      <td>{condition.n}</td><td>{condition.meanTotal.toFixed(2)}</td><td>{condition.medianTotal.toFixed(2)}</td><td>{condition.stdDevTotal.toFixed(2)}</td><td>{condition.minTotal.toFixed(1)} / {condition.maxTotal.toFixed(1)}</td>
    </tr>)}</tbody></table></div>
    <div className="research-component-results"><strong>{copy.componentMeans}</strong>{results.conditions.map((condition) => <div key={condition.conditionKey}><span>{researchConditionDisplayLabel(pl ? "pl" : "en", results.templateType, condition.conditionKey, condition.label)}</span><small>G {condition.meanComponents.gestalt.toFixed(2)}/3 · F {condition.meanComponents.verifiableFeatures.toFixed(2)}/3 · A {condition.meanComponents.activityFunctionEvent.toFixed(2)}/2 · C {condition.meanComponents.confabulationControl.toFixed(2)}/2</small></div>)}</div>
    {pairwisePage.length > 0 && <div className="pairwise-results"><strong>{copy.pairwise}</strong>{pairwisePage.map((pair) => <div key={`${pair.conditionA}-${pair.conditionB}`}><span>{researchConditionDisplayLabel(pl ? "pl" : "en", results.templateType, pair.conditionA, results.templateType === "viewer_notes" ? results.conditions.find((condition) => condition.conditionKey === pair.conditionA)?.label ?? pair.conditionA : pair.conditionA)} ↔ {researchConditionDisplayLabel(pl ? "pl" : "en", results.templateType, pair.conditionB, results.templateType === "viewer_notes" ? results.conditions.find((condition) => condition.conditionKey === pair.conditionB)?.label ?? pair.conditionB : pair.conditionB)}</span><small>n={pair.pairedN} · {copy.winsTiesLosses}: {pair.winsA}/{pair.ties}/{pair.winsB} · Δ={pair.meanPairedDifference.toFixed(2)}</small></div>)}{pairPageCount > 1 && <ResearchResultsPager pl={pl} page={pairPage} pageCount={pairPageCount} onPage={setPairPage} />}</div>}
    <div className="research-target-results"><strong>{copy.targetComparisons}</strong><div className="research-results-table-wrap"><table><thead><tr><th>{copy.blindSession}</th><th>{copy.targetId}</th><th>{copy.condition}</th><th>{pl ? "Wykonanie" : "Execution"}</th><th>{copy.mean}</th><th>{copy.scoreSpread}</th><th>{copy.judgeResults}</th></tr></thead><tbody>{sessionRows.map((session) => <tr key={session.sessionId}>
      <td><code>{session.anonymousSessionId}</code></td><td><code>{session.targetId}</code></td><td>{researchConditionDisplayLabel(pl ? "pl" : "en", results.templateType, session.conditionKey, session.conditionLabel)}{session.fieldGuideVersionNumber !== undefined && <small className="research-result-provenance"> · FG v{session.fieldGuideVersionNumber} · {session.fieldGuideContentSha256?.slice(0, 10)}…</small>}</td>
      <td><small>{session.execution?.actualProviders?.length ? session.execution.actualProviders.join(", ") : (pl ? "dostawca: nieznany" : "provider: unknown")}<br />{session.execution?.actualModels?.join(", ") || session.modelId || (pl ? "model: nieznany" : "model: unknown")}{session.execution?.costUsd !== undefined ? <><br />${session.execution.costUsd.toFixed(4)}</> : null}{session.contextAudit ? <><br />{pl ? "próby" : "attempts"}: {session.contextAudit.requestEvidence.physicalAttempts} · {pl ? "ponowienia" : "retries"} {session.contextAudit.requestEvidence.transportRetries} · {pl ? "odzyskiwanie" : "recovery"} {session.contextAudit.requestEvidence.recoveryAttempts}<br /><code>{session.contextAudit.compositionSha256.slice(0, 12)}…</code></> : null}</small></td>
      <td><strong>{session.total.toFixed(2)}</strong></td><td>σ {session.judgeTotalStdDev.toFixed(2)} · Δ {session.judgeTotalRange.toFixed(2)}</td><td>{(scoresBySession[session.sessionId] ?? []).map((score) => `J${score.judgeIndex} ${score.total.toFixed(1)}`).join(" · ") || "…"}</td>
    </tr>)}</tbody></table></div>{sessionPageCount > 1 && <ResearchResultsPager pl={pl} page={sessionPage} pageCount={sessionPageCount} onPage={setSessionPage} />}</div>
  </section>;
}

function ResearchResultsPager({ pl, page, pageCount, onPage }: { pl: boolean; page: number; pageCount: number; onPage: (page: number) => void }) {
  return <div className="research-stage-actions"><button className="secondary-button" disabled={page <= 0} onClick={() => onPage(page - 1)}>{pl ? "Poprzednia" : "Previous"}</button><small>{pl ? "Strona" : "Page"} {page + 1}/{pageCount}</small><button className="secondary-button" disabled={page + 1 >= pageCount} onClick={() => onPage(page + 1)}>{pl ? "Następna" : "Next"}</button></div>;
}

function researchResultValue(value: number | undefined, copy: Copy): string | number { return value === undefined ? copy.autoProviderDefault : value; }
function researchRequestedEffective(requested: number | undefined, effective: number | undefined, copy: Copy): string {
  const requestedText = String(researchResultValue(requested, copy));
  const effectiveText = String(researchResultValue(effective, copy));
  return requestedText === effectiveText ? requestedText : `${requestedText} → ${effectiveText}`;
}
function researchRequestedEffectiveText(requested: string | undefined, effective: string | undefined, copy: Copy): string {
  const requestedText = requested ?? copy.autoProviderDefault;
  const effectiveText = effective ?? copy.autoProviderDefault;
  return requestedText === effectiveText ? requestedText : `${requestedText} → ${effectiveText}`;
}

function samplingControlDisplay(copy: Copy, config: ResearchConfig, parameter: "topP" | "topK" | "seed"): string | number {
  if (config.templateType === "sampling" && config.samplingDesign) {
    const axis = config.samplingDesign[parameter];
    return axis.mode === "varied" ? copy.testedVariableBelow : axis.value ?? copy.autoProviderDefault;
  }
  return config.viewerControl?.sampling?.[parameter] ?? copy.autoProviderDefault;
}

function FormRow({ label, children }: { label: string; children: ReactNode }) { return <label className="research-form-row"><span>{label}</span>{children}</label>; }
function toggle<T>(values: T[], value: T): T[] { return values.includes(value) ? values.filter((item) => item !== value) : [...values, value]; }
function safeKey(value: string): string { return value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48); }
function message(cause: unknown): string { return cause instanceof Error ? cause.message : String(cause); }
async function sha256Text(text: string): Promise<string> { const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)); return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join(""); }

export async function captureCurrentViewerNotes(repository: AppRepository, profileId: string, providerConfig: ProviderConfig, model: ProviderModel, missingMessage: string): Promise<ViewerNotesSessionSnapshot> {
  const snapshot = await prepareViewerNotesForSession({ repository, profileId, providerConfig, model, enabled: true });
  if (!snapshot.versionId || snapshot.versionNumber === undefined || !snapshot.content.trim()) throw new Error(missingMessage);
  return structuredClone(snapshot);
}

export function researchPreflightSignature(config: ResearchConfig): string {
  const normalized = structuredClone(config);
  for (const condition of normalized.conditions) {
    if (condition.viewerNotes) condition.viewerNotes.capturedAt = "__captured_at__";
    if (condition.fieldGuide) condition.fieldGuide.capturedAt = "__captured_at__";
    if (condition.systemPrompt?.fieldGuide) condition.systemPrompt.fieldGuide.capturedAt = "__captured_at__";
  }
  return stableStringify(normalized);
}

function researchStateLabel(copy: Copy, state: ResearchProjectRecord["state"]): string {
  if (copy.home === "Home") return state;
  return { Draft: "Szkic", Preflight: "Kontrola wstępna", Locked: "Zablokowane", Running: "W trakcie", SessionsComplete: "Sesje ukończone", Judging: "Ocenianie", ScoresFrozen: "Oceny zamrożone", Unblinded: "Warunki ujawnione", Complete: "Ukończone", Interrupted: "Przerwane", Failed: "Niepowodzenie" }[state];
}

function templateName(copy: Copy, type: ResearchTemplateType): string {
  return ({ reasoning: copy.reasoningCalibration, temperature: copy.temperatureTest, profile: copy.profileComparison, model: copy.modelComparison, practice: copy.practiceEffect, system_prompt: copy.promptComparison, viewer_notes: copy.viewerNotesImpact, context_instructions: copy.contextTitle, sampling: copy.samplingConfigurations, target_code: copy.targetCodePresence, custom: copy.customVariable } as const)[type];
}
function templateMeta(copy: Copy, type: ResearchTemplateType): string {
  return ({ reasoning: "NONE · LOW · MEDIUM · HIGH", temperature: copy.temperature, profile: copy.home !== "Home" ? "Profil A · B" : "Profile A · B", model: "Model A · B", practice: copy.home !== "Home" ? "PIERWSZA ↔ DRUGA" : "FIRST ↔ SECOND", system_prompt: copy.home !== "Home" ? "Instrukcja A · B · C · D" : "Prompt A · B · C · D", viewer_notes: copy.home !== "Home" ? "BEZ NOTATEK ↔ ZAMROŻONE NOTATKI" : "NO NOTES ↔ FROZEN NOTES", context_instructions: copy.contextModes, sampling: "top_p · top_k · seed", target_code: copy.targetCodeLead, custom: copy.researchConditions } as const)[type];
}
