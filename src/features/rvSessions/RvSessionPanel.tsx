import { ThinkingBlock } from "../../components/ThinkingBlock";
import { beginAutomaticRun } from "../../application/automaticRun";
import { capturedSessionTargetCode } from "./capturedSessionTargetCode";
import { newRunGenerationSettings } from "../../providers/customCompatibility";
import { prepareViewerSessionResume } from "../../sessions/viewerResumeDecision";
import { useViewerRoutes } from "../../components/useViewerRoutes";
import { ViewerRouteNotice } from "../../components/ViewerRouteNotice";
import { inheritAbortOwnership } from "../../application/abortOwnership";
import { withRvWorkflow, withWorkflow } from "../../application/workflowOwnership";
import { useWorkflowOwnership } from "../../components/useWorkflowOwnership";
import { endRvSession, isRvSessionEnded } from "../../sessions/termination";
import { SessionFocusControls } from "./SessionFocusControls";
import { focusPasses, type SessionFocusPlan } from "../../sessions/sessionFocus";
import {
  BrainCircuit,
  Check,
  ChevronRight,
  CircleStop,
  Clock3,
  Crosshair,
  Database,
  FileCheck2,
  KeyRound,
  LockKeyhole,
  MessageCircle,
  Plus,
  Settings2,
  ShieldCheck,
  Sparkles,
  Waves,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { getCopy } from "../../i18n";
import { resolveSessionLanguage } from "../../domain/localization";
import { getFullRcp, getRvLite, getTelepathicProtocol, type ProtocolResource } from "../../resources/protocolRegistry";
import { isTauriRuntime } from "../../storage";
import type { AppRepository } from "../../storage/repository";
import type { AppSettings, InterfaceLanguage, Profile, SessionLanguageSetting, Workspace } from "../../types";
import type { CustomReasoningMode, GenerationSettings, ProviderConfig, ProviderModel, ReasoningEffort } from "../../providers/types";
import { parseModelCapabilitiesSnapshot } from "../../providers/capabilitySnapshot";
import { runAutomaticRcpSession, submitExternalReveal, type SessionProgress } from "../../sessions/controller";
import { buildAutomaticTargetReveal, chooseRandomTarget, createUserTarget, usedTargetIdsForProfile, resolveAutomaticTargetRevealForResume, targetIsEligibleForProtocol } from "../../targets/service";
import { localizedTargetTitle } from "../../targets/localization";
import type { TargetRecord } from "../../targets/types";
import { dryRunCustomProtocol, saveCustomProtocol } from "../../protocols/custom";
import type { CustomProtocolVersion } from "../../protocols/types";
import { runAutomaticCustomSession } from "../../sessions/customController";
import { runAutomaticRvLiteSession } from "../../sessions/rvLiteController";
import { createSessionReplay, isRecoverableProviderInterruption } from "../../sessions/resumeReplay";
import { runOrdinaryBatch, selectBatchTargets, type OrdinaryBatchProgress, type OrdinaryBatchSessionResult } from "../../sessions/batch";
import { checkRevealSize, storeRevealArtifact } from "../../artifacts/native";
import type { RevealArtifactRecord, RevealInput, RvSession, SessionEventRecord } from "../../sessions/types";
import type { SessionStreamPreview } from "../../sessions/streamingPreview";
import { chooseDirectory } from "../../storage/native";
import { findCompletedAutomaticViewerReviewRecord, runAutomaticPostRevealReview, sendPostRevealTurn } from "../../sessions/postReveal";
import { getPostRevealReviewRecoveryState, resolveUncertainPostRevealReviewStage, type PostRevealReviewRecoveryState } from "../../sessions/postRevealRecovery";
import { ProtocolDialog } from "../../components/ProtocolDialog";
import { parsePostRevealTranscript } from "../../sessions/postRevealTranscript";
import { ExportMenu } from "../../components/ExportMenu";
import { exportSessionRecord, sessionThinkingRows } from "../../exports/session";
import { AsyncRunGuard } from "../../sessions/runGuard";
import { findCredentialScopedModelByRouteKey, resolveRoleDefault } from "../../modelRoutes";
import { resolveMonitorProfileRoute } from "../../sessions/monitorProfileRoute";
import { assertCapturedMonitorConnection } from "../../sessions/monitorConnectionIdentity";
import { ModelRouteSelect } from "../../components/ModelRouteSelect";
import { useAppDialogs } from "../../components/AppDialogProvider";
import { profileGenerationDefaults } from "../../profileViewerDefaults";
import { canSelectMonitor, canSelectProtocol, isRunModeCompatible } from "../../sessions/modeCompatibility";
import { SafeMarkdown } from "../../components/SafeMarkdown";
import { LiveBlindTranscript } from "./LiveBlindTranscript";
import { reasoningOptions } from "../../providers/modelReasoningRegistry";
import { aiIsBeDisplayName, humanIsBeDisplayName } from "../../domain/isBeIdentity";
import { localizedMonitorEditablePrompt } from "../../resources/systemPrompts";
import { SPECIAL_TASK_OPTIONS, specialTaskUsesMappedLabels, type SpecialTaskInput, type SpecialTaskOption } from "../../sessions/specialTask";
import {
  resumeTelepathicManualQuestionStage,
  runAutomaticTelepathicSession,
  telepathicManualRecoveryState,
  type TelepathicManualQuestionHandle,
  type TelepathicManualRecoveryState,
  type TelepathicQuestionMode,
} from "../../sessions/telepathicController";
import { prepareViewerNotesForSession } from "../../aiCenter/viewerNotes";
import { prepareFieldGuideForSession, viewerSystemPromptSnapshotFromFieldGuide } from "../../aiCenter/fieldGuide";
import { requireWorkspaceViewerRoute, viewerIdentityLabel } from "../../aiCenter/viewerIdentitySelection";
import { reasoningCapabilityLead, reasoningOptionLabel, reasoningSelectionLead, type ReasoningSelectionSource } from "../../providers/reasoningPresentation";
import { BatchEvaluation, JudgeEvaluation } from "../judge";

export function buildRvSessionRequestedSettings(input: {
  profile: Profile | null;
  model: ProviderModel;
  reasoning: "" | ReasoningEffort;
  customReasoningMode?: CustomReasoningMode;
  temperature: string;
  rvSessionMaxOutputTokens: number;
}): GenerationSettings {
  const defaults = profileGenerationDefaults(input.profile, input.model);
  const customReasoningMode = input.model.provider === "custom_openai" ? (input.customReasoningMode ?? defaults.customReasoningMode) : undefined;
  const customReasoningSuppressesEffort = customReasoningMode === "on" || customReasoningMode === "off";
  return {
    ...(customReasoningMode ? { customReasoningMode } : {}),
    ...(!customReasoningSuppressesEffort && input.reasoning ? { reasoningEffort: input.reasoning } : {}),
    ...(input.temperature.trim() ? { temperature: Number(input.temperature) } : {}),
    ...(defaults.topP !== undefined ? { topP: defaults.topP } : {}),
    ...(defaults.topK !== undefined ? { topK: defaults.topK } : {}),
    ...(defaults.seed !== undefined ? { seed: defaults.seed } : {}),
    ...(defaults.customTemperatureMode ? { customTemperatureMode: defaults.customTemperatureMode } : {}),
    maxOutputTokens: input.model.capabilities.maxOutputTokens
      ? Math.min(input.rvSessionMaxOutputTokens, input.model.capabilities.maxOutputTokens)
      : input.rvSessionMaxOutputTokens,
  };
}

export function RvSessionPanel({ copy, settings, profile, profiles = [], workspace, repository, onBusyChange }: { copy: ReturnType<typeof getCopy>; settings: AppSettings; profile: Profile | null; profiles?: Profile[]; workspace: Workspace; repository: AppRepository | null; onBusyChange?: (busy: boolean) => void }) {
  const dialogs = useAppDialogs();
  const ownership=useWorkflowOwnership(repository,profile?.id);
  const [endedSessions,setEndedSessions]=useState<Record<string,true>>({});
  const [endingSession,setEndingSession]=useState<string|null>(null);
  const [executionScope, setExecutionScope] = useState<"single" | "batch">("single");
  const [runType, setRunType] = useState<"automatic" | "monitor">("automatic");
  const [viewerNotesEnabled, setViewerNotesEnabled] = useState(true);
  const [protocol, setProtocol] = useState<"rcp" | "lite" | "custom" | "telepathic">("rcp");
  const [liteVariant, setLiteVariant] = useState<"core" | "extended">("extended");
  const [specialTaskOptions, setSpecialTaskOptions] = useState<SpecialTaskOption[]>([]);
  const [specialTaskText, setSpecialTaskText] = useState("");
  const [telepathicQuestionMode, setTelepathicQuestionMode] = useState<TelepathicQuestionMode>("manual");
  const [telepathicQuestionsText, setTelepathicQuestionsText] = useState("");
  const [manualQuestionHandle, setManualQuestionHandle] = useState<TelepathicManualQuestionHandle | null>(null);
  const [telepathicRecovery, setTelepathicRecovery] = useState<Record<string, TelepathicManualRecoveryState>>({});
  const [recoverableSessions, setRecoverableSessions] = useState<Record<string, true>>({});
  const [postRevealRecoveries, setPostRevealRecoveries] = useState<Record<string, PostRevealReviewRecoveryState>>({});
  const [manualQuestionText, setManualQuestionText] = useState("");
  const [manualQuestionBusy, setManualQuestionBusy] = useState(false);
  const [revealSource, setRevealSource] = useState<"automatic" | "external">(settings.defaultRevealSource);
  const [sessionLanguage, setSessionLanguage] = useState<SessionLanguageSetting>(settings.sessionLanguage);
  const [resourceOpen, setResourceOpen] = useState(false);
  const [targets, setTargets] = useState<TargetRecord[]>([]);
  const [customProtocols, setCustomProtocols] = useState<CustomProtocolVersion[]>([]);
  const [customProtocolVersionId, setCustomProtocolVersionId] = useState("");
  const [customBuilderOpen, setCustomBuilderOpen] = useState(false);
  const [customBuilderNew, setCustomBuilderNew] = useState(false);
  const [selectedTargetId, setSelectedTargetId] = useState("__random__");
  const [monitorModelKey, setMonitorModelKey] = useState("");
  const [monitorProfileId, setMonitorProfileId] = useState("");
  const [reasoning, setReasoning] = useState<"" | ReasoningEffort>("");
  const [customReasoningMode, setCustomReasoningMode] = useState<CustomReasoningMode>("default");
  const [reasoningSelectionSource, setReasoningSelectionSource] = useState<ReasoningSelectionSource>("provider");
  const [temperature, setTemperature] = useState("");
  const [sessionFocus, setSessionFocus] = useState<SessionFocusPlan>();
  const [historyFocusCounts,setHistoryFocusCounts] = useState<Record<string,number>>({});
  const unsupportedWithoutCode = profile?.targetCodeMode === "without_code" && protocol !== "lite" && protocol !== "rcp" && protocol !== "telepathic";
  const activeSessionFocus = runType === "automatic" && protocol !== "telepathic" ? sessionFocus : undefined;
  const [progress, setProgress] = useState<SessionProgress | null>(null);
  const [liveBlindEvents, setLiveBlindEvents] = useState<{ sessionId: string; events: SessionEventRecord[] } | null>(null);
  const [streamPreview, setStreamPreview] = useState<SessionStreamPreview | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [revealText, setRevealText] = useState("");
  const [revealArtifacts, setRevealArtifacts] = useState<RevealArtifactRecord[]>([]);
  const [artifactBusy, setArtifactBusy] = useState(false);
  const [acceptedRevealText, setAcceptedRevealText] = useState("");
  const [acceptedRevealArtifacts, setAcceptedRevealArtifacts] = useState<RevealArtifactRecord[]>([]);
  const [saveTargetTitle, setSaveTargetTitle] = useState("");
  const [targetSaved, setTargetSaved] = useState(false);
  const [recentSessions, setRecentSessions] = useState<RvSession[]>([]);
  const [, setActiveTargetId] = useState<string | null>(null);
  const [postRevealTranscript, setPostRevealTranscript] = useState("");
  const [postRevealText, setPostRevealText] = useState("");
  const [postRevealBusy, setPostRevealBusy] = useState(false);
  const postRevealBusyGuardRef = useRef(false);
  const [sessionExportBusy, setSessionExportBusy] = useState(false);
  const [sessionExportPath, setSessionExportPath] = useState<{id:string; path:string} | null>(null);
  const [batchCount, setBatchCount] = useState(3);
  const [batchProgress, setBatchProgress] = useState<OrdinaryBatchProgress | null>(null);
  const [batchResults, setBatchResults] = useState<OrdinaryBatchSessionResult[]>([]);
  const [batchRunning, setBatchRunning] = useState(false);
  const [sessionRunning, setSessionRunning] = useState(false);
  const [batchPreflightSignature, setBatchPreflightSignature] = useState<string | null>(null);
  const [metadataOpen, setMetadataOpen] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const [stopping, setStopping] = useState(false);
  const [historyReview, setHistoryReview] = useState<Pick<RvSession, "id" | "sessionCode"> | null>(null);
  useEffect(() => () => abortRef.current?.abort(new DOMException("RV view closed", "AbortError")), [workspace.id, repository]);
  const runGuardRef = useRef(new AsyncRunGuard());
  const resolvedLanguage = resolveSessionLanguage(settings.interfaceLanguage, sessionLanguage);
  const rcp = getFullRcp(resolvedLanguage);
  const rvLite = getRvLite(resolvedLanguage, liteVariant);
  const telepathic = getTelepathicProtocol(resolvedLanguage);
  const telepathicQuestions = telepathicQuestionsText.split(/\r?\n/).map((question) => question.trim()).filter(Boolean);
  const specialTask: SpecialTaskInput | undefined = specialTaskOptions.length || specialTaskText.trim() ? { selectedOptions: specialTaskOptions, ...(specialTaskText.trim() ? { customText: specialTaskText.trim() } : {}) } : undefined;
  const { providerConfigs, models: allModels, viewerIdentities, viewerIdentityId, setViewerIdentityId, viewerRouteReady, status: viewerRouteStatus, retry: retryViewerRoute } = useViewerRoutes({ repository, profile, workspace, language: resolvedLanguage });
  const selectedIdentity = viewerIdentities.find((item) => item.identity.id === viewerIdentityId) ?? null;
  const activeProvider = selectedIdentity?.providerConfig ?? null;
  const selectedModel = selectedIdentity?.model ?? null;
  const selectedProfileDefaults = selectedModel ? profileGenerationDefaults(profile, selectedModel) : {};
  const customManualTemperature = selectedModel?.provider === "custom_openai" && selectedProfileDefaults.customTemperatureMode === "manual";
  const customReasoningActive = selectedModel?.provider === "custom_openai";
  const customReasoningSuppressesEffort = customReasoningActive && (customReasoningMode === "on" || customReasoningMode === "off");
  const activeMonitorProfiles = profiles.filter((item) => !item.archivedAt);
  const selectedMonitorProfile = monitorProfileId ? activeMonitorProfiles.find((item) => item.id === monitorProfileId) ?? null : null;
  const monitorProfileRoute = selectedMonitorProfile ? resolveMonitorProfileRoute(selectedMonitorProfile, providerConfigs, allModels) : null;
  const monitorModel = monitorProfileId
    ? monitorProfileRoute?.model ?? null
    : findCredentialScopedModelByRouteKey(monitorModelKey, profile?.credentialId, providerConfigs, allModels);
  const monitorProvider = monitorProfileId
    ? monitorProfileRoute?.providerConfig ?? null
    : monitorModel ? providerConfigs.find((item) => item.id === monitorModel.providerConfigId && item.enabled) ?? null : null;
  const monitorSelectionValue = monitorProfileId ? `profile:${monitorProfileId}` : monitorModelKey ? `model:${monitorModelKey}` : "";
  const [usage, setUsage] = useState<{ profileId: string; ids: Set<string> } | null>(null);
  const usageProfile = profile?.id;
  useEffect(() => {
    if (!repository || !usageProfile || executionScope !== "single" || revealSource !== "automatic"
        || sessionRunning || batchRunning) return;
    let active = true;
    void repository.listTargetUsage?.().then(records => {
      if (active) setUsage({ profileId: usageProfile, ids: usedTargetIdsForProfile(records, usageProfile) });
    }).catch(() => { if (active) setUsage(null); });
    return () => { active = false; };
  }, [repository, usageProfile, executionScope, revealSource, sessionRunning, batchRunning]);
  const usedIds = usage && usage.profileId === usageProfile ? usage.ids : undefined;
  const eligibleTargets = targets.filter((target) => targetIsEligibleForProtocol(target, protocol));
  const batchPool = eligibleTargets;
  const batchConfigSignature = JSON.stringify({ providerConfigId: activeProvider?.id ?? null, providerStatus: activeProvider?.lastStatus ?? null, providerTestedAt: activeProvider?.lastTestedAt ?? null, aiIdentityId: selectedIdentity?.identity.id ?? null, modelId: selectedModel?.modelId ?? null, protocol, liteVariant, targetCodeMode: profile?.targetCodeMode ?? "with_code", sessionFocus: activeSessionFocus, specialTaskOptions, specialTaskText, telepathicQuestionMode, telepathicQuestions, customProtocolVersionId, runType, viewerNotesEnabled, monitorModelKey, monitorProfileId, monitorProviderConfigId: monitorProvider?.id ?? null, monitorProviderCredentialId: monitorProvider?.credentialId ?? null, monitorProviderStatus: monitorProvider?.lastStatus ?? null, monitorProviderTestedAt: monitorProvider?.lastTestedAt ?? null, monitorModelRoute: monitorModel?.route ?? null, monitorModelRefreshedAt: monitorModel?.refreshedAt ?? null, monitorProfileUpdatedAt: selectedMonitorProfile?.updatedAt ?? null, sessionLanguage: resolvedLanguage, reasoning, customReasoningMode, temperature, profileSystemPrompt: profile?.defaultViewerSystemPrompt ?? null, maxOutputTokens: selectedModel ? Math.min(settings.rvSessionMaxOutputTokens, selectedModel.capabilities.maxOutputTokens ?? settings.rvSessionMaxOutputTokens) : settings.rvSessionMaxOutputTokens, requestTimeoutMs: settings.requestTimeoutMs, maxRetries: settings.maxRetries, sessionCodePrefix: settings.sessionCodePrefix, batchCount, targetIds: batchPool.map((target) => target.id).sort() });
  const selectedCustomProtocol = customProtocols.find((item) => item.versionId === customProtocolVersionId) ?? null;
  const activeStepCount = protocol === "custom" ? selectedCustomProtocol?.steps.length ?? 0 : protocol === "lite" ? 4 : protocol === "telepathic" ? 9 : 6;
  const running = sessionRunning || batchRunning || Boolean(postRevealBusy && abortRef.current) || progress?.state === "BlindRunning" || progress?.state === "Preflight";
  useEffect(() => { onBusyChange?.(sessionRunning || batchRunning); return () => onBusyChange?.(false); }, [sessionRunning, batchRunning, onBusyChange]);
  const recoveryInspectionKey = recentSessions.map((session) => `${session.id}:${session.state}:${session.updatedAt}`).join("|");
  useEffect(()=>{
    let cancelled=false;if(!repository)return;
    const ids=[...new Set([...recentSessions.map(session=>session.id),...(progress?.sessionId?[progress.sessionId]:[])])];
    void Promise.all(ids.map(async id=>[id,await isRvSessionEnded(repository,id)] as const)).then(rows=>{if(!cancelled)setEndedSessions(Object.fromEntries(rows.filter(row=>row[1]).map(([id])=>[id,true])));}).catch(()=>undefined);
    return()=>{cancelled=true;};
  },[repository,recoveryInspectionKey,progress?.sessionId,endingSession]);
  const endingSessionRef=useRef<string|null>(null);
  const endStoredSession=async(sessionId:string)=>{
    if(!repository || running || postRevealBusy || endingSessionRef.current || ownership.unavailable)return;
    endingSessionRef.current=sessionId;setEndingSession(sessionId);setRunError(null);
    try{await endRvSession(repository,sessionId);setEndedSessions(current=>({...current,[sessionId]:true}));}
    catch(cause){setRunError(cause instanceof Error?cause.message:String(cause));}
    finally{endingSessionRef.current=null;setEndingSession(null);}
  };

  useEffect(() => {
    let cancelled = false;
    if (!repository || !progress?.sessionId) {
      setLiveBlindEvents(null);
      return () => { cancelled = true; };
    }
    const requestedSessionId = progress.sessionId;
    setLiveBlindEvents((previous) => previous?.sessionId === requestedSessionId ? previous : null);
    void repository.listSessionEvents(requestedSessionId).then((events) => {
      if (!cancelled) setLiveBlindEvents({ sessionId: requestedSessionId, events });
    }).catch(() => {
      if (!cancelled) setLiveBlindEvents({ sessionId: requestedSessionId, events: [] });
    });
    return () => { cancelled = true; };
  }, [repository, progress?.sessionId, progress?.state, progress?.transcript, progress?.metrics?.requestCount, progress?.pendingMonitorInstruction?.invocationId]);

  useEffect(() => {
    let cancelled = false;
    if (repository) void Promise.all([repository.listTargets(), repository.listRvSessions(workspace.id)]).then(([catalog, history]) => {
      if (!cancelled) { setTargets(catalog); setRecentSessions(history.filter(session => !session.researchProjectId)); }
    }).catch(() => { if (!cancelled) setRunError(copy.viewerRouteLoadFailed); });
    return () => { cancelled = true; };
  }, [repository, workspace.id]);

  const monitorRouteContext = useRef("");
  useEffect(() => {
    if (!viewerRouteReady) return;
    const context = JSON.stringify([profile?.id, profile?.credentialId, profile?.defaultMonitorProviderConfigId, profile?.defaultMonitorModelId]);
    const sameContext = monitorRouteContext.current === context;
    monitorRouteContext.current = context;
    if (!sameContext) setMonitorProfileId("");
    setMonitorModelKey(current => sameContext && findCredentialScopedModelByRouteKey(current, profile?.credentialId, providerConfigs, allModels)
      ? current : resolveRoleDefault(profile, "monitor", providerConfigs, allModels));
  }, [viewerRouteReady, profile?.id, profile?.credentialId, profile?.defaultMonitorProviderConfigId, profile?.defaultMonitorModelId, providerConfigs, allModels]);

  useEffect(() => {
    setProgress(null);
    setStreamPreview(null);
    setRunError(null);
    setRecentSessions([]);
    setActiveTargetId(null);
    setRevealText("");
    setRevealArtifacts([]);
    setAcceptedRevealText("");
    setAcceptedRevealArtifacts([]);
    setPostRevealTranscript("");
    setPostRevealText("");
    setSessionExportPath(null);
    setBatchResults([]);
    setBatchProgress(null);
    setManualQuestionHandle(null);
    setManualQuestionText("");
    setPostRevealRecoveries({});
  }, [workspace.id, profile?.id]);

  useEffect(() => {
    let cancelled = false;
    if (!repository) return;
    void repository.listCustomProtocols(resolvedLanguage).then((items) => {
      if (cancelled) return;
      setCustomProtocols(items);
      setCustomProtocolVersionId((current) => items.some((item) => item.versionId === current) ? current : items[0]?.versionId ?? "");
    });
    return () => { cancelled = true; };
  }, [repository, resolvedLanguage]);

  useEffect(() => {
    let cancelled = false;
    if (!repository) return;
    const incomplete = recentSessions.filter((session) => session.state === "BlindRunning" || session.state === "Preflight");
    void Promise.all(incomplete.map(async (session) => {
      const snapshot = await repository.getSessionSnapshot(session.id);
      if (!snapshot?.telepathic || snapshot.telepathic.step8QuestionMode !== "manual" || snapshot.monitor) return null;
      const state = telepathicManualRecoveryState(await repository.listSessionEvents(session.id));
      return state ? [session.id, state] as const : null;
    })).then((items) => {
      if (cancelled) return;
      setTelepathicRecovery(Object.fromEntries(items.filter((item): item is readonly [string, TelepathicManualRecoveryState] => Boolean(item))));
    }).catch(() => {
      if (!cancelled) setTelepathicRecovery({});
    });
    return () => { cancelled = true; };
  }, [repository, recoveryInspectionKey]);

  useEffect(() => {
    let cancelled = false;
    if (!repository) return;
    const interrupted = recentSessions.filter((session) => ["Interrupted","BlindRunning","Preflight","AwaitingReveal"].includes(session.state));
    void Promise.all(interrupted.map(async (session) => [session.id, isRecoverableProviderInterruption(session, await repository.listSessionEvents(session.id), await repository.getSessionSnapshot(session.id))] as const)).then((items) => {
      if (!cancelled) setRecoverableSessions(Object.fromEntries(items.filter((item) => item[1]).map(([id]) => [id, true])));
    }).catch(() => { if (!cancelled) setRecoverableSessions({}); });
    return () => { cancelled = true; };
  }, [repository, recoveryInspectionKey]);

  useEffect(() => {
    let cancelled = false;
    if (!repository) return;
    const revealed = recentSessions.filter((session) => session.state === "Revealed");
    void Promise.all(revealed.map(async (session) => {
      const snapshot = await repository.getSessionSnapshot(session.id);
      if (!snapshot) return null;
      const viewerComplete = Boolean(findCompletedAutomaticViewerReviewRecord(session.postRevealTranscript, snapshot.sessionLanguage));
      const monitorComplete = parsePostRevealTranscript(session.postRevealTranscript).some((turn) => turn.role === "monitor");
      const recovery = await getPostRevealReviewRecoveryState(repository, session.id, { viewer: viewerComplete, monitor: monitorComplete });
      return recovery.completed ? null : [session.id, recovery] as const;
    })).then((items) => {
      if (cancelled) return;
      setPostRevealRecoveries(Object.fromEntries(items.filter((item): item is readonly [string, PostRevealReviewRecoveryState] => Boolean(item))));
    }).catch(() => { if (!cancelled) setPostRevealRecoveries({}); });
    return () => { cancelled = true; };
  }, [repository, recoveryInspectionKey]);

  const generationScope = useRef("");
  const initializedGenerationContext = useRef<string | null>(null);
  useEffect(() => {
    const scope = JSON.stringify([workspace.id, profile?.id, profile?.credentialId]);
    if (generationScope.current !== scope) {
      generationScope.current = scope;
      initializedGenerationContext.current = null;
    }
    // Loading temporarily removes the selected route. Keep the last valid
    // context, but never enable dispatch until the hook has revalidated it.
    if (!viewerRouteReady || !selectedIdentity || !selectedModel) return;
    const profileDefaults = profileGenerationDefaults(profile, selectedModel);
    const context = JSON.stringify([
      scope, selectedIdentity.identity.id, activeProvider?.id, activeProvider?.credentialId, activeProvider?.baseUrl,
      selectedModel.modelId, selectedModel.route, profile?.defaultViewerModelId, profile?.updatedAt,
      profile?.defaultViewerReasoningEffort, profile?.defaultViewerTemperature, profile?.defaultViewerCustomTemperatureMode, profile?.defaultViewerCustomReasoningMode,
    ]);
    if (initializedGenerationContext.current === context) return;
    initializedGenerationContext.current = context;
    setReasoning(profileDefaults.reasoningEffort ?? "");
    setCustomReasoningMode(profileDefaults.customReasoningMode ?? "default");
    setReasoningSelectionSource(profileDefaults.customReasoningMode !== undefined || profileDefaults.reasoningEffort !== undefined ? "profile" : "provider");
    setTemperature(profileDefaults.temperature === undefined ? "" : String(profileDefaults.temperature));
  }, [viewerRouteReady, selectedIdentity?.identity.id, selectedModel, activeProvider, workspace.id, profile?.id, profile?.credentialId, profile?.defaultViewerModelId, profile?.defaultViewerReasoningEffort, profile?.defaultViewerTemperature, profile?.defaultViewerCustomTemperatureMode, profile?.defaultViewerCustomReasoningMode, profile?.updatedAt]);

  useEffect(() => {
    if (protocol !== "telepathic") return;
    setTelepathicQuestionMode((current) => {
      if (runType === "monitor") return current === "predefined" ? current : "monitor";
      if (executionScope === "batch") return "predefined";
      return current === "monitor" ? "manual" : current;
    });
  }, [executionScope, protocol, runType]);

  const preflightBatch = () => {
    const failures: string[] = [];
    if (unsupportedWithoutCode) failures.push(copy.profileWithoutTargetCodeProtocolUnavailable);
    if (!activeProvider || activeProvider.lastStatus !== "ok") failures.push(copy.batchProviderPreflight);
    if (!selectedModel) failures.push(copy.selectModel);
    if (protocol === "custom" && !selectedCustomProtocol) failures.push(copy.noCustomProtocols);
    if (!isRunModeCompatible(runType, protocol)) failures.push(copy.rvLiteUnavailable);
    if (runType === "monitor" && (!monitorModel || !monitorProvider)) failures.push(copy.monitorModel);
    if (!Number.isFinite(settings.rvSessionMaxOutputTokens) || settings.rvSessionMaxOutputTokens <= 0) failures.push(copy.maxOutputTokens);
    if (protocol === "telepathic" && telepathicQuestionMode === "predefined" && telepathicQuestions.length === 0) failures.push(settings.interfaceLanguage === "pl" ? "Wpisz pytania po Kroku 8" : "Enter Step 8 questions");
    if (protocol === "telepathic" && runType === "monitor" && telepathicQuestions.length > 5) failures.push(settings.interfaceLanguage === "pl" ? "AI Monitor może zadać najwyżej 5 pytań" : "AI Monitor may ask at most 5 questions");
    if (protocol === "telepathic" && executionScope === "batch" && telepathicQuestionMode === "manual") failures.push(settings.interfaceLanguage === "pl" ? "Tryb ręcznych pytań nie jest dostępny w batchu" : "Manual questions are unavailable in batch mode");
    if (batchCount < 1 || batchCount > batchPool.length) failures.push(copy.batchTargetPreflight);
    if (failures.length) {
      setBatchPreflightSignature(null);
      setRunError(`${copy.preflightFailed}: ${failures.join(" · ")}`);
      return;
    }
    setBatchPreflightSignature(batchConfigSignature);
    setRunError(null);
  };

  const automaticReview = async (sessionId: string, updateVisibleTranscript: boolean, operationRepository=repository, ownershipSignal?:AbortSignal): Promise<string> => {
    const repository=operationRepository;
    if (!repository) return "";
    const controller = abortRef.current ?? new AbortController();
    const ownsController = !abortRef.current;
    if (ownsController) { abortRef.current = controller; setStopping(false); }
    const signal=ownershipSignal?AbortSignal.any([ownershipSignal,controller.signal]):controller.signal;
    inheritAbortOwnership(signal,ownershipSignal,controller.signal);
    if (updateVisibleTranscript) setPostRevealBusy(true);
    try {
      controller.signal.throwIfAborted();
      const snapshot = await repository.getSessionSnapshot(sessionId);
      if (!snapshot) throw new Error(copy.postRevealRouteUnavailable);
      const viewerProvider = providerConfigs.find((item) => item.id === snapshot.providerConfigId);
      if (!viewerProvider) throw new Error(copy.postRevealRouteUnavailable);
      const viewerModel: ProviderModel = allModels.find((item) => item.providerConfigId === snapshot.providerConfigId && item.modelId === snapshot.modelId) ?? {
        providerConfigId: snapshot.providerConfigId,
        provider: snapshot.provider,
        modelId: snapshot.modelId,
        displayName: snapshot.modelId,
        route: snapshot.modelRoute,
        capabilities: parseModelCapabilitiesSnapshot(snapshot.capabilitySnapshot),
        pricing: {},
        recommended: false,
        rawMetadata: {},
        refreshedAt: snapshot.capabilityCapturedAt,
      };
      const capturedMonitorProvider = snapshot.monitor ? providerConfigs.find((item) => item.id === snapshot.monitor?.providerConfigId) : undefined;
      const capturedMonitorModel = snapshot.monitor ? allModels.find((item) => item.providerConfigId === snapshot.monitor?.providerConfigId && item.modelId === snapshot.monitor?.modelId && item.route === snapshot.monitor?.modelRoute) : undefined;
      const monitorAvailable = !snapshot.monitor || Boolean(capturedMonitorProvider?.enabled && capturedMonitorModel
        && capturedMonitorModel.provider === snapshot.monitor.provider
        && await assertCapturedMonitorConnection(snapshot.monitor, capturedMonitorProvider!).then(() => true, () => false));
      const transcript = await runAutomaticPostRevealReview({
        repository,
        sessionId,
        viewer: { providerConfig: viewerProvider, model: viewerModel },
        ...(monitorAvailable && capturedMonitorProvider && capturedMonitorModel ? { monitor: { providerConfig: capturedMonitorProvider, model: capturedMonitorModel } } : {}),
        timeoutMs: settings.requestTimeoutMs,
        streamWorkflowContext: "rv_session",
        signal,
        maxRetries: settings.maxRetries,
      });
      if (updateVisibleTranscript) setPostRevealTranscript(transcript);
      if (snapshot.monitor && !monitorAvailable) throw new Error(copy.postRevealRouteUnavailable);
      return transcript;
    } catch (cause) {
      if (updateVisibleTranscript) {
        const saved = (await repository.listRvSessions(workspace.id)).find((session) => session.id === sessionId);
        if (saved?.postRevealTranscript) setPostRevealTranscript(saved.postRevealTranscript);
      }
      throw cause;
    } finally {
      if (updateVisibleTranscript) setPostRevealBusy(false);
      if (ownsController && abortRef.current === controller) { abortRef.current = null; setStopping(false); }
    }
  };

  const finishRevealedSession = async (result: { sessionId: string; state: string }, operationRepository=repository, ownershipSignal?:AbortSignal) => {
    const repository=operationRepository;
    if (result.state !== "Revealed") return;
    if (executionScope === "single" && repository) {
      const storedReveal = await repository.getReveal(result.sessionId);
      setAcceptedRevealText(storedReveal?.text ?? "");
      setAcceptedRevealArtifacts(storedReveal?.artifactManifest ?? []);
    }
    await automaticReview(result.sessionId, executionScope === "single",repository,ownershipSignal);
  };

  const start = async () => {
    if (!repository || !profile || !selectedIdentity || !activeProvider || !selectedModel || !viewerRouteReady || postRevealBusyGuardRef.current || ownership.unavailable) return;
    if (unsupportedWithoutCode) { setRunError(copy.profileWithoutTargetCodeProtocolUnavailable); return; }
    try {
      await requireWorkspaceViewerRoute({ repository, workspace, profile, identityId: selectedIdentity.identity.id, providerConfig: activeProvider, model: selectedModel });
    } catch (cause) {
      setRunError(cause instanceof Error ? cause.message : String(cause));
      return;
    }
    if (protocol === "custom" && !selectedCustomProtocol) return;
    if (!isRunModeCompatible(runType, protocol)) return;
    if (runType === "monitor" && (!monitorModel || !monitorProvider)) return;
    if (protocol === "telepathic" && telepathicQuestionMode === "predefined" && telepathicQuestions.length === 0) return;
    if (protocol === "telepathic" && runType === "monitor" && telepathicQuestions.length > 5) return;
    if (protocol === "telepathic" && executionScope === "batch" && telepathicQuestionMode === "manual") return;
    const automaticTarget = executionScope === "single" && revealSource === "automatic"
      ? selectedTargetId === "__random__" ? chooseRandomTarget(eligibleTargets) : eligibleTargets.find((target) => target.id === selectedTargetId) ?? null
      : null;
    if (executionScope === "single" && revealSource === "automatic" && !automaticTarget) return;
    if (executionScope === "batch" && (batchCount < 1 || batchCount > batchPool.length || batchPreflightSignature !== batchConfigSignature)) return;
    const batchTargets = executionScope === "batch" ? selectBatchTargets(batchPool, batchCount) : [];
    if (!runGuardRef.current.tryAcquire()) return;
    const controller = new AbortController();
    const endAutomatic = beginAutomaticRun(controller.signal);
    abortRef.current = controller;setStopping(false);setSessionRunning(true);onBusyChange?.(true);
    try {
    await withWorkflow(repository,{profileId:profile.id,entity:{kind:"profile",id:profile.id},signal:controller.signal},async(repository,signal)=>{
    let rvSystemPrompt;
    try {
      if (!selectedIdentity) throw new Error(settings.interfaceLanguage === "pl" ? "Wybrana tożsamość Viewera nie jest dostępna." : "The selected Viewer identity is unavailable.");
      await requireWorkspaceViewerRoute({ repository, workspace, profile, identityId: selectedIdentity.identity.id, providerConfig: activeProvider, model: selectedModel });
      const fieldGuide = await prepareFieldGuideForSession({ repository, profile, providerConfig: activeProvider, model: selectedModel, language: resolvedLanguage, aiIdentityId: selectedIdentity.identity.id });
      rvSystemPrompt = await viewerSystemPromptSnapshotFromFieldGuide(fieldGuide, resolvedLanguage);
    } catch (cause) {
      setRunError(cause instanceof Error ? cause.message : String(cause));
      return;
    }
    setActiveTargetId(executionScope === "single" ? automaticTarget?.id ?? null : null);
    setRunError(null);
    setStreamPreview(null);
    setRevealText("");
    setRevealArtifacts([]);
    setAcceptedRevealText("");
    setAcceptedRevealArtifacts([]);
    setSaveTargetTitle("");
    setTargetSaved(false);
    setPostRevealTranscript("");
    setPostRevealText("");
    setBatchResults([]);
    setBatchProgress(null);
    setManualQuestionHandle(null);
    setManualQuestionText("");
    const requestedSettings = newRunGenerationSettings(activeProvider, buildRvSessionRequestedSettings({
      profile,
      model: selectedModel,
      reasoning,
      customReasoningMode,
      temperature,
      rvSessionMaxOutputTokens: settings.rvSessionMaxOutputTokens,
    }));
    const runOne = async (target: TargetRecord | null) => {
      const viewerNotes = await prepareViewerNotesForSession({ repository, profileId: profile.id, providerConfig: activeProvider, model: selectedModel, enabled: viewerNotesEnabled, aiIdentityId: selectedIdentity.identity.id });
      if (protocol === "lite") {
        const result = await runAutomaticRvLiteSession({ repository, workspaceId: workspace.id, profileId: profile.id, profileName: aiIsBeDisplayName(profile), humanIsBeDisplayName: humanIsBeDisplayName(profile), providerConfig: activeProvider, model: selectedModel, protocol: rvLite, targetCodeMode: profile.targetCodeMode ?? "with_code", sessionLanguage: resolvedLanguage, requestedSettings, sessionFocus: activeSessionFocus, viewerNotes, ...(rvSystemPrompt ? { rvSystemPrompt } : {}), ...(specialTask ? { specialTask } : {}), signal: signal, maxRetries: settings.maxRetries, requestTimeoutMs: settings.requestTimeoutMs, sessionCodePrefix: settings.sessionCodePrefix, streamWorkflowContext: "rv_session", onStreamPreview: setStreamPreview, onProgress: setProgress, ...(target ? { automaticTarget: target } : {}) });
        await finishRevealedSession(result,repository,signal);
        return result;
      }
      if (protocol === "custom" && selectedCustomProtocol) {
        const result = await runAutomaticCustomSession({ repository, workspaceId: workspace.id, profileId: profile.id, aiIsBeDisplayName: aiIsBeDisplayName(profile), humanIsBeDisplayName: humanIsBeDisplayName(profile), providerConfig: activeProvider, model: selectedModel, protocol: selectedCustomProtocol, sessionLanguage: resolvedLanguage, requestedSettings, sessionFocus: activeSessionFocus, viewerNotes, ...(rvSystemPrompt ? { rvSystemPrompt } : {}), signal: signal, maxRetries: settings.maxRetries, requestTimeoutMs: settings.requestTimeoutMs, sessionCodePrefix: settings.sessionCodePrefix, streamWorkflowContext: "rv_session", onStreamPreview: setStreamPreview, onProgress: setProgress, ...(target ? { automaticTarget: target } : {}) });
        await finishRevealedSession(result,repository,signal);
        return result;
      }
      if (protocol === "telepathic") {
        const result = await runAutomaticTelepathicSession({
          repository,
          workspaceId: workspace.id,
          profileId: profile.id,
          aiIsBeDisplayName: aiIsBeDisplayName(profile),
          humanIsBeDisplayName: humanIsBeDisplayName(profile),
          providerConfig: activeProvider,
          model: selectedModel,
          protocol: telepathic,
          targetCodeMode: profile.targetCodeMode ?? "with_code",
          sessionLanguage: resolvedLanguage,
          requestedSettings,
          viewerNotes,
          step8Questions: { mode: telepathicQuestionMode, ...(telepathicQuestions.length ? { questions: telepathicQuestions } : {}) },
          ...(rvSystemPrompt ? { rvSystemPrompt } : {}),
          signal: signal,
          maxRetries: settings.maxRetries,
          requestTimeoutMs: settings.requestTimeoutMs,
          sessionCodePrefix: settings.sessionCodePrefix,
          streamWorkflowContext: "rv_session", onStreamPreview: setStreamPreview, onProgress: setProgress,
          ...(executionScope === "single" && runType === "automatic" && telepathicQuestionMode === "manual" ? { onManualQuestionStage: setManualQuestionHandle } : {}),
          ...(target ? { automaticTarget: target } : {}),
          ...(runType === "monitor" && monitorModel && monitorProvider ? { monitor: { providerConfig: monitorProvider, model: monitorModel, editablePrompt: localizedMonitorEditablePrompt(profile.defaultMonitorSystemPrompt, resolvedLanguage), ...(selectedMonitorProfile ? { selectionProfileId: selectedMonitorProfile.id, selectionProfileName: selectedMonitorProfile.name } : {}) } } : {}),
        });
        await finishRevealedSession(result,repository,signal);
        return result;
      }
      const result = await runAutomaticRcpSession({
        ...(executionScope==="single" && protocol==="rcp" ? {svgSketches:true as const} : {}),
        repository,
        workspaceId: workspace.id,
        profileId: profile.id,
        providerConfig: activeProvider,
        model: selectedModel,
        protocol: rcp,
        targetCodeMode: profile.targetCodeMode ?? "with_code",
        sessionFocus: activeSessionFocus,
        sessionLanguage: resolvedLanguage,
        requestedSettings,
        viewerNotes,
        aiIsBeDisplayName: aiIsBeDisplayName(profile),
        humanIsBeDisplayName: humanIsBeDisplayName(profile),
        ...(specialTask ? { specialTask } : {}),
        ...(rvSystemPrompt ? { rvSystemPrompt } : {}),
        signal: signal,
        maxRetries: settings.maxRetries,
        requestTimeoutMs: settings.requestTimeoutMs,
        sessionCodePrefix: settings.sessionCodePrefix,
        streamWorkflowContext: "rv_session", onStreamPreview: setStreamPreview, onProgress: setProgress,
        ...(target ? { automaticTarget: target } : {}),
        ...(runType === "monitor" && monitorModel && monitorProvider ? { monitor: { providerConfig: monitorProvider, model: monitorModel, editablePrompt: localizedMonitorEditablePrompt(profile.defaultMonitorSystemPrompt, resolvedLanguage), ...(selectedMonitorProfile ? { selectionProfileId: selectedMonitorProfile.id, selectionProfileName: selectedMonitorProfile.name } : {}) } } : {}),
      });
      await finishRevealedSession(result,repository,signal);
      return result;
    };
    try {
      if (executionScope === "batch") {
        setBatchRunning(true);
        await runOrdinaryBatch({
          targets: batchTargets,
          signal: signal,
          onProgress: setBatchProgress,
          onSessionComplete: (result) => setBatchResults((current) => [...current, result]),
          runSession: async (target) => {
            setActiveTargetId(target.id);
            return runOne(target);
          },
        });
      } else {
        await runOne(automaticTarget);
      }
    } catch (cause) {
      setRunError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      try {
        const sessions = await repository.listRvSessions(workspace.id);
        setRecentSessions(sessions.filter((session) => !session.researchProjectId));
      } catch (cause) {
        setRunError(cause instanceof Error ? cause.message : String(cause));
      }
    }
    });
    } catch(cause) {setRunError(cause instanceof Error?cause.message:String(cause));}
    finally {
      endAutomatic();
      runGuardRef.current.release();setSessionRunning(false);setBatchRunning(false);onBusyChange?.(false);setManualQuestionHandle(null);
      if(abortRef.current===controller)abortRef.current=null;setStopping(false);
    }
  };

  const submitReveal = async () => {
    if (!repository || !progress?.sessionId || ownership.unavailable || endedSessions[progress.sessionId]) return;
    setRunError(null);
    try {
      await withRvWorkflow(repository,progress.sessionId,undefined,async(repository,signal)=>{
      const submittedText = revealText.trim();
      await submitExternalReveal(repository, progress.sessionId, submittedText, revealArtifacts, resolvedLanguage);
      setProgress((current) => current ? { ...current, state: "Revealed" } : current);
      setAcceptedRevealText(submittedText);
      setAcceptedRevealArtifacts([...revealArtifacts]);
      setRevealText("");
      setRevealArtifacts([]);
      await automaticReview(progress.sessionId, true,repository,signal);
      setRecentSessions((await repository.listRvSessions(workspace.id)).filter((session) => !session.researchProjectId));
      });
    } catch (cause) {
      setRunError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const attachRevealFiles = async (files: FileList | null) => {
    if (!files?.length || !progress?.sessionId) return;
    setArtifactBusy(true);
    setRunError(null);
    try {
      Array.from(files).forEach(checkRevealSize);
      const stored: RevealArtifactRecord[] = [];
      const textParts: string[] = [];
      for (const file of Array.from(files)) {
        const lower = file.name.toLowerCase();
        if (lower.endsWith(".txt") || lower.endsWith(".md") || file.type === "text/plain" || file.type === "text/markdown") textParts.push((await file.text()).trim());
        stored.push(await storeRevealArtifact(progress.sessionId, file));
      }
      setRevealArtifacts((current) => [...current, ...stored]);
      if (textParts.filter(Boolean).length) setRevealText((current) => [current.trim(), ...textParts.filter(Boolean)].filter(Boolean).join("\n\n---\n\n"));
    } catch (cause) {
      setRunError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setArtifactBusy(false);
    }
  };

  const saveExternalRevealTarget = async () => {
    if (!repository || (!acceptedRevealText && !acceptedRevealArtifacts.length) || !saveTargetTitle.trim()) return;
    try {
      const target = await createUserTarget(repository, { title: saveTargetTitle, ...(acceptedRevealText ? { revealText: acceptedRevealText } : {}), ...(acceptedRevealArtifacts.length ? { revealArtifacts: acceptedRevealArtifacts } : {}), source: "external_blind_session", targetKind: protocol === "telepathic" ? "telepathic" : "general" });
      setTargets((current) => [target, ...current]);
      setTargetSaved(true);
    } catch (cause) {
      setRunError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const customProtocolSaved = (saved: CustomProtocolVersion) => {
    setCustomProtocols((current) => [saved, ...current.filter((item) => item.versionId !== saved.versionId)]);
    setCustomProtocolVersionId(saved.versionId);
    setCustomBuilderOpen(false);
  };

  useEffect(() => {
    let cancelled=false;
    if(!repository)return;
    void Promise.all(recentSessions.map(async session=>{
      const snapshot=await repository.getSessionSnapshot(session.id);
      return [session.id,snapshot?.sessionFocus?focusPasses(snapshot.sessionFocus).length:0] as const;
    })).then(items=>{if(!cancelled)setHistoryFocusCounts(Object.fromEntries(items));}).catch(()=>{if(!cancelled)setHistoryFocusCounts({});});
    return ()=>{cancelled=true;};
  },[repository,recentSessions]);

  const loadStoredSession = async (session: RvSession) => {
    if (!repository || !profile) return;
    if (session.workspaceId !== workspace.id || session.profileId !== profile.id) {
      setRunError(settings.interfaceLanguage === "pl" ? "Ta sesja należy do innego Workspace lub Profilu i nie może zostać otwarta w bieżącym widoku." : "This session belongs to a different Workspace or Profile and cannot be opened in the current view.");
      return;
    }
    setExecutionScope("single");
    const storedSnapshot=await repository.getSessionSnapshot(session.id);
    const passes=storedSnapshot?.sessionFocus?focusPasses(storedSnapshot.sessionFocus):undefined;
    setProgress({ sessionId: session.id, sessionCode: session.sessionCode, state: session.state, transcript: session.preRevealTranscript,...(passes?{passIndex:passes.at(-1),passCount:passes.length as 1|2}: {}) });
    setActiveTargetId(session.targetId ?? null);
    setRunError(null); setRevealText(""); setRevealArtifacts([]); setAcceptedRevealText(""); setAcceptedRevealArtifacts([]); setTargetSaved(false); setPostRevealTranscript(session.postRevealTranscript); setPostRevealText(""); setSessionExportPath(null);
    const storedReveal = await repository.getReveal(session.id);
    setAcceptedRevealText(storedReveal?.text ?? "");
    setAcceptedRevealArtifacts(storedReveal?.artifactManifest ?? []);
  };

  const resumeTelepathicSession = async (session: RvSession) => {
    if (!repository || !profile || !viewerRouteReady || session.workspaceId !== workspace.id || session.profileId !== profile.id || !runGuardRef.current.tryAcquire()) return;
    setRunError(null);
    setStreamPreview(null);
    setProtocol("telepathic");
    setRunType("automatic");
    setExecutionScope("single");
    setSessionRunning(true);
    onBusyChange?.(true);
    setManualQuestionHandle(null);
    setManualQuestionText("");
    const controller = new AbortController();
    const endAutomatic = beginAutomaticRun(controller.signal);
    abortRef.current = controller;
    setStopping(false);
    try {
      const snapshot = await repository.getSessionSnapshot(session.id);
      if (!snapshot?.telepathic) throw new Error(settings.interfaceLanguage === "pl" ? "Brak snapshota sesji telepatycznej." : "The telepathic session snapshot is unavailable.");
      const providerConfig = providerConfigs.find((item) => item.id === snapshot.providerConfigId);
      const viewerModel = allModels.find((item) => item.providerConfigId === snapshot.providerConfigId && item.modelId === snapshot.modelId && item.route === snapshot.modelRoute);
      if (!providerConfig || !viewerModel) throw new Error(copy.postRevealRouteUnavailable);
      const automaticTarget = snapshot.revealSource === "automatic" ? targets.find((target) => target.id === snapshot.targetId) : undefined;
      if (snapshot.revealSource === "automatic" && !automaticTarget) throw new Error(settings.interfaceLanguage === "pl" ? "Zapisany cel telepatyczny jest niedostępny." : "The captured telepathic target is unavailable.");
      setSessionLanguage(snapshot.sessionLanguage);
      setActiveTargetId(snapshot.targetId ?? null);
      setProgress({
        sessionId: session.id,
        sessionCode: session.sessionCode,
        state: "BlindRunning",
        transcript: session.preRevealTranscript,
        phase: telepathicRecovery[session.id] === "seal" ? 9 : 8,
        ...(telepathicRecovery[session.id] === "questions" ? { awaitingStep8Questions: true } : {}),
      });
      const result = await resumeTelepathicManualQuestionStage({
        repository,
        session,
        providerConfig,
        model: viewerModel,
        ...(automaticTarget ? { automaticTarget } : {}),
        signal: controller.signal,
        maxRetries: settings.maxRetries,
        requestTimeoutMs: settings.requestTimeoutMs,
        onManualQuestionStage: setManualQuestionHandle,
        streamWorkflowContext: "rv_session", onStreamPreview: setStreamPreview, onProgress: setProgress,
      });
      await finishRevealedSession(result);
    } catch (cause) {
      setRunError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      endAutomatic();
      runGuardRef.current.release();
      setSessionRunning(false);
      onBusyChange?.(false);
      setManualQuestionHandle(null);
      abortRef.current = null;
      setStopping(false);
      try {
        setRecentSessions((await repository.listRvSessions(workspace.id)).filter((item) => !item.researchProjectId));
      } catch (cause) {
        setRunError(cause instanceof Error ? cause.message : String(cause));
      }
    }
  };

  const runCapturedSession = async (session: RvSession, resume: boolean) => {
    if (!repository || !profile || !viewerRouteReady || session.workspaceId !== workspace.id || session.profileId !== profile.id || !runGuardRef.current.tryAcquire()) return;
    setRunError(null);
    setStreamPreview(null);
    setExecutionScope("single");
    setSessionRunning(true);
    onBusyChange?.(true);
    setManualQuestionHandle(null);
    setManualQuestionText("");
    const controller = new AbortController();
    const endAutomatic = beginAutomaticRun(controller.signal);
    abortRef.current = controller;
    setStopping(false);
    try {
      const snapshot = await repository.getSessionSnapshot(session.id);
      if (!snapshot) throw new Error(settings.interfaceLanguage === "pl" ? "Brak zapisanego snapshota tej sesji." : "The saved session snapshot is unavailable.");
      const capturedCode = await capturedSessionTargetCode(snapshot, resume, profile.targetCodeMode, session);
      if (controller.signal.aborted) return;
      if (capturedCode.blocked) throw new Error(copy.profileWithoutTargetCodeProtocolUnavailable);
      if (!resume && (snapshot.protocol.id === "rv-lite" || snapshot.protocol.id === "full-rcp" || snapshot.protocol.id === "telepathic-protocol") &&
        (capturedCode.restartOptions.targetCodeMode ?? "with_code") !== (profile.targetCodeMode ?? "with_code")) {
        const pl = settings.interfaceLanguage === "pl";
        const without = capturedCode.restartOptions.targetCodeMode === "without_code";
        const confirmed = await dialogs.confirm({
          title: pl ? "Powtórzyć sesję w zapisanym trybie?" : "Restart using the saved mode?",
          description: without
            ? (pl ? "Sesja zostanie uruchomiona bez kodu celu, mimo innego ustawienia profilu." : "The session will restart without the target code, despite the current profile preference.")
            : (pl ? "Sesja zostanie uruchomiona z kodem celu, mimo innego ustawienia profilu. Kod zostanie wysłany Viewerowi." : "The session will restart with the target code, despite the current profile preference. The code will be sent to the Viewer."),
          confirmLabel: pl ? "Od początku" : "Start again",
          cancelLabel: copy.cancel,
          severity: "warning",
        });
        if (!confirmed || controller.signal.aborted) return;
      }
      const providerConfig = providerConfigs.find((item) => item.id === snapshot.providerConfigId);
      const viewerModel = allModels.find((item) => item.providerConfigId === snapshot.providerConfigId && item.modelId === snapshot.modelId && item.route === snapshot.modelRoute);
      if (!providerConfig || !viewerModel) throw new Error(copy.postRevealRouteUnavailable);
      const capturedTarget = snapshot.revealSource === "automatic" ? targets.find((target) => target.id === snapshot.targetId) : undefined;
      if (snapshot.revealSource === "automatic" && !capturedTarget) throw new Error(settings.interfaceLanguage === "pl" ? "Zapisany cel tej sesji jest niedostępny." : "The saved target for this session is unavailable.");
      let capturedAutomaticReveal: RevealInput | undefined;
      if (snapshot.revealSource === "automatic" && capturedTarget) {
        if (snapshot.automaticRevealHash) {
          capturedAutomaticReveal = await resolveAutomaticTargetRevealForResume(capturedTarget, snapshot.sessionLanguage, snapshot.automaticRevealHash);
          if (!capturedAutomaticReveal) {
            throw new Error(settings.interfaceLanguage === "pl"
              ? "Zamrożona wersja Revealu celu jest niedostępna. Resume zatrzymano, aby nie podmienić treści celu."
              : "The frozen target Reveal version is unavailable. Resume was stopped to avoid replacing the target content.");
          }
        } else {
          // Legacy snapshots predate localized Reveal hashing. Preserve their previous
          // behavior by ignoring newly synchronized localization metadata.
          capturedAutomaticReveal = await buildAutomaticTargetReveal({ ...capturedTarget, sourceMetadata: {} }, snapshot.sessionLanguage);
        }
      }
      const capturedMonitorProvider = snapshot.monitor ? providerConfigs.find((item) => item.id === snapshot.monitor?.providerConfigId) : undefined;
      const capturedMonitorModel = snapshot.monitor ? allModels.find((item) => item.providerConfigId === snapshot.monitor?.providerConfigId && item.modelId === snapshot.monitor?.modelId && item.route === snapshot.monitor?.modelRoute) : undefined;
      if (snapshot.monitor && (!capturedMonitorProvider?.enabled || !capturedMonitorModel || capturedMonitorModel.provider !== snapshot.monitor.provider)) throw new Error(copy.postRevealRouteUnavailable);
      if (snapshot.monitor && capturedMonitorProvider) await assertCapturedMonitorConnection(snapshot.monitor, capturedMonitorProvider);
      const events = resume ? await repository.listSessionEvents(session.id) : [];
      if (resume && !isRecoverableProviderInterruption(session, events, snapshot)) throw new Error(settings.interfaceLanguage === "pl" ? "Ta sesja nie została przerwana przez odzyskiwalny błąd providera." : "This session was not interrupted by a recoverable provider error.");
      if (resume && !await prepareViewerSessionResume({ repository, sessionId: session.id, language: settings.interfaceLanguage, signal: controller.signal,
        confirm: decision => dialogs.confirm({ ...decision, severity: "warning" }) })) return;
      const monitorRuns = snapshot.monitor ? await repository.listMonitorRuns(workspace.id) : [];
      const monitorRun = monitorRuns.find((item) => item.sessionId === session.id);
      const replay = resume ? await createSessionReplay({ repository, session, events, ...(monitorRun ? { monitorRun } : {}) }) : null;
      const runRepository = replay?.repository ?? repository;
      const runChat = replay?.chat;
      const viewerPrompt = snapshot.rvSystemPrompt ? { id: snapshot.rvSystemPrompt.id, version: snapshot.rvSystemPrompt.version, content: snapshot.rvSystemPrompt.fullContent, contentSha256: snapshot.rvSystemPrompt.contentSha256, ...(snapshot.rvSystemPrompt.baseVocabularyEnabled === false ? { baseVocabularyEnabled: false as const } : {}), ...(snapshot.rvSystemPrompt.fieldGuide ? { fieldGuide: snapshot.rvSystemPrompt.fieldGuide } : {}) } : undefined;
      const capturedSpecialTask: SpecialTaskInput | undefined = snapshot.specialTask ? { selectedOptions: snapshot.specialTask.selectedOptions as SpecialTaskOption[], ...(snapshot.specialTask.customText ? { customText: snapshot.specialTask.customText } : {}) } : undefined;
      const monitor = snapshot.monitor && capturedMonitorProvider && capturedMonitorModel ? {
        providerConfig: capturedMonitorProvider,
        model: capturedMonitorModel,
        ...(resume ? { effectivePrompt: snapshot.monitor.effectivePrompt } : { editablePrompt: localizedMonitorEditablePrompt(profile.defaultMonitorSystemPrompt, snapshot.sessionLanguage) }),
        ...(snapshot.monitor.selectionProfileId ? { selectionProfileId: snapshot.monitor.selectionProfileId, selectionProfileName: snapshot.monitor.selectionProfileName } : {}),
      } : undefined;
      setSessionLanguage(snapshot.sessionLanguage);
      setRunType(snapshot.monitor ? "monitor" : "automatic");
      setActiveTargetId(snapshot.targetId ?? null);
      setProgress({ sessionId: session.id, sessionCode: session.sessionCode, state: "BlindRunning", transcript: session.preRevealTranscript });

      let result;
      if (snapshot.protocol.id === "rv-lite") {
        setProtocol("lite");
        const variant = snapshot.protocol.variant ?? "extended";
        setLiteVariant(variant);
        const resource = getRvLite(snapshot.sessionLanguage, variant, snapshot.protocol.contentSha256);
        if (resource.contentSha256 !== snapshot.protocol.contentSha256) throw new Error("The captured RV Lite protocol version is unavailable.");
        result = await runAutomaticRvLiteSession({ repository: runRepository, workspaceId: workspace.id, profileId: profile.id, profileName: snapshot.identities?.aiIsBeDisplayName, humanIsBeDisplayName: snapshot.identities?.humanIsBeDisplayName, providerConfig, model: viewerModel, protocol: resource, ...capturedCode.restartOptions, sessionLanguage: snapshot.sessionLanguage, requestedSettings: snapshot.generationSettings.requested, sessionFocus: snapshot.sessionFocus, ...(snapshot.viewerNotes ? { viewerNotes: snapshot.viewerNotes } : {}), ...(viewerPrompt ? { rvSystemPrompt: viewerPrompt } : {}), ...(capturedSpecialTask ? { specialTask: capturedSpecialTask } : {}), ...(capturedTarget ? { automaticTarget: capturedTarget } : {}), ...(capturedAutomaticReveal ? { capturedAutomaticReveal } : {}), ...(resume ? { resumeSession: session, ...(snapshot.continuationRoute ? { resumeContinuationRoute: snapshot.continuationRoute } : {}) } : {}), ...(runChat ? { chat: runChat } : {}), signal: controller.signal, maxRetries: settings.maxRetries, requestTimeoutMs: settings.requestTimeoutMs, sessionCodePrefix: settings.sessionCodePrefix, streamWorkflowContext: "rv_session", onStreamPreview: setStreamPreview, onProgress: setProgress });
      } else if (snapshot.protocol.id === "telepathic-protocol") {
        setProtocol("telepathic");
        const resource = getTelepathicProtocol(snapshot.sessionLanguage);
        if (resource.contentSha256 !== snapshot.protocol.contentSha256) throw new Error("The captured Telepathic Protocol version is unavailable.");
        const questionMode = snapshot.telepathic?.step8QuestionMode ?? "predefined";
        setTelepathicQuestionMode(questionMode);
        result = await runAutomaticTelepathicSession({ repository: runRepository, workspaceId: workspace.id, profileId: profile.id, aiIsBeDisplayName: snapshot.identities?.aiIsBeDisplayName, humanIsBeDisplayName: snapshot.identities?.humanIsBeDisplayName, providerConfig, model: viewerModel, protocol: resource, ...capturedCode.restartOptions, sessionLanguage: snapshot.sessionLanguage, requestedSettings: snapshot.generationSettings.requested, viewerNotes: snapshot.viewerNotes, step8Questions: { mode: questionMode, questions: snapshot.telepathic?.predefinedQuestions ?? [] }, ...(viewerPrompt ? { rvSystemPrompt: viewerPrompt } : {}), ...(capturedTarget ? { automaticTarget: capturedTarget } : {}), ...(monitor ? { monitor } : {}), ...(resume ? { resumeSession: session, ...(snapshot.continuationRoute ? { resumeContinuationRoute: snapshot.continuationRoute } : {}) } : {}), ...(runChat ? { chat: runChat } : {}), signal: controller.signal, maxRetries: settings.maxRetries, requestTimeoutMs: settings.requestTimeoutMs, sessionCodePrefix: settings.sessionCodePrefix, streamWorkflowContext: "rv_session", onStreamPreview: setStreamPreview, onProgress: setProgress, ...(questionMode === "manual" && !snapshot.monitor ? { onManualQuestionStage: setManualQuestionHandle } : {}) });
      } else if (snapshot.protocol.id === "full-rcp") {
        setProtocol("rcp");
        const current = getFullRcp(snapshot.sessionLanguage);
        const resource: ProtocolResource = { ...current, content: snapshot.protocol.fullContent, contentSha256: snapshot.protocol.contentSha256 };
        result = await runAutomaticRcpSession({ svgSketches:snapshot.svgSketches, repository: runRepository, workspaceId: workspace.id, profileId: profile.id, providerConfig, model: viewerModel, protocol: resource, ...capturedCode.restartOptions, sessionLanguage: snapshot.sessionLanguage, requestedSettings: snapshot.generationSettings.requested, sessionFocus: snapshot.sessionFocus, viewerNotes: snapshot.viewerNotes, aiIsBeDisplayName: snapshot.identities?.aiIsBeDisplayName, humanIsBeDisplayName: snapshot.identities?.humanIsBeDisplayName, ...(viewerPrompt ? { rvSystemPrompt: viewerPrompt } : {}), ...(capturedSpecialTask ? { specialTask: capturedSpecialTask } : {}), ...(capturedTarget ? { automaticTarget: capturedTarget } : {}), ...(capturedAutomaticReveal ? { capturedAutomaticReveal } : {}), ...(monitor ? { monitor } : {}), ...(resume ? { resumeSession: session, ...(snapshot.continuationRoute ? { resumeContinuationRoute: snapshot.continuationRoute } : {}) } : {}), ...(runChat ? { chat: runChat } : {}), signal: controller.signal, maxRetries: settings.maxRetries, requestTimeoutMs: settings.requestTimeoutMs, sessionCodePrefix: settings.sessionCodePrefix, streamWorkflowContext: "rv_session", onStreamPreview: setStreamPreview, onProgress: setProgress });
      } else {
        setProtocol("custom");
        const saved = JSON.parse(snapshot.protocol.fullContent) as { systemPrompt?: string; steps: string[] };
        const resource: CustomProtocolVersion = { protocolId: snapshot.protocol.id, versionId: `captured:${snapshot.protocol.id}:${snapshot.protocol.version}`, displayName: snapshot.protocol.id, version: snapshot.protocol.version, language: snapshot.sessionLanguage, ...(saved.systemPrompt ? { systemPrompt: saved.systemPrompt } : {}), steps: saved.steps, contentHash: snapshot.protocol.contentSha256, createdAt: snapshot.createdAt };
        result = await runAutomaticCustomSession({ repository: runRepository, workspaceId: workspace.id, profileId: profile.id, aiIsBeDisplayName: snapshot.identities?.aiIsBeDisplayName, humanIsBeDisplayName: snapshot.identities?.humanIsBeDisplayName, providerConfig, model: viewerModel, protocol: resource, sessionLanguage: snapshot.sessionLanguage, requestedSettings: snapshot.generationSettings.requested, sessionFocus: snapshot.sessionFocus, viewerNotes: snapshot.viewerNotes, ...(viewerPrompt ? { rvSystemPrompt: viewerPrompt } : {}), ...(capturedTarget ? { automaticTarget: capturedTarget } : {}), ...(capturedAutomaticReveal ? { capturedAutomaticReveal } : {}), ...(resume ? { resumeSession: session, ...(snapshot.continuationRoute ? { resumeContinuationRoute: snapshot.continuationRoute } : {}) } : {}), ...(runChat ? { chat: runChat } : {}), signal: controller.signal, maxRetries: settings.maxRetries, requestTimeoutMs: settings.requestTimeoutMs, sessionCodePrefix: settings.sessionCodePrefix, streamWorkflowContext: "rv_session", onStreamPreview: setStreamPreview, onProgress: setProgress });
      }
      await finishRevealedSession(result);
    } catch (cause) {
      setRunError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      endAutomatic();
      runGuardRef.current.release();
      setSessionRunning(false);
      onBusyChange?.(false);
      setManualQuestionHandle(null);
      abortRef.current = null;
      setStopping(false);
      try { setRecentSessions((await repository.listRvSessions(workspace.id)).filter((item) => !item.researchProjectId)); }
      catch (cause) { setRunError(cause instanceof Error ? cause.message : String(cause)); }
    }
  };

  const archiveStoredSession = async (session: RvSession) => {
    if (!repository) return;
    const pl = settings.interfaceLanguage === "pl";
    const confirmed = await dialogs.confirm({
      title: pl ? "Archiwizować sesję RV?" : "Archive RV Session?",
      description: pl
        ? "Cały pakiet sesji pozostanie w lokalnej bazie i będzie można go przywrócić w Settings → Archive and recovery."
        : "The complete session package remains in the local database and can be restored from Settings → Archive and recovery.",
      details: [session.sessionCode, session.state],
      confirmLabel: pl ? "Archiwizuj" : "Archive",
      cancelLabel: copy.cancel,
      severity: "warning",
    });
    if (!confirmed) return;
    setRunError(null);
    try {
      await withWorkflow(repository,{profileId:session.profileId,entity:{kind:"profile",id:session.profileId},terminal:true},owned=>owned.archiveRvSession(session.id));
      if (progress?.sessionId === session.id) { setProgress(null); setStreamPreview(null); setPostRevealTranscript(""); setAcceptedRevealText(""); setAcceptedRevealArtifacts([]); }
      setRecentSessions((await repository.listRvSessions(workspace.id)).filter((item) => !item.researchProjectId));
    } catch (cause) { setRunError(cause instanceof Error ? cause.message : String(cause)); }
  };

  const preserveInterrupted = async (session: RvSession) => {
    if (!repository) return;
    await withRvWorkflow(repository,session.id,undefined,owned=>owned.updateRvSessionState(session.id, "Interrupted", "RECOVERY: incomplete blind run preserved after restart"));
    setRecentSessions((await repository.listRvSessions(workspace.id)).filter((item) => !item.researchProjectId));
  };

  const completeWithoutEvaluation = async () => {
    if (!repository || !progress?.sessionId) return;
    await withRvWorkflow(repository,progress.sessionId,undefined,owned=>owned.updateRvSessionState(progress.sessionId, "Completed"));
    setProgress((current) => current ? { ...current, state: "Completed" } : current);
    setRecentSessions((await repository.listRvSessions(workspace.id)).filter((session) => !session.researchProjectId));
  };

  const saveCurrentSession = async (id:string, thinking:boolean, format?:"svg"|"png") => {
    if (!repository || !id || sessionExportBusy) return;
    const destination = await chooseDirectory(copy.chooseSessionExportFolder);
    if (!destination) return;
    setSessionExportBusy(true);
    setRunError(null);
    setSessionExportPath(null);
    try {
      setSessionExportPath({id, path:await exportSessionRecord(repository, workspace.id, id, resolvedLanguage, destination, new Date(), thinking, format)});
    } catch (cause) {
      setRunError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSessionExportBusy(false);
    }
  };

  const refreshPostRevealRecovery = async (session: RvSession) => {
    if (!repository) return;
    const fresh = await repository.getRvSession(session.id);
    const snapshot = await repository.getSessionSnapshot(session.id);
    if (!fresh || !snapshot) return;
    const viewerComplete = Boolean(findCompletedAutomaticViewerReviewRecord(fresh.postRevealTranscript, snapshot.sessionLanguage));
    const monitorComplete = parsePostRevealTranscript(fresh.postRevealTranscript).some((turn) => turn.role === "monitor");
    const recovery = await getPostRevealReviewRecoveryState(repository, session.id, { viewer: viewerComplete, monitor: monitorComplete });
    setPostRevealRecoveries((current) => {
      const next = { ...current };
      if (recovery.completed) delete next[session.id]; else next[session.id] = recovery;
      return next;
    });
  };

  const resumePostRevealReview = async (session: RvSession) => {
    if (!repository || postRevealBusyGuardRef.current) return;
    if(endedSessions[session.id] || ownership.unavailable || endingSession)return;
    if (sessionRunning || batchRunning || !runGuardRef.current.tryAcquire()) return;
    postRevealBusyGuardRef.current = true;
    const controller = new AbortController();
    const endAutomatic = beginAutomaticRun(controller.signal);
    abortRef.current = controller;
    setStopping(false);
    setHistoryReview({ id: session.id, sessionCode: session.sessionCode });
    setPostRevealBusy(true);
    onBusyChange?.(true);
    setRunError(null);
    try {
      await automaticReview(session.id, false);
      const sessions = (await repository.listRvSessions(workspace.id)).filter((item) => !item.researchProjectId);
      setRecentSessions(sessions);
      await refreshPostRevealRecovery(sessions.find((item) => item.id === session.id) ?? session);
    } catch (cause) {
      setRunError(cause instanceof Error ? cause.message : String(cause));
      await refreshPostRevealRecovery(session).catch(() => undefined);
    } finally {
      endAutomatic();
      postRevealBusyGuardRef.current = false;
      if (abortRef.current === controller) abortRef.current = null;
      setStopping(false);
      setHistoryReview(null);
      runGuardRef.current.release();
      setPostRevealBusy(false);
      onBusyChange?.(false);
    }
  };

  const resolvePostRevealUncertain = async (session: RvSession, recovery: PostRevealReviewRecoveryState) => {
    if (!repository || ownership.unavailable || endedSessions[session.id] || endingSessionRef.current || postRevealBusyGuardRef.current || !recovery.nextStage) return;
    postRevealBusyGuardRef.current = true;
    setPostRevealBusy(true);
    onBusyChange?.(true);
    setRunError(null);
    try {
      await resolveUncertainPostRevealReviewStage({ repository, sessionId: session.id, stage: recovery.nextStage });
      await refreshPostRevealRecovery(session);
    } catch (cause) {
      setRunError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      postRevealBusyGuardRef.current = false;
      setPostRevealBusy(false);
      onBusyChange?.(false);
    }
  };

  const discussPostReveal = async () => {
    if (!repository || !progress?.sessionId || !postRevealText.trim() || postRevealBusy) return;
    setPostRevealBusy(true);
    setRunError(null);
    try {
      const snapshot = await repository.getSessionSnapshot(progress.sessionId);
      if (!snapshot) throw new Error(copy.postRevealRouteUnavailable);
      const providerConfig = providerConfigs.find((item) => item.id === snapshot.providerConfigId);
      if (!providerConfig) throw new Error(copy.postRevealRouteUnavailable);
      const cached = allModels.find((item) => item.providerConfigId === snapshot.providerConfigId && item.modelId === snapshot.modelId);
      const viewerModel: ProviderModel = cached ?? {
        providerConfigId: snapshot.providerConfigId,
        provider: snapshot.provider,
        modelId: snapshot.modelId,
        displayName: snapshot.modelId,
        route: snapshot.modelRoute,
        capabilities: parseModelCapabilitiesSnapshot(snapshot.capabilitySnapshot),
        pricing: {},
        recommended: false,
        rawMetadata: {},
        refreshedAt: snapshot.capabilityCapturedAt,
      };
      const result = await sendPostRevealTurn({ repository, sessionId: progress.sessionId, existingTranscript: postRevealTranscript, providerConfig, model: viewerModel, content: postRevealText, timeoutMs: settings.requestTimeoutMs, maxRetries: settings.maxRetries, streamWorkflowContext: "rv_session" });
      setPostRevealTranscript(result.transcript);
      setPostRevealText("");
      setRecentSessions((await repository.listRvSessions(workspace.id)).filter((session) => !session.researchProjectId));
    } catch (cause) {
      const sessions = await repository.listRvSessions(workspace.id).catch(() => []);
      const stored = sessions.find((session) => session.id === progress.sessionId);
      if (stored) setPostRevealTranscript(stored.postRevealTranscript);
      setRunError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPostRevealBusy(false);
    }
  };

  const askManualTelepathicQuestion = async () => {
    if (!manualQuestionHandle || !manualQuestionText.trim() || manualQuestionBusy) return;
    setManualQuestionBusy(true);
    setRunError(null);
    try {
      await manualQuestionHandle.ask(manualQuestionText.trim());
      setManualQuestionText("");
    } catch (cause) {
      setRunError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setManualQuestionBusy(false);
    }
  };

  const finishManualTelepathicQuestions = () => {
    if (!manualQuestionHandle || manualQuestionBusy) return;
    manualQuestionHandle.finish();
    setManualQuestionHandle(null);
  };

  const stopControl = running && <button className="stop-button" disabled={stopping} onClick={() => { setStopping(true); abortRef.current?.abort(new DOMException("Stopped by user", "AbortError")); }}><CircleStop size={17} />{stopping ? (settings.interfaceLanguage === "pl" ? "Zatrzymywanie…" : "Stopping…") : copy.stopSession}</button>;

  return (
    <section className={metadataOpen ? "session-layout metadata-open" : "session-layout metadata-closed"}>
      <div className="session-main panel">
        <PanelHeader title={copy.newAutomaticSession} icon={<Crosshair size={18} />} />
        {historyReview && <div className="live-session-head" role="status" data-session-id={historyReview.id}><div><strong>{historyReview.sessionCode}</strong><small>{settings.interfaceLanguage === "pl" ? "Automatyczna opinia po Revealu" : "Automatic post-Reveal review"}</small></div>{stopControl}</div>}
        {progress ? (
          <div className="live-session">
            <div className="live-session-head">
              <div><span className={`session-state ${progress.state.toLowerCase()}`}>{progress.state === "AwaitingReveal" ? "🔒" : progress.state === "Revealed" || progress.state === "Completed" ? "🔓" : "●"} {progress.state}</span><strong>{progress.sessionCode}</strong>{progress.phase && progress.state === "BlindRunning" && <small>{progress.passCount && <>{settings.interfaceLanguage === "pl" ? "Sesja" : "Session"} {progress.passIndex}/{progress.passCount} · </>}{copy.runningPhase} {progress.phase}/{progress.stepCount ?? activeStepCount}</small>}</div>
              {!historyReview && stopControl}
              {!running && !historyReview && !endedSessions[progress.sessionId] && postRevealRecoveries[progress.sessionId] && (()=>{const session=recentSessions.find(session=>session.id===progress.sessionId);const recovery=postRevealRecoveries[progress.sessionId];return session?<><button type="button" className="secondary-button" disabled={ownership.unavailable || endingSession!==null || postRevealBusy || recovery.requiresDecision} onClick={()=>void resumePostRevealReview(session)}>{settings.interfaceLanguage==="pl"?"Wznów opinię po Revealu":"Resume post-Reveal review"}</button>{recovery.requiresDecision && <button type="button" className="secondary-button" disabled={ownership.unavailable || postRevealBusy} onClick={()=>void resolvePostRevealUncertain(session,recovery)}>{settings.interfaceLanguage==="pl"?"Oznacz próbę jako nieudaną":"Treat attempt as failed"}</button>}</>:null;})()}
              {!running && !historyReview && !endedSessions[progress.sessionId] && progress.state!=="Completed" && <button type="button" className="secondary-button" disabled={ownership.unavailable || endingSession!==null || postRevealBusy} onClick={()=>void endStoredSession(progress.sessionId)}>{settings.interfaceLanguage==="pl"?"Zakończ sesję":"End session"}</button>}
              {endedSessions[progress.sessionId] && <small>{settings.interfaceLanguage==="pl"?"Zakończona przez użytkownika":"Ended by user"}</small>}
            </div>
            {executionScope === "batch" && batchProgress && <div className="batch-progress-strip"><strong>{copy.batchProgress}</strong><span>{batchProgress.current} / {batchProgress.total}</span><small>{copy.completedSessions}: {batchProgress.completed}</small></div>}
            {progress.metrics && <div className="session-run-metrics"><span><small>{copy.apiCalls}</small><strong>{progress.metrics.requestCount}</strong></span>{progress.metrics.totalTokens !== undefined && <span><small>{copy.tokens}</small><strong>{Math.round(progress.metrics.totalTokens).toLocaleString()}</strong></span>}{progress.metrics.costUsd !== undefined && <span><small>{copy.cost}</small><strong>${progress.metrics.costUsd.toFixed(4)}</strong></span>}<span><small>{copy.elapsed}</small><strong>{formatDuration(progress.metrics.sessionDurationMs)}</strong></span></div>}
            <LiveBlindTranscript
              sessionId={progress.sessionId}
              events={liveBlindEvents?.sessionId === progress.sessionId ? liveBlindEvents.events : []}
              transcript={progress.transcript}
              preview={streamPreview}
              publishedStreamInvocationId={progress.publishedStreamInvocationId}
              pendingMonitorInstruction={progress.pendingMonitorInstruction}
              running={sessionRunning || batchRunning}
              interfaceLanguage={settings.interfaceLanguage}
              sessionLanguage={resolvedLanguage}
              waitLabel={progress.state === "Preflight" ? "Preflight" : `${copy.runningPhase} ${progress.phase ?? 1}`}
            />
            {progress.awaitingStep8Questions && manualQuestionHandle && <section className="telepathic-question-stage"><div><BrainCircuit size={18} /><span><strong>{settings.interfaceLanguage === "pl" ? "Krok 8 zakończony — pytania T9" : "Step 8 complete — T9 questions"}</strong><small>{settings.interfaceLanguage === "pl" ? `Zadane pytania: ${progress.telepathicQuestionCount ?? 0}. Możesz zadawać kolejne pojedynczo.` : `Questions asked: ${progress.telepathicQuestionCount ?? 0}. You may ask more, one at a time.`}</small></span></div><textarea rows={3} value={manualQuestionText} onChange={(event) => setManualQuestionText(event.target.value)} disabled={manualQuestionBusy} placeholder={settings.interfaceLanguage === "pl" ? "Wpisz pytanie do AI Viewera…" : "Enter a question for the AI Viewer…"} /><div className="telepathic-question-actions"><button className="secondary-button" disabled={!manualQuestionText.trim() || manualQuestionBusy} onClick={() => void askManualTelepathicQuestion()}>{manualQuestionBusy ? copy.sending : (settings.interfaceLanguage === "pl" ? "Zadaj pytanie" : "Ask question")}</button><button className="primary-button" disabled={manualQuestionBusy} onClick={finishManualTelepathicQuestions}>{settings.interfaceLanguage === "pl" ? "Zakończ Krok 8 i przejdź do Kroku 9" : "Finish Step 8 and continue to Step 9"}</button></div></section>}
            {progress.state === "AwaitingReveal" && !endedSessions[progress.sessionId] && <div className="reveal-box"><div><LockKeyhole size={18} /><span><strong>{copy.awaitingReveal}</strong><small>{copy.blindRunComplete}</small></span></div><textarea rows={5} value={revealText} onChange={(event) => setRevealText(event.target.value)} placeholder={copy.revealPlaceholder} /><div className="reveal-artifact-row"><label className="secondary-button reveal-file-button">{copy.revealFiles}<input type="file" multiple accept=".txt,.md,image/png,image/jpeg,image/webp,image/gif" disabled={artifactBusy} onChange={(event) => void attachRevealFiles(event.target.files)} /></label>{artifactBusy && <small>{copy.storingFile}</small>}{revealArtifacts.map((artifact) => <span className="reveal-artifact-chip" key={`${artifact.artifactId}-${artifact.originalFileName}`}>{artifact.mimeType.startsWith("image/") ? "▣" : "≡"} {artifact.originalFileName}</span>)}</div>{revealArtifacts.some((artifact) => artifact.mimeType.startsWith("image/")) && <small className="vision-guard-note">{copy.imageJudgeGuard}</small>}<button className="primary-button" disabled={ownership.unavailable || endingSession!==null || artifactBusy || (!revealText.trim() && !revealArtifacts.length)} onClick={() => void submitReveal()}>{copy.submitReveal}</button></div>}
            {(progress.state === "Revealed" || progress.state === "Completed") && <>
              <div className="reveal-success"><Check size={18} /><div><strong>🔓 {copy.revealAccepted}</strong><p>{copy.blindRunComplete}</p></div></div>
              {(acceptedRevealText || acceptedRevealArtifacts.length > 0) && <section className="accepted-reveal-panel"><small>{copy.targetReveal}</small>{acceptedRevealText && <SafeMarkdown content={acceptedRevealText} />}{acceptedRevealArtifacts.length > 0 && <div className="reveal-artifact-row">{acceptedRevealArtifacts.map((artifact) => <span className="reveal-artifact-chip" key={`${artifact.artifactId}-${artifact.sha256}`}>{artifact.mimeType.startsWith("image/") ? "▣" : "≡"} {artifact.originalFileName}</span>)}</div>}</section>}
              {(acceptedRevealText || acceptedRevealArtifacts.length > 0) && <div className="save-reveal-target"><input value={saveTargetTitle} onChange={(event) => setSaveTargetTitle(event.target.value)} placeholder={copy.targetName} disabled={targetSaved} /><button className="secondary-button" disabled={!saveTargetTitle.trim() || targetSaved} onClick={() => void saveExternalRevealTarget()}>{targetSaved ? copy.savedToTargets : copy.saveRevealTarget}</button></div>}
              {executionScope === "single" && <section className="post-reveal-discussion"><div className="post-reveal-head"><div><strong>{copy.postRevealDiscussion}</strong><p>{copy.postRevealEvidenceGuard}</p></div><span>POST-REVEAL</span></div><div className="post-reveal-review-action"><div><strong>{settings.interfaceLanguage === "pl" ? "Automatyczna opinia po Revealu" : "Automatic post-Reveal review"}</strong><small>{postRevealBusy ? (settings.interfaceLanguage === "pl" ? "Viewer analizuje sesję…" : "The Viewer is reviewing the session…") : (settings.interfaceLanguage === "pl" ? "Viewer, a przy sesji monitorowanej także Monitor, otrzymuje Reveal automatycznie." : "The Viewer, and the Monitor for a monitored run, receives the Reveal automatically.")}</small></div><span className={`status-chip ${postRevealBusy ? "next" : "ready"}`}>{postRevealBusy ? copy.sending : (settings.interfaceLanguage === "pl" ? "AUTOMATYCZNIE" : "AUTOMATIC")}</span></div>{postRevealTranscript && <div className="post-reveal-turns">{parsePostRevealTranscript(postRevealTranscript).map((turn, index) => <article className={turn.role} key={`${turn.role}-${index}`}><small>{turn.role === "user" ? (settings.interfaceLanguage === "pl" ? "Polecenie po Revealu" : "Post-Reveal instruction") : turn.role === "monitor" ? copy.aiMonitorReview : aiIsBeDisplayName(profile)}</small><ThinkingBlock id={"post:"+progress?.sessionId+":"+index} /><SafeMarkdown content={turn.content} /></article>)}</div>}<details className="post-reveal-conversation"><summary>{settings.interfaceLanguage === "pl" ? "Porozmawiaj z Viewerem o celu" : "Discuss the target with the Viewer"}</summary><p>{settings.interfaceLanguage === "pl" ? "Opcjonalna, dwustronna rozmowa po zakończonej sesji. Viewer może również zadawać pytania o Reveal." : "An optional two-way discussion after the completed session. The Viewer may also ask questions about the Reveal."}</p><div className="post-reveal-compose"><textarea rows={3} value={postRevealText} onChange={(event) => setPostRevealText(event.target.value)} placeholder={copy.postRevealPlaceholder} disabled={Boolean(endedSessions[progress.sessionId]) || ownership.unavailable || postRevealBusy} /><button className="secondary-button" disabled={Boolean(endedSessions[progress.sessionId]) || ownership.unavailable || !postRevealText.trim() || postRevealBusy} onClick={() => void discussPostReveal()}>{postRevealBusy ? copy.sending : copy.sendPostReveal}</button></div></details></section>}
              {executionScope === "single" && <JudgeEvaluation readOnly={Boolean(endedSessions[progress.sessionId]) || ownership.unavailable} copy={copy} repository={repository} sessionId={progress.sessionId} language={resolvedLanguage} models={allModels} providerConfigs={providerConfigs} profile={profile} defaultModelKey={resolveRoleDefault(profile, "judge", providerConfigs, allModels)} maxRetries={settings.maxRetries} timeoutMs={settings.requestTimeoutMs} onCompleted={() => { setProgress((current) => current ? { ...current, state: "Completed" } : current); void repository?.listRvSessions(workspace.id).then((sessions) => setRecentSessions(sessions.filter((session) => !session.researchProjectId))); }} />}
              {executionScope === "single" && progress.state === "Revealed" && !endedSessions[progress.sessionId] && <button disabled={ownership.unavailable || endingSession!==null || postRevealBusy} className="secondary-button save-only-button" onClick={() => void completeWithoutEvaluation()}>{copy.saveOnly}</button>}
              {executionScope === "single" && <div className="session-export-action"><ExportMenu key={progress.sessionId} pl={settings.interfaceLanguage==="pl"} label={sessionExportBusy ? copy.savingSession : copy.saveSession}
                disabled={!isTauriRuntime() || sessionExportBusy} save={(t,fmt)=>void saveCurrentSession(progress.sessionId,t,fmt)}
                rows={async()=>{if(!repository)return [];const item=(await repository.listRvSessions(workspace.id)).find(s=>s.id===progress.sessionId);return item?sessionThinkingRows(repository,item,resolvedLanguage):[];}}/>{sessionExportPath?.id===progress.sessionId && <div className="storage-success">{copy.sessionExported}: {sessionExportPath.path}</div>}</div>}
            </>}
            {progress.state === "Interrupted" && !endedSessions[progress.sessionId] && <><div className="provider-error"><CircleStop size={16} /><span><strong>{copy.interrupted}</strong>{recoverableSessions[progress.sessionId] ? <><small>{settings.interfaceLanguage === "pl" ? "Provider modelu nie zwrócił kompletnej odpowiedzi. Dotychczasowy przebieg został zapisany i można go kontynuować." : "The model provider did not return a complete response. The completed portion was saved and can be continued."}</small>{progress.stopReason && <details><summary>{settings.interfaceLanguage === "pl" ? "Szczegół techniczny" : "Technical detail"}</summary>{progress.stopReason}</details>}</> : progress.stopReason ? ` · ${progress.stopReason}` : ""}</span></div>{recoverableSessions[progress.sessionId] && (() => { const interruptedSession = recentSessions.find((item) => item.id === progress.sessionId); return interruptedSession ? <div className="session-resume-actions"><button className="primary-button" disabled={ownership.unavailable || endingSession!==null || sessionRunning || batchRunning || postRevealBusy} onClick={() => void runCapturedSession(interruptedSession, true)}>{settings.interfaceLanguage === "pl" ? "Kontynuuj sesję" : "Continue session"}</button><button className="secondary-button" disabled={ownership.unavailable || endingSession!==null || sessionRunning || batchRunning || postRevealBusy} onClick={() => void runCapturedSession(interruptedSession, false)}>{settings.interfaceLanguage === "pl" ? "Rozpocznij ponownie" : "Start again"}</button></div> : null; })()}</>}
            {executionScope === "batch" && batchResults.length > 0 && !batchRunning && <BatchEvaluation copy={copy} repository={repository} sessions={batchResults} language={resolvedLanguage} models={allModels} providerConfigs={providerConfigs} profile={profile} defaultModelKey={resolveRoleDefault(profile, "judge", providerConfigs, allModels)} maxRetries={settings.maxRetries} timeoutMs={settings.requestTimeoutMs} onCompleted={() => void repository?.listRvSessions(workspace.id).then((sessions) => setRecentSessions(sessions.filter((session) => !session.researchProjectId)))} />}
            {!running && <button className="secondary-button new-session-button" onClick={() => { setProgress(null); setStreamPreview(null); setRunError(null); setActiveTargetId(null); setAcceptedRevealText(""); setAcceptedRevealArtifacts([]); setPostRevealTranscript(""); setPostRevealText(""); setSessionExportPath(null); setBatchResults([]); setBatchProgress(null); }}>{copy.newAutomaticSession}</button>}
          </div>
        ) : <>
        <ConfigBlock label={copy.sessionScope}>
          <div className="choice-grid two">
            <Choice active={executionScope === "single"} onClick={() => setExecutionScope("single")} icon={<Crosshair size={18} />} title={copy.singleSession} />
            <Choice active={executionScope === "batch"} onClick={() => { setExecutionScope("batch"); setRevealSource("automatic"); }} icon={<Database size={18} />} title={copy.ordinaryBatch} />
          </div>
        </ConfigBlock>
        <ConfigBlock label={copy.runType}>
          <div className="choice-grid two">
            <Choice active={runType === "automatic"} onClick={() => setRunType("automatic")} icon={<Waves size={18} />} title={copy.automatic} />
            <Choice disabled={!canSelectMonitor(protocol)} active={runType === "monitor"} onClick={() => setRunType("monitor")} icon={<BrainCircuit size={18} />} title={copy.automaticMonitor} />
          </div>
          {!canSelectMonitor(protocol) && <small className="mode-compatibility-note">{copy.rvLiteUnavailable}</small>}
        </ConfigBlock>
        <ConfigBlock label="Viewer Notes">
          <label className="viewer-notes-toggle" title={settings.interfaceLanguage === "pl" ? "Dołącz aktywne Viewer Notes tej tożsamości jako pomocniczą pamięć proceduralną. Zwykłe RV Sessions nigdy ich nie aktualizują; nowe wersje powstają wyłącznie podczas Training." : "Attach this identity's active Viewer Notes as auxiliary procedural memory. Ordinary RV Sessions never update them; new versions are created only during Training."}>
            <span><strong>{settings.interfaceLanguage === "pl" ? "Użyj Viewer Notes" : "Use Viewer Notes"}</strong><small>{settings.interfaceLanguage === "pl" ? "Domyślnie włączone · sesje RV używają notatek tylko do odczytu" : "Enabled by default · RV sessions use the notes read-only"}</small></span>
            <input type="checkbox" checked={viewerNotesEnabled} onChange={(event) => setViewerNotesEnabled(event.target.checked)} />
          </label>
        </ConfigBlock>
        {runType === "monitor" && <ConfigBlock label={copy.monitorModel}>
          <div className="monitor-model-config">
            <ModelRouteSelect
              role="monitor" profile={profile} providers={providerConfigs.filter(item => item.enabled)} models={allModels}
              value={monitorSelectionValue} emptyLabel={copy.selectModel} className="monitor-route-select"
              profileGroupLabel={settings.interfaceLanguage === "pl" ? "Profile" : "Profiles"}
              modelGroupLabel={settings.interfaceLanguage === "pl" ? "Modele" : "Models"}
              monitorProfiles={activeMonitorProfiles.map((candidate) => {
                const route = resolveMonitorProfileRoute(candidate, providerConfigs, allModels);
                return {
                  id: candidate.id,
                  label: `${candidate.name} · ${route.model && route.providerConfig ? `${route.providerConfig.label} · ${route.model.displayName}` : settings.interfaceLanguage === "pl" ? "niedostępny lub niejednoznaczny model" : "unavailable or ambiguous model"}`,
                  disabled: !route.model,
                };
              })}
              onChange={(value) => {
                if (value.startsWith("profile:")) { setMonitorProfileId(value.slice(8)); setMonitorModelKey(""); }
                else { setMonitorProfileId(""); setMonitorModelKey(value.startsWith("model:") ? value.slice(6) : ""); }
              }}
            />
            {monitorProfileId && !monitorModel && <small role="alert">{settings.interfaceLanguage === "pl" ? "Wybrany profil nie ma jednej dostępnej trasy modelu. Popraw jego połączenie lub wybierz inny profil." : "The selected profile has no single available model route. Correct its connection or select another profile."}</small>}
            <small>{copy.monitorGuard}</small>
          </div>
        </ConfigBlock>}
        <ConfigBlock label={copy.protocol}>
          <div className="choice-grid three">
            <Choice active={protocol === "rcp"} onClick={() => setProtocol("rcp")} icon={<FileCheck2 size={18} />} title={copy.fullRcp} meta="v1.5a" />
            <Choice disabled={!canSelectProtocol(runType, "lite")} active={protocol === "lite"} onClick={() => setProtocol("lite")} icon={<Sparkles size={18} />} title={copy.rvLite} meta="v1.1.0" />
            <Choice disabled={!canSelectProtocol(runType, "telepathic")} active={protocol === "telepathic"} onClick={() => setProtocol("telepathic")} icon={<BrainCircuit size={18} />} title={settings.interfaceLanguage === "pl" ? "Protokół Telepatyczny" : "Telepathic Protocol"} meta="v1.1" />
            <Choice disabled={!canSelectProtocol(runType, "custom")} active={protocol === "custom"} onClick={() => setProtocol("custom")} icon={<Settings2 size={18} />} title={copy.customProtocol} meta={customProtocols.length ? `${customProtocols.length}` : undefined} />
          </div>
          {runType === "monitor" && protocol !== "telepathic" && protocol !== "rcp" && <small className="mode-compatibility-note">{copy.rvLiteUnavailable}</small>}
        </ConfigBlock>
        {protocol === "lite" && <ConfigBlock label={settings.interfaceLanguage === "pl" ? "Wariant RV Lite" : "RV Lite variant"}><div className="choice-grid two"><Choice active={liteVariant === "core"} onClick={() => setLiteVariant("core")} icon={<FileCheck2 size={18} />} title="Core" meta={settings.interfaceLanguage === "pl" ? "4 podstawowe kroki" : "4 core steps"} /><Choice active={liteVariant === "extended"} onClick={() => setLiteVariant("extended")} icon={<Sparkles size={18} />} title="Extended" meta={settings.interfaceLanguage === "pl" ? "4 kroki + pogłębianie po kroku 3" : "4 steps + deepening after Step 3"} /></div></ConfigBlock>}
        {protocol === "telepathic" && <ConfigBlock label={settings.interfaceLanguage === "pl" ? "Pytania po Kroku 8 (T9)" : "Questions after Step 8 (T9)"}><div className="choice-grid two">{runType === "automatic" && executionScope === "single" && <Choice active={telepathicQuestionMode === "manual"} onClick={() => setTelepathicQuestionMode("manual")} icon={<MessageCircle size={18} />} title={settings.interfaceLanguage === "pl" ? "Zatrzymaj i pytaj ręcznie" : "Pause for manual questions"} />}{runType === "monitor" && <Choice active={telepathicQuestionMode === "monitor"} onClick={() => setTelepathicQuestionMode("monitor")} icon={<BrainCircuit size={18} />} title={settings.interfaceLanguage === "pl" ? "AI Monitor wybiera pytania" : "AI Monitor chooses questions"} />}<Choice active={telepathicQuestionMode === "predefined"} onClick={() => setTelepathicQuestionMode("predefined")} icon={<FileCheck2 size={18} />} title={settings.interfaceLanguage === "pl" ? "Pytania wpisane przed sesją" : "Pre-entered questions"} /></div>{telepathicQuestionMode === "predefined" && <label className="telepathic-predefined-questions"><span>{settings.interfaceLanguage === "pl" ? "Jedno pytanie w każdym wierszu" : "One question per line"}</span><textarea rows={5} value={telepathicQuestionsText} onChange={(event) => setTelepathicQuestionsText(event.target.value)} placeholder={settings.interfaceLanguage === "pl" ? "Co jest najważniejszą intencją podmiotu?\nJak podmiot postrzega najbliższe otoczenie?" : "What is the subject's most important intention?\nHow does the subject perceive the immediate surroundings?"} /><small>{runType === "monitor" ? (settings.interfaceLanguage === "pl" ? `${Math.min(telepathicQuestions.length, 5)}/5 pytań Monitora` : `${Math.min(telepathicQuestions.length, 5)}/5 Monitor questions`) : (settings.interfaceLanguage === "pl" ? `${telepathicQuestions.length} pytań` : `${telepathicQuestions.length} questions`)}</small></label>}<small>{settings.interfaceLanguage === "pl" ? "Zadania specjalne są wyłączone dla Protokołu Telepatycznego. Po Krokach 3, 4 i 5 kontroler wykona dodatkowe obowiązkowe pogłębienie." : "Special Tasks are disabled for the Telepathic Protocol. The controller performs an additional mandatory deepening after Steps 3, 4, and 5."}</small></ConfigBlock>}
        {runType === "automatic" && protocol !== "telepathic" && <SessionFocusControls value={sessionFocus} onChange={setSessionFocus} language={settings.interfaceLanguage} disabled={ownership.unavailable || endingSession!==null || sessionRunning || batchRunning || postRevealBusy} />}
        {(protocol === "rcp" || protocol === "lite") && <details className="special-task-disclosure"><summary><span><strong>{settings.interfaceLanguage === "pl" ? "Zadanie specjalne — opcjonalne" : "Special task — optional"}</strong><small>{specialTaskOptions.length || specialTaskText.trim() ? (settings.interfaceLanguage === "pl" ? "Skonfigurowano" : "Configured") : (settings.interfaceLanguage === "pl" ? "Rozwiń, aby ustawić" : "Expand to configure")}</small></span><ChevronRight size={15} /></summary><div className="special-task-builder"><p>{protocol === "rcp" ? (settings.interfaceLanguage === "pl" ? "Zadanie zostanie przekazane bezpośrednio po Fazie 4." : "The task is supplied immediately after Phase 4.") : (settings.interfaceLanguage === "pl" ? "Zadanie zostanie przekazane bezpośrednio po kroku 3." : "The task is supplied immediately after Step 3.")}</p><p>{settings.interfaceLanguage === "pl" ? "Służy do neutralnego skierowania Viewera lub Monitora ku konkretnej osobie, istocie, strukturze, obiektowi, aktywności albo zdarzeniu będącemu częścią celu. Po sesji Target Reveal musi jasno wyjaśnić, co oznaczało każde użyte oznaczenie, np. Subject A lub Object A, aby Viewer mógł porównać dane z celem." : "It neutrally directs the Viewer or Monitor toward a specific subject, structure, object, activity, or event that is part of the target. After the session, the Target Reveal must clearly explain every label used, such as Subject A or Object A, so the Viewer can compare the data with the target."}</p><div>{SPECIAL_TASK_OPTIONS.map((option) => <label key={option}><input type="checkbox" checked={specialTaskOptions.includes(option)} onChange={(event) => setSpecialTaskOptions((current) => event.target.checked ? [...current, option] : current.filter((item) => item !== option))} /><span>{specialTaskOptionLabel(option, settings.interfaceLanguage)}</span></label>)}</div><textarea rows={3} value={specialTaskText} onChange={(event) => setSpecialTaskText(event.target.value)} placeholder={settings.interfaceLanguage === "pl" ? "Lub wpisz własne neutralne zadanie…" : "Or enter a custom neutral task…"} />{specialTaskUsesMappedLabels(specialTask) && <small className="special-task-warning"><ShieldCheck size={13} />{settings.interfaceLanguage === "pl" ? "W Target Reveal opisz jednoznacznie, czym są użyte oznaczenia Subject/Structure/Object A–C." : "The Target Reveal must clearly define every Subject/Structure/Object A–C label used here."}</small>}</div></details>}
        {protocol === "custom" && <ConfigBlock label={copy.customProtocolSelect}>
          <div className="custom-protocol-select"><select value={customProtocolVersionId} onChange={(event) => setCustomProtocolVersionId(event.target.value)}><option value="">{copy.noCustomProtocols}</option>{customProtocols.map((item) => <option key={item.versionId} value={item.versionId}>{item.displayName} · {item.version}</option>)}</select><div className="custom-protocol-buttons"><button className="secondary-button" onClick={() => { setCustomBuilderNew(true); setCustomBuilderOpen(true); }}><Plus size={15} />{copy.newCustomProtocol}</button>{selectedCustomProtocol && <button className="secondary-button" onClick={() => { setCustomBuilderNew(false); setCustomBuilderOpen(true); }}>{copy.editCustomProtocol}</button>}</div><small>{copy.customMonitorNote}</small></div>
        </ConfigBlock>}
        <ConfigBlock label={copy.providerConnection}>
          <div className="route-summary">{activeProvider ? <><KeyRound size={16} /><span><strong>{activeProvider.label}</strong><small>{activeProvider.credentialHint ?? "••••••••"}</small></span></> : <><KeyRound size={16} /><span><strong>{viewerRouteStatus === "configuration_missing" ? copy.credentialPending : copy.viewerRouteSelect}</strong></span></>}</div>
        </ConfigBlock>
        <ConfigBlock label={copy.viewerModel}>
          <select aria-label={copy.viewerRouteSelect} value={viewerIdentityId} onChange={(event) => setViewerIdentityId(event.target.value)} disabled={!viewerRouteReady || !viewerIdentities.length}>
            <option value="">{copy.viewerRouteSelect}</option>
            {viewerIdentities.map((item) => <option key={item.identity.id} value={item.identity.id}>{viewerIdentityLabel(item, settings.interfaceLanguage)}</option>)}
          </select>
        <ViewerRouteNotice copy={copy} status={viewerRouteStatus} onRetry={retryViewerRoute} disabled={sessionRunning || batchRunning} />
        </ConfigBlock>
        {selectedModel && <ConfigBlock label="Generation">
          <div className="generation-grid">
            <label><span>{copy.reasoning}</span><select value={reasoning} onChange={(event) => { const next = event.target.value as "" | ReasoningEffort; setReasoning(next); if (customReasoningActive && next) setCustomReasoningMode("default"); setReasoningSelectionSource("session"); }} disabled={customReasoningSuppressesEffort}><option value="">{copy.providerDefault}</option>{reasoningOptions(selectedModel.capabilities.reasoning).map((option) => <option key={option.value} value={option.value}>{reasoningOptionLabel(copy, option)}</option>)}</select><small>{reasoningSelectionLead(copy, selectedModel, { customReasoningMode, reasoningEffort: reasoning, source: reasoningSelectionSource })}</small><small>{reasoningCapabilityLead(copy, selectedModel)}</small></label>
            {customReasoningActive && <label><span>{copy.customReasoningSwitch}</span><select value={customReasoningMode} onChange={(event) => { const next = event.target.value as CustomReasoningMode; setCustomReasoningMode(next); if (next === "on" || next === "off") setReasoning(""); setReasoningSelectionSource("session"); }}><option value="default">{copy.customReasoningDefault}</option><option value="on">{copy.customReasoningOn}</option><option value="off">{copy.customReasoningOff}</option></select><small>{copy.customReasoningLead}</small>{customReasoningMode !== "default" && <small>{copy.reasoningSentLead}</small>}</label>}
            <label><span>{copy.temperature}</span><input type="number" step="0.1" value={temperature} onChange={(event) => setTemperature(event.target.value)} placeholder={copy.providerDefault} disabled={!selectedModel.capabilities.temperature.supported && !customManualTemperature} min={customManualTemperature ? undefined : selectedModel.capabilities.temperature.min} max={customManualTemperature ? undefined : selectedModel.capabilities.temperature.max} /></label>
          </div>
        </ConfigBlock>}
        <ConfigBlock label={copy.sessionLanguage}>
          <select className="session-language-select" value={sessionLanguage} onChange={(event) => setSessionLanguage(event.target.value as SessionLanguageSetting)}>
            <option value="same">{copy.sameAsInterface}</option>
            <option value="pl">Polski</option>
            <option value="en">English</option>
          </select>
        </ConfigBlock>
        {executionScope === "single" ? <><ConfigBlock label={copy.targetSource}>
          <div className="choice-grid two">
            <Choice active={revealSource === "automatic"} onClick={() => setRevealSource("automatic")} icon={<Crosshair size={18} />} title={copy.automaticTarget} meta={eligibleTargets.length ? `${eligibleTargets.length}` : undefined} />
            <Choice active={revealSource === "external"} onClick={() => setRevealSource("external")} icon={<LockKeyhole size={18} />} title={copy.externalBlind} />
          </div>
          <small className="target-source-explanation">{revealSource === "automatic" ? copy.automaticTargetLead : copy.externalBlindLead}</small>
        </ConfigBlock>
        {revealSource === "automatic" && <ConfigBlock label={copy.selectTarget}>
          {eligibleTargets.length ? <select className="session-language-select" value={selectedTargetId} onChange={(event) => setSelectedTargetId(event.target.value)}><option value="__random__">🎲 {copy.randomTarget}</option>{eligibleTargets.map((target) => <option key={target.id} value={target.id}>{usedIds?.has(target.id) ? "🟢 " : ""}{copy.myTargets} · {localizedTargetTitle(target, resolvedLanguage)}</option>)}</select> : <div className="route-summary target-empty-warning"><Crosshair size={16} /><span><strong>{copy.noEligibleTargets}</strong><small>{copy.noEligibleTargetsLead}</small></span></div>}
          {eligibleTargets.some(target => usedIds?.has(target.id)) && (
            <small className="target-source-explanation">{settings.interfaceLanguage === "pl"
              ? "🟢 Cel już użyty w tym profilu" : "🟢 Target already used by this profile"}</small>
          )}
        </ConfigBlock>}</> : <ConfigBlock label={copy.targetPool}><div className="batch-config"><label><span>{copy.targetPool}</span><strong>{copy.myTargets}</strong></label><label><span>{copy.batchCount}</span><input type="number" min={1} max={Math.max(1, batchPool.length)} value={batchCount} onChange={(event) => setBatchCount(Math.max(1, Number(event.target.value) || 1))} /></label><small>{copy.eligibleTargets}: {batchPool.length}</small>{batchPool.length === 0 && <small className="target-source-error">{copy.noEligibleTargetsLead}</small>}<div className="batch-preflight-actions"><button className="secondary-button" onClick={preflightBatch}>{copy.runPreflight}</button>{batchPreflightSignature === batchConfigSignature && <span className="status-chip ready"><Check size={12} />{copy.preflightPassed}</span>}</div></div></ConfigBlock>}
        <div className="start-block">
          {unsupportedWithoutCode && <small className="mode-compatibility-note">{copy.profileWithoutTargetCodeProtocolUnavailable}</small>}
          <button className="primary-button start-button" disabled={unsupportedWithoutCode || ownership.unavailable || endingSession!==null || postRevealBusy || !viewerRouteReady || !isTauriRuntime() || !activeProvider || !selectedModel || settings.rvSessionMaxOutputTokens <= 0 || (runType === "monitor" && (!canSelectMonitor(protocol) || !monitorModel || !monitorProvider)) || (protocol === "custom" && !selectedCustomProtocol) || (protocol === "telepathic" && telepathicQuestionMode === "predefined" && (!telepathicQuestions.length || (runType === "monitor" && telepathicQuestions.length > 5))) || (protocol === "telepathic" && executionScope === "batch" && telepathicQuestionMode === "manual") || (executionScope === "single" && revealSource === "automatic" && eligibleTargets.length === 0) || (executionScope === "batch" && (batchCount < 1 || batchCount > batchPool.length || batchPreflightSignature !== batchConfigSignature))} onClick={() => void start()}><Waves size={18} />{executionScope === "batch" ? copy.startBatch : copy.startSession}</button>
          {activeProvider && <p>{copy.controllerReady}</p>}
        </div>
        </>}
        {ownership.unavailable && <small role="status">{ownership.state==="other"?(settings.interfaceLanguage==="pl"?"Praca trwa w innym oknie":"Work is running in another window"):(settings.interfaceLanguage==="pl"?"Sprawdzanie stanu wykonania":"Checking execution state")}</small>}
        {runError && <div className="provider-error session-error">{runError}</div>}
      </div>
      <button className="session-metadata-toggle" title={metadataOpen ? (settings.interfaceLanguage === "pl" ? "Ukryj informacje o protokole" : "Hide protocol information") : (settings.interfaceLanguage === "pl" ? "Pokaż informacje o protokole" : "Show protocol information")} onClick={() => setMetadataOpen((current) => !current)}>{metadataOpen ? "›" : "‹"}</button>
      {metadataOpen && <aside className="session-side">
        <details className="panel recent-sessions-side" open>
          <summary><Clock3 size={15} /><strong>{copy.recentSessions}</strong><span>{recentSessions.length}</span></summary>
          {recentSessions.length ? <div className="recent-session-list">{recentSessions.map((session) => {
            const ended=Boolean(endedSessions[session.id]);
            const recovery = ended?undefined:telepathicRecovery[session.id];
            const incomplete = !ended && (session.state === "BlindRunning" || session.state === "Preflight");
            const providerRecovery = !ended && progress?.sessionId!==session.id && Boolean(recoverableSessions[session.id]);
            const postRevealRecovery = ended || progress?.sessionId===session.id?undefined:postRevealRecoveries[session.id];
            const recoveryLabel = recovery === "questions"
              ? (settings.interfaceLanguage === "pl" ? "Wznów pytania Kroku 8" : "Resume Step 8 questions")
              : recovery === "step9"
                ? (settings.interfaceLanguage === "pl" ? "Kontynuuj do Kroku 9" : "Continue to Step 9")
                : (settings.interfaceLanguage === "pl" ? "Dokończ zapis i Reveal" : "Finish sealing and Reveal");
            return <div key={session.id}>
              <div className="recent-session-row"><button className="recent-session-open" disabled={incomplete} onClick={() => void loadStoredSession(session)}><span><strong>{session.sessionCode}</strong><small>{ended?(settings.interfaceLanguage==="pl"?"Zakończona przez użytkownika":"Ended by user"):session.state}{historyFocusCounts[session.id] ? ` · ${historyFocusCounts[session.id]} ${settings.interfaceLanguage === "pl" ? (historyFocusCounts[session.id] === 1 ? "sesja" : "sesje") : (historyFocusCounts[session.id] === 1 ? "session" : "sessions")}` : ""}</small></span><ChevronRight size={13} /></button><ExportMenu pl={settings.interfaceLanguage==="pl"} label={copy.saveSession+" · "+session.sessionCode}
                disabled={!isTauriRuntime() || sessionExportBusy || !["Revealed","Completed"].includes(session.state)}
                rows={()=>repository?sessionThinkingRows(repository,session,resolvedLanguage):[]} save={(t,fmt)=>void saveCurrentSession(session.id,t,fmt)}
                archive={{action:()=>void archiveStoredSession(session), disabled:ownership.unavailable || endingSession!==null || incomplete || sessionRunning || batchRunning || postRevealBusy}}/></div>
              {sessionExportPath?.id===session.id && <small role="status" style={{overflowWrap:"anywhere"}}>{copy.sessionExported}: {sessionExportPath.path}</small>}
              {incomplete && <div className="session-recovery"><small>{recovery ? (settings.interfaceLanguage === "pl" ? "Znaleziono bezpieczny checkpoint Protokołu Telepatycznego." : "A safe Telepathic Protocol checkpoint was found.") : copy.recoveryRequired}</small>{recovery && <button disabled={ownership.unavailable || endingSession!==null || sessionRunning || batchRunning || postRevealBusy} onClick={() => void resumeTelepathicSession(session)}>{recoveryLabel}</button>}<button disabled={ownership.unavailable || endingSession!==null || sessionRunning || batchRunning || postRevealBusy} onClick={() => void preserveInterrupted(session)}>{copy.markInterrupted}</button></div>}
              {providerRecovery && <div className="session-recovery"><small>{settings.interfaceLanguage === "pl" ? "Sesja może zostać bezpiecznie wznowiona od nieudanego wywołania." : "The session can safely resume from the failed call."}</small><button disabled={ownership.unavailable || endingSession!==null || sessionRunning || batchRunning || postRevealBusy} onClick={() => void runCapturedSession(session, true)}>{settings.interfaceLanguage === "pl" ? "Kontynuuj" : "Continue"}</button><button disabled={ownership.unavailable || endingSession!==null || sessionRunning || batchRunning || postRevealBusy} onClick={() => void runCapturedSession(session, false)}>{settings.interfaceLanguage === "pl" ? "Od początku" : "Start again"}</button></div>}
              {!ended && progress?.sessionId!==session.id && (incomplete || providerRecovery || postRevealRecovery || session.state==="Interrupted" || session.state==="AwaitingReveal") && <button type="button" className="secondary-button" disabled={ownership.unavailable || endingSession!==null || running || postRevealBusy} onClick={()=>void endStoredSession(session.id)}>{settings.interfaceLanguage==="pl"?"Zakończ sesję":"End session"}</button>}
              {postRevealRecovery && <div className="session-recovery"><small>{postRevealRecovery.requiresDecision
                ? (settings.interfaceLanguage === "pl" ? `Opinia po Revealu zatrzymała się po niepewnym wywołaniu (${postRevealRecovery.nextStage === "viewer" ? "Viewer" : "Monitor"}). Najpierw rozstrzygnij próbę.` : `Post-Reveal review stopped after an uncertain ${postRevealRecovery.nextStage === "viewer" ? "Viewer" : "Monitor"} call. Resolve the attempt first.`)
                : (settings.interfaceLanguage === "pl" ? `Opinia po Revealu jest nieukończona. Wznowienie rozpocznie pierwszy brakujący etap: ${postRevealRecovery.nextStage === "viewer" ? "Viewer" : "Monitor"}.` : `Post-Reveal review is incomplete. Resume will start at the first missing stage: ${postRevealRecovery.nextStage === "viewer" ? "Viewer" : "Monitor"}.`)}</small>
                {postRevealRecovery.requiresDecision
                  ? <button disabled={ownership.unavailable || endingSession!==null || sessionRunning || batchRunning || postRevealBusy} onClick={() => void resolvePostRevealUncertain(session, postRevealRecovery)}>{settings.interfaceLanguage === "pl" ? "Oznacz próbę jako nieudaną" : "Treat attempt as failed"}</button>
                  : <button disabled={ownership.unavailable || endingSession!==null || sessionRunning || batchRunning || postRevealBusy} onClick={() => void resumePostRevealReview(session)}>{settings.interfaceLanguage === "pl" ? "Wznów opinię po Revealu" : "Resume post-Reveal review"}</button>}
              </div>}
            </div>;
          })}</div> : <p className="recent-session-empty">{copy.noSessions}</p>}
        </details>
        <section className="panel protocol-card">
          <span className="resource-orb"><FileCheck2 size={22} /></span>
          <span className="status-chip ready"><Check size={13} />{copy.statusReady}</span>
          <h3>{protocol === "custom" ? selectedCustomProtocol?.displayName ?? copy.customProtocol : protocol === "lite" ? `${copy.rvLite} v1.1.0` : protocol === "telepathic" ? (settings.interfaceLanguage === "pl" ? "Protokół Telepatyczny v1.1" : "Telepathic Protocol v1.1") : copy.rcpReady}</h3>
          <p>{protocol === "custom" ? selectedCustomProtocol?.description ?? copy.dryRunLead : copy.rcpReadyDesc}</p>
          <dl>
            <div><dt>{copy.sessionLanguage}</dt><dd>{resolvedLanguage.toUpperCase()}</dd></div>
            <div><dt>{protocol === "custom" ? copy.blindSteps : copy.wordCount}</dt><dd>{protocol === "custom" ? selectedCustomProtocol?.steps.length ?? 0 : wordCount(protocol === "lite" ? rvLite.content : protocol === "telepathic" ? telepathic.content : rcp.content).toLocaleString()}</dd></div>
            <div><dt>Version</dt><dd>{protocol === "custom" ? selectedCustomProtocol?.version ?? "—" : protocol === "lite" ? rvLite.version : protocol === "telepathic" ? telepathic.version : rcp.version}</dd></div>
          </dl>
          {protocol === "custom" ? <button className="secondary-button full" disabled={!selectedCustomProtocol} onClick={() => { setCustomBuilderNew(false); setCustomBuilderOpen(true); }}>{copy.previewDryRun}</button> : <button className="secondary-button full" onClick={() => setResourceOpen(true)}>{copy.inspectProtocol}</button>}
        </section>
        <section className="integrity-card"><LockKeyhole size={18} /><div><strong>🔒 BLIND</strong><p>Reveal boundary is a separate state transition.</p></div></section>
        <section className="integrity-card"><ShieldCheck size={18} /><div><strong>External Blind</strong><p>{copy.externalReady}</p></div></section>
      </aside>}
      {resourceOpen && <ProtocolDialog copy={copy} resource={protocol === "lite" ? rvLite : protocol === "telepathic" ? telepathic : rcp} onClose={() => setResourceOpen(false)} />}
      {customBuilderOpen && repository && <CustomProtocolDialog copy={copy} repository={repository} language={resolvedLanguage} base={customBuilderNew ? null : selectedCustomProtocol} onCancel={() => setCustomBuilderOpen(false)} onSaved={customProtocolSaved} />}
    </section>
  );
}

function CustomProtocolDialog({ copy, repository, language, base, onCancel, onSaved }: { copy: ReturnType<typeof getCopy>; repository: AppRepository; language: InterfaceLanguage; base: CustomProtocolVersion | null; onCancel: () => void; onSaved: (protocol: CustomProtocolVersion) => void }) {
  const [name, setName] = useState(base?.displayName ?? "");
  const [description, setDescription] = useState(base?.description ?? "");
  const [systemPrompt, setSystemPrompt] = useState(base?.systemPrompt ?? "");
  const [steps, setSteps] = useState<string[]>(base?.steps.length ? [...base.steps] : [""]);
  const [preview, setPreview] = useState(Boolean(base));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cleanSteps = steps.map((step) => step.trim()).filter(Boolean);
  const draft = { name, description, language, systemPrompt, steps };
  const dryRun = dryRunCustomProtocol({
    protocolId: base?.protocolId ?? "preview",
    versionId: base?.versionId ?? "preview",
    displayName: name || copy.customProtocol,
    description,
    version: base?.version ?? "preview",
    language,
    systemPrompt: systemPrompt || undefined,
    steps: cleanSteps,
    contentHash: base?.contentHash ?? "preview",
    createdAt: base?.createdAt ?? "preview",
  });

  const persist = async (asDuplicate: boolean) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await saveCustomProtocol(repository, draft, asDuplicate ? undefined : base?.protocolId);
      onSaved(saved);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setSaving(false);
    }
  };
  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= steps.length) return;
    setSteps((current) => {
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  return <div className="modal-backdrop" role="presentation" onMouseDown={onCancel}><section className={`modal custom-protocol-modal ${preview ? "preview-open" : "preview-closed"}`} role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}><div className="modal-heading"><div><small>{base ? `${base.displayName} · ${base.version}` : copy.newCustomProtocol}</small><h2>{copy.customProtocol}</h2><p>{language.toUpperCase()} · {copy.sessionCodePlaceholder}</p></div><button className="icon-button" onClick={onCancel}><X size={19} /></button></div><div className="custom-protocol-body"><div className="custom-builder-fields"><label>{copy.protocolName}<input value={name} onChange={(event) => setName(event.target.value)} /></label><label>{copy.protocolDescription}<input value={description} onChange={(event) => setDescription(event.target.value)} /></label><label>{copy.systemPromptOptional}<textarea className="custom-system-prompt-editor" rows={10} maxLength={100000} value={systemPrompt} onChange={(event) => setSystemPrompt(event.target.value)} /></label><div className="custom-steps-head"><strong>{copy.blindSteps} · {steps.length}/20</strong><button className="secondary-button" type="button" disabled={steps.length >= 20} onClick={() => setSteps((current) => [...current, ""])}><Plus size={14} />{copy.addStep}</button></div><div className="custom-steps">{steps.map((step, index) => <div className="custom-step" key={index}><span>{index + 1}</span><textarea rows={3} value={step} onChange={(event) => setSteps((current) => current.map((value, itemIndex) => itemIndex === index ? event.target.value : value))} placeholder={`${copy.step} ${index + 1}`} /><div><button type="button" className="icon-button" disabled={index === 0} onClick={() => move(index, -1)}>↑</button><button type="button" className="icon-button" disabled={index === steps.length - 1} onClick={() => move(index, 1)}>↓</button><button type="button" className="icon-button danger" disabled={steps.length === 1} title={copy.removeStep} onClick={() => setSteps((current) => current.filter((_, itemIndex) => itemIndex !== index))}><X size={14} /></button></div></div>)}</div></div>{preview && <aside className="custom-dry-run"><div><strong>{copy.dryRun}</strong><p>{copy.dryRunLead}</p></div>{systemPrompt.trim() && <article><span>SYSTEM</span><p>{systemPrompt.trim()}</p></article>}{dryRun.map((item) => <article key={item.sequence} className={item.boundary === "REVEAL" ? "reveal-step" : ""}><span>{item.boundary} · {item.role === "Viewer" ? copy.viewerCall : copy.revealCall}</span><strong>{item.role === "Viewer" ? `${copy.step} ${item.sequence}` : copy.revealSeparate}</strong>{item.prompt && <p>{item.prompt}</p>}</article>)}</aside>}</div>{error && <div className="provider-error">{error}</div>}<div className="custom-protocol-actions"><button className="secondary-button" type="button" onClick={() => setPreview((current) => !current)}>{copy.previewDryRun}</button><div>{base && <button className="secondary-button" type="button" disabled={saving || !name.trim() || !cleanSteps.length} onClick={() => void persist(true)}>{copy.duplicateProtocol}</button>}<button className="primary-button" type="button" disabled={saving || !name.trim() || !cleanSteps.length || cleanSteps.length > 20} onClick={() => void persist(false)}>{copy.saveNewVersion}</button></div></div></section></div>;
}
function Choice({ active, onClick, icon, title, meta, disabled = false }: { active: boolean; onClick: () => void; icon: ReactNode; title: string; meta?: string; disabled?: boolean }) {
  return <button disabled={disabled} className={active ? "choice active" : "choice"} onClick={onClick}><span className="choice-icon">{icon}</span><span><strong>{title}</strong>{meta && <small>{meta}</small>}</span>{active && <Check size={16} className="choice-check" />}</button>;
}

function ConfigBlock({ label, children }: { label: string; children: ReactNode }) {
  return <div className="config-block"><label>{label}</label>{children}</div>;
}

function specialTaskOptionLabel(option: SpecialTaskOption, language: InterfaceLanguage): string {
  const labels: Record<SpecialTaskOption, Record<InterfaceLanguage, string>> = {
    main_subject: { pl: "Główna osoba lub istota", en: "Primary subject" },
    subject_a: { pl: "Subject A", en: "Subject A" },
    subject_b: { pl: "Subject B", en: "Subject B" },
    subject_c: { pl: "Subject C", en: "Subject C" },
    main_activity: { pl: "Główna aktywność dowolnego rodzaju", en: "Primary activity of any kind" },
    main_event: { pl: "Główne zdarzenie", en: "Primary event" },
    structure_a: { pl: "Structure A", en: "Structure A" },
    object_a: { pl: "Object A", en: "Object A" },
    object_b: { pl: "Object B", en: "Object B" },
  };
  return labels[option][language];
}

function PanelHeader({ title, icon }: { title: string; icon: ReactNode }) {
  return <div className="panel-header"><span>{icon}</span><h2>{title}</h2></div>;
}
function wordCount(text: string): number {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return minutes ? `${minutes}:${String(remainder).padStart(2, "0")}` : `${remainder}s`;
}
