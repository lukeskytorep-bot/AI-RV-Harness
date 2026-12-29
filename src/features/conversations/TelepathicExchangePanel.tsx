import { beginAutomaticRun } from "../../application/automaticRun";
import { newRunGenerationSettings } from "../../providers/customCompatibility";
import { useTelepathicCheckpointRefresh } from "../../components/useTelepathicCheckpointRefresh";
import { authorizeTelepathicStepRetry } from "../../telepathicExchange/engine";
import { useTelepathicDraft } from "../../components/useTelepathicDraft";
import { TelepathicRecoveryPolicy } from "../../components/TelepathicRecoveryPolicy";
import { AUTOMATIC_TELEPATHIC_RECOVERY, blockTelepathicRecoveryForCheckpoint, telepathicRecoveryDecision, telepathicRecoveryMessage } from "../../telepathicExchange/recovery";
import { setTelepathicRecoveryPolicy, revalidateTelepathicConfiguration, isCheckpointFailure } from "../../telepathicExchange/engine";
import { leadDecisionErrorMessage } from "../../telepathicExchange/leadDecisionResponse";
import { TelepathicSeriesActions } from "../../components/TelepathicSeriesActions";
import { useTelepathicExecution, telepathicExecutionStore, createTelepathicConfigurationCheckSchedule } from "../../components/useTelepathicExecution";
import type { TelepathicLocalExecution } from "../../telepathicExchange/executionPresentation";
import { useTelepathicHistory } from "../../components/useTelepathicHistory";
import { telepathicStatusLabel } from "../../telepathicExchange/historyStatus";
import { TelepathicSetupStep } from "../../components/TelepathicSetupStep";
import { useTelepathicSetupConfirmation } from "../../components/useTelepathicSetupConfirmation";
import { telepathicStageLabel } from "../../telepathicExchange/stageLabels";
import { TelepathicHistory } from "../../components/TelepathicHistory";
import { TelepathicFinalReflections, TelepathicRound } from "./TelepathicRound";
import { TelepathicHeading, TelepathicPlan, TelepathicRules, TelepathicSeriesSummary, TelepathicWorkspace, topicLabel } from "./TelepathicWorkspace";
import { TelepathicMetrics } from "../../components/TelepathicMetrics";
import { HumanLeadGuidanceForm } from "../../components/HumanLeadGuidanceForm";
import { legacyEvents } from "../../telepathicExchange/transcript";
import { setTelepathicArchived } from "../../telepathicExchange/archive";
import { ExportMenu } from "../../components/ExportMenu";
import { telepathicThinkingRows } from "../../telepathicExchange/export";
import { saveTelepathicDocument } from "../../exports/telepathy";
import { LEAD_INSTRUCTION_VERSION } from "../../telepathicExchange/leadGuidance";
import { freezeTelepathicTrainingLearning } from "../../telepathicExchange/trainingLearning";
import { saveHumanTelepathicSharing, saveHumanLeadGuidance, saveHumanGuidanceResponse } from "../../telepathicExchange/engine";
import { Check, CircleStop, LockKeyhole, Play, RadioTower, RefreshCw, Users } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { listEligibleViewerIdentities, preferredViewerIdentityId, viewerIdentityLabel, type EligibleViewerIdentity } from "../../aiCenter/viewerIdentitySelection";
import { storeTargetArtifact } from "../../artifacts/native";
import { aiIsBeDisplayName, humanIsBeDisplayName } from "../../domain/isBeIdentity";
import { resolveSessionLanguage } from "../../domain/localization";
import { isWorkspaceCompatible } from "../../domain/workspaceKind";
import type { getCopy } from "../../i18n";
import { profileGenerationDefaults } from "../../profileViewerDefaults";
import { isTauriRuntime } from "../../storage";
import type { AppRepository } from "../../storage/repository";
import type { AppSettings, Profile, Workspace } from "../../types";
import {
  advanceTelepathicConversationSeries,
  cancelCurrentTelepathicRoundBeforeReveal,
  confirmHumanTelepathicTransmission,
  createTelepathicSeriesState,
  allowRetryForUncertainTelepathicCall,
  resumeBlockedTelepathicSeries,
  endTelepathicSeries,
  runTelepathicFinalReflections,
  saveHumanTelepathicFirstBlind,
  saveHumanTelepathicReflection,
  saveHumanTelepathicTarget,
  sealHumanTelepathicBlind,
  type TelepathicExchangeEngineDependencies,
} from "../../telepathicExchange/engine";
import { planTelepathicSeries } from "../../telepathicExchange/planner";
import {
  buildTelepathicConversationView,
  loadTelepathicConversationView,
  runTelepathicConversationUiAction,
  type TelepathicConversationSeriesView,
} from "../../telepathicExchange/conversationView";
import { resolveTelepathicAiRouteFromRepository } from "../../telepathicExchange/providerGateway";
import type {
  TelepathicParticipant,
  TelepathicSenderPolicy,
  TelepathicSeriesConfig,
  TelepathicSeriesState,
  TelepathicTargetAsset,
  TelepathicTopic,
} from "../../telepathicExchange/types";

interface TelepathicExchangePanelProps {
  copy: ReturnType<typeof getCopy>;
  settings: AppSettings;
  profile: Profile | null;
  workspace: Workspace;
  repository: AppRepository | null;
  profiles: Profile[];
  workspaces: Workspace[];
  onBusyChange?: (busy: boolean) => void;
}

type RouteSelections = Record<string, { workspaceId: string; identityId: string }>;



function humanParticipantId(seriesId: string): string {
  return `${seriesId}:human`;
}

function targetStorageId(seriesId: string, roundNumber: number): string {
  const safe = seriesId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 82);
  return `${safe}_r${roundNumber}`;
}

export function TelepathicExchangePanel({ copy, settings, profile, workspace, repository, profiles, workspaces, onBusyChange }: TelepathicExchangePanelProps) {
  const pl = settings.interfaceLanguage === "pl";
  const language = resolveSessionLanguage(settings.interfaceLanguage, settings.sessionLanguage);
  const [eligibleByProfile, setEligibleByProfile] = useState<Record<string, EligibleViewerIdentity[]>>({});
  const [selectedProfileIds, setSelectedProfileIds] = useState<string[]>([]);
  const [routeSelections, setRouteSelections] = useState<RouteSelections>({});
  const [senderKind, setSenderKind] = useState<"human_only" | "fixed_ai">("human_only");
  const stopController = useRef<AbortController | null>(null);
  const [stopping, setStopping] = useState(false);
  const [fixedAiProfileId, setFixedAiProfileId] = useState("");
  const [roundCount, setRoundCount] = useState(3);
  const [topic, setTopic] = useState<TelepathicTopic>("any");
  const [discloseTopic, setDiscloseTopic] = useState(false);
  const [automaticRecovery, setAutomaticRecovery] = useState(true);
  const [activeSeries, updateActiveSeries] = useState<TelepathicConversationSeriesView | null>(null);
  const refreshGenerationRef = useRef(0);
  const setActiveSeries = (state: TelepathicConversationSeriesView | null) => {
    refreshGenerationRef.current++;
    updateActiveSeries(state);
  };
  const history = useTelepathicHistory(repository, "conversation_exchange", workspace.id);
  const detailGeneration = useRef(0);
  useEffect(() => () => { detailGeneration.current++; }, [repository, workspace.id, profiles, language]);
  const [busy, setBusy] = useState(false);
  const [execution, setExecution] = useState<TelepathicLocalExecution | null>(null);
  const configurationChecks = useRef(createTelepathicConfigurationCheckSchedule());
  const checkpointRefresh = useRef<(id: string) => Promise<void>>(async () => {});
  const { presentation, callPresentation, unavailable } = useTelepathicExecution(repository, activeSeries, activeSeries?.recoveryCalls ?? [], execution, seriesId => checkpointRefresh.current(seriesId), async seriesId => {
    if (!activeSeries?.recoveryDecision?.configurationBlocked || !["blocked", "paused"].includes(activeSeries.status) || activeSeries.archivedAt) { configurationChecks.current.reset(); return; }
    if (busy || unavailable || checkpointFailure || activeSeries.config.seriesId !== seriesId || !configurationChecks.current.due(seriesId)) return;
    await execute(async () => {
      const checked = await revalidateTelepathicConfiguration(engineDeps(), seriesId);
      if (!checked.recoveryBlock && checked.status === "blocked" && checked.config.recoveryPolicy?.mode === "automatic" && telepathicRecoveryDecision(checked).canResume) {
        if (checked.status === "blocked") await resumeBlockedTelepathicSeries(engineDeps(), seriesId);
        return checked.currentRoundIndex >= checked.rounds.length ? runTelepathicFinalReflections(engineDeps(), seriesId) : advanceTelepathicConversationSeries(engineDeps(), seriesId);
      }
      return checked;
    });
  });
  const [error, setError] = useState<string | null>(null);
  const [checkpointFailure, setCheckpointFailure] = useState(false);
  useEffect(() => { setActiveSeries(null); setViewRoundId(null); }, [repository, workspace.id]);
  const draftScope = activeSeries ? JSON.stringify([workspace.id, activeSeries.config.seriesId, activeSeries.rounds[activeSeries.currentRoundIndex]?.assignment.roundId]) : null;
  const [targetText, setTargetText] = useTelepathicDraft(draftScope && `${draftScope}:target`);
  const [targetImage, setTargetImage] = useState<File | null>(null);
  useEffect(() => setTargetImage(null), [draftScope]);
  const [targetImageDescription, setTargetImageDescription] = useTelepathicDraft(draftScope && `${draftScope}:image-description`);
  const [firstBlind, setFirstBlind] = useTelepathicDraft(draftScope && `${draftScope}:firstBlind`);
  const [secondBlind, setSecondBlind] = useTelepathicDraft(draftScope && `${draftScope}:secondBlind`);
  const [reflection, setReflection] = useTelepathicDraft(draftScope && `${draftScope}:reflection`);
  const [guidanceText, setGuidanceText] = useTelepathicDraft(draftScope && `${draftScope}:${activeSeries?.humanStep.kind}:${"cycle" in (activeSeries?.humanStep ?? {}) ? (activeSeries!.humanStep as { cycle: number }).cycle : ""}`);
  const [viewRoundId, setViewRoundId] = useState<string | null>(null);
  const runGuardRef = useRef(false);
  const executionEpoch = useRef(0);
  useEffect(() => () => { executionEpoch.current++; stopController.current?.abort(new DOMException("Telepathic view closed", "AbortError")); }, [workspace.id, repository]);

  useEffect(() => { onBusyChange?.(busy); return () => onBusyChange?.(false); }, [busy, onBusyChange]);
  useEffect(()=>()=>stopController.current?.abort(),[]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!repository) return;
      const epoch = ++detailGeneration.current;
      const [configs, models, page] = await Promise.all([repository.listProviderConfigs(), repository.listProviderModels(), history.reset()]);
      const entries = await Promise.all(profiles.map(async (item) => [item.id, await listEligibleViewerIdentities({ repository, profileId: item.id, language, providerConfigs: configs, models })] as const));
      if (cancelled) return;
      setEligibleByProfile(Object.fromEntries(entries));
      if (!page) return;
      const recent = await history.recentActive(page);
      if (cancelled || epoch !== detailGeneration.current) return;
      const recentView = recent ? await loadTelepathicConversationView(repository, recent.seriesId) : null;
      if (!cancelled && epoch === detailGeneration.current) {
        if (recentView && recentView.config.seriesWorkspaceId !== workspace.id) throw new Error("Exchange not found in this Workspace.");
        setActiveSeries(recentView);
        setViewRoundId(null);
      }
    })().catch((cause) => { if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { cancelled = true; };
  }, [repository, workspace.id, profiles, language]);

  const activeId = activeSeries?.config.seriesId;
  const currentView = useRef({ activeId, workspaceId: workspace.id });
  currentView.current = { activeId, workspaceId: workspace.id };
  const refresh = useTelepathicCheckpointRefresh({
    repository,
    seriesId: activeId,
    workspaceId: workspace.id,
    working: busy || presentation === "other",
    revision: refreshGenerationRef,
    read: id => loadTelepathicConversationView(repository!, id),
    apply: setActiveSeries,
  });
  checkpointRefresh.current = id => refresh.current(id);

  const compatibleWorkspaces = useMemo(() => workspaces.filter((item) => !item.archivedAt && isWorkspaceCompatible(item, "conversation")), [workspaces]);

  const setProfileSelected = (profileId: string, selected: boolean) => {
    if (busy || setup.participantsConfirmed) return;
    setError(null);
    setSelectedProfileIds((current) => selected ? [...current, profileId] : current.filter((id) => id !== profileId));
    if (!selected) {
      setRouteSelections((current) => { const next = { ...current }; delete next[profileId]; return next; });
      if (fixedAiProfileId === profileId) setFixedAiProfileId("");
      return;
    }
    const owned = compatibleWorkspaces.filter((item) => item.profileId === profileId);
    const identities = eligibleByProfile[profileId] ?? [];
    setRouteSelections((current) => ({
      ...current,
      [profileId]: {
        workspaceId: owned.length === 1 ? owned[0].id : "",
        identityId: identities.length === 1 ? identities[0].identity.id : preferredViewerIdentityId(identities, profiles.find((item) => item.id === profileId)?.defaultViewerModelId),
      },
    }));
  };

  const selectedAiParticipants = useMemo(() => selectedProfileIds.map((profileId) => {
    const selectedProfile = profiles.find((item) => item.id === profileId);
    const route = routeSelections[profileId];
    const workspaceForAi = compatibleWorkspaces.find((item) => item.id === route?.workspaceId && item.profileId === profileId);
    const eligible = (eligibleByProfile[profileId] ?? []).find((item) => item.identity.id === route?.identityId);
    if (!selectedProfile || !workspaceForAi || !eligible) return null;
    return { profile: selectedProfile, workspace: workspaceForAi, eligible };
  }).filter((item): item is { profile: Profile; workspace: Workspace; eligible: EligibleViewerIdentity } => Boolean(item)), [selectedProfileIds, profiles, routeSelections, compatibleWorkspaces, eligibleByProfile]);

  const participantsValid = Boolean(repository && profile && selectedProfileIds.length >= 1 && selectedAiParticipants.length === selectedProfileIds.length);
  const leadValid = senderKind === "human_only" || selectedAiParticipants.some(item => item.profile.id === fixedAiProfileId);
  const setup = useTelepathicSetupConfirmation(
    JSON.stringify({ selectedProfileIds, selectedAiParticipants, profile, workspace, language }), participantsValid,
    JSON.stringify({ senderKind, fixedAiProfileId }), leadValid, repository);
  const editParticipants = () => { setup.editParticipants(); setFixedAiProfileId(""); };
  const setupComplete = participantsValid && setup.leadConfirmed;

  const previewConfig = useMemo((): TelepathicSeriesConfig | null => {
    if (!setupComplete || !profile) return null;
    const seriesId = "preview";
    const humanId = humanParticipantId(seriesId);
    const participants: TelepathicParticipant[] = [
      { id: humanId, kind: "human", displayName: humanIsBeDisplayName(profile) },
      ...selectedAiParticipants.map(({ profile: aiProfile, workspace: aiWorkspace, eligible }) => ({
        id: `ai:${aiProfile.id}`,
        kind: "ai" as const,
        displayName: aiIsBeDisplayName(aiProfile),
        ai: {
          profileId: aiProfile.id,
          profileName: aiIsBeDisplayName(aiProfile),
          workspaceId: aiWorkspace.id,
          aiIdentityId: eligible.identity.id,
          providerConfigId: eligible.providerConfig.id,
          credentialId: eligible.providerConfig.credentialId,
          credentialFingerprint: eligible.identity.credentialFingerprint,
          modelId: eligible.model.modelId,
          route: eligible.model.route,
          generationSettings: newRunGenerationSettings(eligible.providerConfig, {}),
        },
      })),
    ];
    const senderPolicy: TelepathicSenderPolicy = senderKind === "human_only"
      ? { kind: "human_only", humanParticipantId: humanId }
      : senderKind === "fixed_ai"
        ? { kind: "fixed_ai", participantId: `ai:${fixedAiProfileId}` }
        : { kind: "human_only", humanParticipantId:humanId };
    return { schemaVersion: 1, seriesId, seriesWorkspaceId: workspace.id, mode: "conversation_exchange", recoveryPolicy: { ...AUTOMATIC_TELEPATHIC_RECOVERY, mode: automaticRecovery ? "automatic" : "manual" },protocolVersion:"fixed_lead_v1",leadInstructionVersion:LEAD_INSTRUCTION_VERSION,maxGuidanceCycles:3, language, participants, roundCount, topic, discloseTopicToReceivers: discloseTopic, senderPolicy };
  }, [setupComplete, profile, selectedAiParticipants, senderKind, fixedAiProfileId, workspace.id, language, roundCount, topic, discloseTopic]);

  const schedule = useMemo(() => previewConfig ? planTelepathicSeries(previewConfig).rounds.map((round) => ({ ...round, sender: previewConfig.participants.find((item) => item.id === round.senderParticipantId)?.displayName ?? round.senderParticipantId })) : [], [previewConfig]);

  const engineDeps = (): TelepathicExchangeEngineDependencies => {
    if (!repository) throw new Error("Repository is not ready.");
    return {
      store: telepathicExecutionStore(repository, (seriesId, callIds) => {
        setExecution(current => current?.seriesId === seriesId ? { ...current, preexistingCallIds: callIds } : current);
      }),
      signal:stopController.current?.signal,
      resolveRoute: async (participant) => {
        if (!participant.ai) throw new Error("AI route snapshot is missing.");
        const liveProfile = profiles.find((item) => item.id === participant.ai!.profileId) ?? null;
        const model = (await repository.listProviderModels(participant.ai.providerConfigId)).find((item) => item.modelId === participant.ai!.modelId && item.route === participant.ai!.route) ?? null;
        if (!liveProfile || !model) throw new Error("Telepathic participant Profile or model route is no longer available.");
        return resolveTelepathicAiRouteFromRepository({ repository, participant, requestedSettings: profileGenerationDefaults(liveProfile, model) });
      },
    };
  };

  const execute = async (task: () => Promise<TelepathicSeriesState>, recoverySeriesId = activeSeries?.config.seriesId, applyResult = true): Promise<boolean> => {
    if (runGuardRef.current) return false;
    if (recoverySeriesId === activeSeries?.config.seriesId && unavailable) return false;
    detailGeneration.current++;
    runGuardRef.current = true;
    const epoch = executionEpoch.current;
    stopController.current = new AbortController();
    const endAutomatic = beginAutomaticRun(stopController.current.signal);
    setStopping(false);
    onBusyChange?.(true);
    setBusy(true);
    setExecution(recoverySeriesId ? { seriesId: recoverySeriesId, preexistingCallIds: activeSeries?.recoveryCalls.map(call => call.id) ?? [] } : null);
    setError(null);
    try {
      const next = await runTelepathicConversationUiAction(task);
      if (epoch !== executionEpoch.current) return false;
      if(applyResult)setActiveSeries(next);
      await history.reset();
      if (epoch !== executionEpoch.current) return false;
      return true;
    } catch (cause) {
      if (epoch !== executionEpoch.current) return false;
      setCheckpointFailure(isCheckpointFailure(cause));
      setError(cause instanceof Error ? cause.message : String(cause));
      if (repository && recoverySeriesId && applyResult) {
        try {
          const persisted = await loadTelepathicConversationView(repository, recoverySeriesId);
          if (persisted && epoch === executionEpoch.current) {
            setActiveSeries(persisted);
            await history.reset();
          }
        } catch {
          // Keep the original operation error visible. Manual Refresh remains available.
        }
      }
      return false;
    } finally {
      runGuardRef.current = false;
      endAutomatic();
      stopController.current = null;
      setStopping(false);
      setExecution(null);
      setBusy(false);
      onBusyChange?.(false);
    }
  };

  const startSeries = async () => {
    setCheckpointFailure(false);
    if (!repository || !profile || !setupComplete || busy) return;
    const seriesId = `telepathic-series-${crypto.randomUUID()}`;
    const humanId = humanParticipantId(seriesId);
    const participants: TelepathicParticipant[] = [
      { id: humanId, kind: "human", displayName: humanIsBeDisplayName(profile) },
      ...selectedAiParticipants.map(({ profile: aiProfile, workspace: aiWorkspace, eligible }) => ({
        id: `ai:${aiProfile.id}`,
        kind: "ai" as const,
        displayName: aiIsBeDisplayName(aiProfile),
        ai: {
          profileId: aiProfile.id,
          profileName: aiIsBeDisplayName(aiProfile),
          workspaceId: aiWorkspace.id,
          aiIdentityId: eligible.identity.id,
          providerConfigId: eligible.providerConfig.id,
          credentialId: eligible.providerConfig.credentialId,
          credentialFingerprint: eligible.identity.credentialFingerprint,
          modelId: eligible.model.modelId,
          route: eligible.model.route,
          generationSettings: newRunGenerationSettings(eligible.providerConfig, {}),
        },
      })),
    ];
    const senderPolicy: TelepathicSenderPolicy = senderKind === "human_only"
      ? { kind: "human_only", humanParticipantId: humanId }
      : senderKind === "fixed_ai"
        ? { kind: "fixed_ai", participantId: `ai:${fixedAiProfileId}` }
        : { kind: "human_only", humanParticipantId:humanId };
    const config: TelepathicSeriesConfig = { schemaVersion: 1, seriesId, seriesWorkspaceId: workspace.id, mode: "conversation_exchange", recoveryPolicy: { ...AUTOMATIC_TELEPATHIC_RECOVERY, mode: automaticRecovery ? "automatic" : "manual" },protocolVersion:"fixed_lead_v1",leadInstructionVersion:LEAD_INSTRUCTION_VERSION,maxGuidanceCycles:3, language, participants, roundCount, topic, discloseTopicToReceivers: discloseTopic, senderPolicy };
    await execute(async () => {
      const frozen=await freezeTelepathicTrainingLearning({repository,config});
      const initial = createTelepathicSeriesState(frozen);
      await repository.saveTelepathicSeries(initial);
      setActiveSeries(buildTelepathicConversationView(initial));
      setViewRoundId(null);
      return advanceTelepathicConversationSeries(engineDeps(), seriesId);
    }, seriesId);
  };

  const refreshSeries = async () => {
    if (!repository || !activeSeries) return;
    const seriesId = activeSeries.config.seriesId;
    const revision = refreshGenerationRef.current;
    const epoch = detailGeneration.current;
    try {
      await refresh.current(seriesId);
      if (detailGeneration.current === epoch && refreshGenerationRef.current !== revision) setCheckpointFailure(false);
    } catch (cause) {
      if (detailGeneration.current === epoch) setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const step = activeSeries?.archivedAt ? { kind: "none" as const } : activeSeries?.humanStep ?? { kind: "none" as const };
  const currentRound = activeSeries?.rounds[activeSeries.currentRoundIndex] ?? null;
  const human = activeSeries?.config.participants.find((item) => item.kind === "human") ?? null;
  const humanIsSender = Boolean(currentRound && human && currentRound.assignment.senderParticipantId === human.id);
  const unresolvedCalls = activeSeries?.recoveryCalls ?? [];
  const showRecoveryActions = Boolean(activeSeries && !activeSeries.archivedAt && activeSeries.status !== "cancelled" && (unresolvedCalls.length > 0 || activeSeries.status === "paused" || activeSeries.status === "blocked" || activeSeries.status === "completed" && Object.keys(activeSeries.finalReflections).length < activeSeries.config.participants.filter(p => p.kind === "ai").length));
  const stopSeries = () => { if (!busy || stopping) return; setStopping(true); stopController.current?.abort(new DOMException("Stopped by user", "AbortError")); };
  const recoveryDecision = blockTelepathicRecoveryForCheckpoint(activeSeries?.recoveryDecision ?? { canResume: !unresolvedCalls.length, needsManualResolution: Boolean(unresolvedCalls.length), automatic: false }, checkpointFailure);
  const resumeSeries = () => { if (!activeSeries || busy || unavailable || !recoveryDecision.canResume) return; const id = activeSeries.config.seriesId; void execute(async () => { if (activeSeries.status === "blocked") await resumeBlockedTelepathicSeries(engineDeps(), id); return activeSeries.currentRoundIndex >= activeSeries.rounds.length ? runTelepathicFinalReflections(engineDeps(), id) : advanceTelepathicConversationSeries(engineDeps(), id); }); };
  const endSeries = () => { if (!activeSeries || busy || unavailable) return; void execute(() => endTelepathicSeries(engineDeps(), activeSeries.config.seriesId)); };

  const saveTarget = async () => {
    if (!activeSeries || !targetText.trim()) return;
    const saved = await execute(async () => {
      let assets: TelepathicTargetAsset[] = [];
      if (targetImage) {
        if (!isTauriRuntime()) throw new Error(pl ? "Obrazy celu są dostępne w aplikacji desktopowej." : "Target images are available in the desktop app.");
        const stored = await storeTargetArtifact(targetStorageId(activeSeries.config.seriesId, currentRound?.assignment.roundNumber ?? 1), targetImage);
        assets = [{ artifactId: stored.artifactId, kind: "image", originalFileName: stored.originalFileName, mimeType: stored.mimeType, size: stored.size, sha256: stored.sha256, path: stored.path, ...(targetImageDescription.trim() ? { shortDescription: targetImageDescription.trim() } : {}) }];
      }
      return saveHumanTelepathicTarget(engineDeps(), activeSeries.config.seriesId, { content: targetText.trim(), assets });
    });
    if (saved) { setTargetText(""); setTargetImage(null); setTargetImageDescription(""); }
  };

  const afterHumanAction = async (action: () => Promise<TelepathicSeriesState>, autoAdvance = false) => {
  if (!activeSeries) return;
    await execute(async () => {
      const state = await action();
      if (activeSeries.humanStep.kind === "blind_first") setFirstBlind("");
      if (activeSeries.humanStep.kind === "blind_second") setSecondBlind("");
      if (activeSeries.humanStep.kind === "reflection") setReflection("");
      if (["receiver_guidance", "sharing_comment"].includes(activeSeries.humanStep.kind)) setGuidanceText("");
      if (!autoAdvance) return state;
      return advanceTelepathicConversationSeries(engineDeps(), state.config.seriesId);
    });
  };

  const openSeries = async (seriesId: string) => {
    if (!repository || busy) return;
    const epoch = ++detailGeneration.current;
    try {
      const series = await loadTelepathicConversationView(repository, seriesId);
      if (epoch !== detailGeneration.current) return;
      if (!series || series.config.seriesWorkspaceId !== workspace.id) throw new Error("Exchange not found in this Workspace.");
      setCheckpointFailure(false); setActiveSeries(series);
      setViewRoundId(null); setError(null);
    } catch (cause) { if (epoch === detailGeneration.current) setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  const retryHistory = async () => {
    const chooseInitial = history.items.length === 0 && !activeSeries;
    const epoch = detailGeneration.current;
    try {
      const page = await history.retry();
      if (!chooseInitial || !page || epoch !== detailGeneration.current) return;
      const recent = await history.recentActive(page);
      if (recent && epoch === detailGeneration.current) await openSeries(recent.seriesId);
    } catch (cause) { if (epoch === detailGeneration.current) setError(cause instanceof Error ? cause.message : String(cause)); }
  };


  if (!repository || !profile) return <div className="panel telepathic-exchange-panel"><p>{pl ? "Repozytorium lub Profil nie jest gotowy." : "Repository or Profile is not ready."}</p></div>;

  const thinkingRows = async (id:string) => {
    const record = await repository.getTelepathicSeries(id);
    return record ? telepathicThinkingRows(record) : [];
  };
  const saveSeriesDocument = (id:string, thinking=false) => void execute(async()=>{
    const record=await repository.getTelepathicSeries(id);
    if(!record) throw new Error("Series not found.");
    await saveTelepathicDocument(record,thinking);
    return record;
  },id,false);
  const historyPanel = <TelepathicHistory sessionKind="exchange" pl={pl} busy={busy} activeId={activeSeries?.config.seriesId} scope={workspace.name} items={history.items.map(item=>({id:item.seriesId,name:item.participantNames.join(" · "),kind:pl ? "Człowiek + AI" : "Human + AI", roundCount:item.roundCount,status:telepathicStatusLabel(item.status,pl),updatedAt:item.updatedAt,archivedAt:item.archivedAt}))}
    loading={history.loading} error={history.error} hasMore={Boolean(history.nextCursor)} onLoadMore={()=>void history.loadMore()} onRetry={()=>void retryHistory()}
    onOpen={id=>{if(!busy)void openSeries(id);}}
    rows={thinkingRows} onSave={saveSeriesDocument}
    onArchive={(id,archived)=>void execute(()=>setTelepathicArchived(repository,id,archived),id,false).then(success=>{if(success){history.remove(id);if(currentView.current.activeId===id){detailGeneration.current++;setActiveSeries(null);setViewRoundId(null);}}})}/>;

  if (!activeSeries) return <TelepathicWorkspace heading={<TelepathicHeading pl={pl} />} history={historyPanel}
    sidebar={<TelepathicPlan pl={pl} schedule={schedule} workspaceName={workspace.name} />}>
    <TelepathicSetupStep step={1} pl={pl} valid={participantsValid} confirmed={setup.participantsConfirmed} busy={busy} onConfirm={() => { setFixedAiProfileId(""); setup.confirmParticipants(); }} onEdit={editParticipants}>
      <div className="telepathic-section-heading"><div><Users size={18} /><span><strong>{pl ? "Uczestnicy AI" : "AI participants"}</strong><small>{pl ? "Każdy AI używa własnego Profilu, Workspace i trasy Viewera." : "Each AI uses its own Profile, Workspace, and Viewer route."}</small></span></div></div>
      <p>{pl ? "Uczestniczysz jako człowiek" : "You participate as a human"}: {profile ? humanIsBeDisplayName(profile) : "—"}</p>
      <div className="telepathic-profile-list">{profiles.map((item) => {
        const selected = selectedProfileIds.includes(item.id);
        const owned = compatibleWorkspaces.filter((candidate) => candidate.profileId === item.id);
        const eligible = eligibleByProfile[item.id] ?? [];
        const route = routeSelections[item.id] ?? { workspaceId: "", identityId: "" };
        return <article className="telepathic-profile-row" key={item.id}>
          <label className="telepathic-profile-toggle"><input type="checkbox" checked={selected} disabled={!owned.length || !eligible.length} onChange={(event) => setProfileSelected(item.id, event.target.checked)} /><span><strong>{aiIsBeDisplayName(item)}</strong><small>{!owned.length ? (pl ? "Brak Conversation Workspace" : "No Conversation Workspace") : !eligible.length ? (pl ? "Brak dostępnej tożsamości Viewera" : "No available Viewer identity") : `${owned.length} Workspace · ${eligible.length} route`}</small></span></label>
          {selected && <div className="telepathic-route-grid"><label><span>Workspace</span><select value={route.workspaceId} onChange={(event) => setRouteSelections((current) => ({ ...current, [item.id]: { ...route, workspaceId: event.target.value } }))}><option value="">{owned.length > 1 ? (pl ? "Wybierz Workspace" : "Select Workspace") : "—"}</option>{owned.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}</select></label><label><span>{pl ? "Tożsamość / trasa" : "Identity / route"}</span><select value={route.identityId} onChange={(event) => setRouteSelections((current) => ({ ...current, [item.id]: { ...route, identityId: event.target.value } }))}><option value="">{eligible.length > 1 ? (pl ? "Wybierz trasę" : "Select route") : "—"}</option>{eligible.map((candidate) => <option key={candidate.identity.id} value={candidate.identity.id}>{viewerIdentityLabel(candidate, language)}</option>)}</select></label></div>}
        </article>;
      })}</div>
    </TelepathicSetupStep>
    <TelepathicSetupStep step={2} pl={pl} enabled={setup.participantsConfirmed} valid={leadValid} confirmed={setup.leadConfirmed} busy={busy} onConfirm={setup.confirmLead} onEdit={setup.editLead}>
        <label><span>{pl ? "Prowadzący" : "Lead"}</span><select value={senderKind} onChange={(event) => setSenderKind(event.target.value as typeof senderKind)}><option value="human_only">{pl ? "Tylko człowiek" : "Human only"}</option><option value="fixed_ai">{pl ? "Jeden wybrany AI" : "One selected AI"}</option></select></label>
      {senderKind === "fixed_ai" && <label><span>{pl ? "Stały AI nadawca" : "Fixed AI sender"}</span><select value={fixedAiProfileId} onChange={(event) => setFixedAiProfileId(event.target.value)}><option value="">{pl ? "Wybierz Profil" : "Select Profile"}</option>{selectedAiParticipants.map(({ profile: item }) => <option key={item.id} value={item.id}>{aiIsBeDisplayName(item)}</option>)}</select></label>}
    </TelepathicSetupStep>

    <TelepathicRules pl={pl} disabled={busy || unavailable} roundCount={roundCount} maxRounds={20} topic={topic}
      discloseTopic={discloseTopic} automatic={automaticRecovery} onRounds={setRoundCount} onTopic={setTopic}
      onDisclose={setDiscloseTopic} onRecovery={setAutomaticRecovery}>
      {!setupComplete && <small>{!participantsValid
        ? (pl ? "Wybierz uczestnika AI z dostępną trasą Viewera." : "Choose an AI participant with an available Viewer route.")
        : !setup.participantsConfirmed ? (pl ? "Zatwierdź uczestników." : "Confirm participants.")
        : (pl ? "Wybierz i zatwierdź prowadzącego." : "Choose and confirm the lead.")}</small>}
      {error && <div className="provider-error">{leadDecisionErrorMessage(error, pl)}</div>}
      <button className="primary-button telepathic-start" disabled={!setupComplete || busy || unavailable} onClick={() => void startSeries()}>
        <Play size={15} />{pl ? "Rozpocznij wymianę" : "Start exchange"}
      </button>
    </TelepathicRules>
  </TelepathicWorkspace>;

  const fallbackVisibleRound = activeSeries.rounds[Math.min(activeSeries.currentRoundIndex, Math.max(0, activeSeries.rounds.length - 1))] ?? null;
  const visibleRound = activeSeries.rounds.find((round) => round.assignment.roundId === viewRoundId) ?? fallbackVisibleRound;
  const participantName = (id: string) => activeSeries.config.participants.find((item) => item.id === id)?.displayName ?? id;
  const hasHumanAction = step.kind !== "none" && Boolean(currentRound);
  const showingHumanAction = hasHumanAction && currentRound?.assignment.roundId === visibleRound?.assignment.roundId;
  const humanInputDisabled = busy || unavailable;
  const humanAction = showingHumanAction ? <>
    {step.kind === "prepare_target" && <section className="telepathic-action-box telepathic-human-task">
      <h3>{pl ? "Przygotuj i zamroź cel" : "Prepare and lock the target"}</h3>
      <p>{pl ? "Kategoria" : "Category"} · {topicLabel(activeSeries.config.topic ?? "any", pl)}</p>
      <p>{pl ? "Opisz własny cel z tej kategorii. Zapisz go i zamroź, a potem osobno potwierdź przekaz."
        : "Describe your own target in this category. Save and lock it, then confirm transmission separately."}</p>
      <textarea rows={6} disabled={humanInputDisabled} value={targetText} onChange={event => setTargetText(event.target.value)}
        aria-label={pl ? "Opis celu" : "Target description"} />
      <div className="telepathic-image-row">
        <label className="secondary-button">{pl ? "Dodaj obraz" : "Add image"}
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" disabled={humanInputDisabled || !isTauriRuntime()}
            onChange={event => setTargetImage(event.target.files?.[0] ?? null)} />
        </label>
        {targetImage && <span>▣ {targetImage.name}</span>}
      </div>
      {targetImage && <label>
        <span>{pl ? "Krótki opis obrazu" : "Short image description"}</span>
        <input value={targetImageDescription} disabled={humanInputDisabled}
          onChange={event => setTargetImageDescription(event.target.value)} />
      </label>}
      <small>{pl ? "Dołącz krótki opis tekstowy dla modeli, które nie odczytują obrazów."
        : "Include a short text description for models that cannot read images."}</small>
      <button className="primary-button" disabled={humanInputDisabled || !targetText.trim() || Boolean(targetImage && !targetImageDescription.trim())}
        onClick={() => void saveTarget()}>
        <LockKeyhole size={14} />{pl ? "Zapisz i zamroź cel" : "Save and lock target"}
      </button>
    </section>}

    {step.kind === "confirm_transmission" && <section className="telepathic-action-box telepathic-human-task">
      <h3>{pl ? "Cel został zamrożony" : "Target locked"}</h3>
      {humanIsSender && currentRound?.target && <p>{currentRound.target.content}</p>}
      <button className="primary-button" disabled={humanInputDisabled}
        onClick={() => void afterHumanAction(() => confirmHumanTelepathicTransmission(engineDeps(), activeSeries.config.seriesId), true)}>
        <RadioTower size={14} />{pl ? "Przekaz gotowy" : "Transmission ready"}
      </button>
    </section>}

    {step.kind === "blind_first" && <section className="telepathic-action-box telepathic-human-task">
      <h3>{pl ? "Pierwsze wrażenia" : "First impressions"}</h3>
      <p>{pl ? "Opisz prostymi słowami pierwsze wrażenia. Możesz wrócić do tej rundy później albo anulować ją bez Revealu."
        : "Describe your first impressions in simple words. You can return to this round later or cancel it without Reveal."}</p>
      <textarea rows={6} aria-label={pl ? "Twoje pierwsze wrażenia" : "Your first impressions"} disabled={humanInputDisabled}
        value={firstBlind} onChange={event => setFirstBlind(event.target.value)} />
      <div className="telepathic-action-row">
        <button className="secondary-button danger-action" disabled={humanInputDisabled}
          onClick={() => void afterHumanAction(() => cancelCurrentTelepathicRoundBeforeReveal(engineDeps(), activeSeries.config.seriesId))}>
          <CircleStop size={14} />{pl ? "Anuluj rundę bez Revealu" : "Cancel round without Reveal"}
        </button>
        <button className="primary-button" disabled={humanInputDisabled || !firstBlind.trim()}
          onClick={() => void afterHumanAction(() => saveHumanTelepathicFirstBlind(engineDeps(), activeSeries.config.seriesId, firstBlind.trim()), true)}>
          {pl ? "Zapisz pierwszy opis" : "Save first description"}
        </button>
      </div>
    </section>}

    {step.kind === "lead_guidance" && <HumanLeadGuidanceForm draftKey={draftScope ?? undefined}
      key={JSON.stringify([activeSeries.config.seriesId, currentRound?.assignment.roundId, step.cycle])}
      cycle={step.cycle} participants={step.activeIds.map(id => ({ id, displayName: participantName(id) }))} pl={pl}
      disabled={humanInputDisabled || unresolvedCalls.length > 0}
      onDecision={decision => void afterHumanAction(() => saveHumanLeadGuidance(engineDeps(), activeSeries.config.seriesId, decision), true)} />}

    {step.kind === "receiver_guidance" && <section className="telepathic-action-box telepathic-human-task">
      <h3>{pl ? "Pytanie od prowadzącego" : "Instruction from lead"} · {step.cycle}/3</h3>
      <p>{step.instruction}</p>
      <textarea aria-label={pl ? "Twoja odpowiedź" : "Your response"} disabled={humanInputDisabled}
        value={guidanceText} onChange={event => setGuidanceText(event.target.value)} />
      <button type="button" className="primary-button" disabled={humanInputDisabled || !guidanceText.trim()}
        onClick={() => void afterHumanAction(() => saveHumanGuidanceResponse(engineDeps(), activeSeries.config.seriesId, guidanceText), true)}>
        {pl ? "Zapisz odpowiedź" : "Save response"}
      </button>
    </section>}

    {step.kind === "blind_second" && <section className="telepathic-action-box telepathic-human-task">
      <h3>{pl ? "Drugie spojrzenie" : "Second look"}</h3>
      <p>{pl ? "Dopisz tylko nowe lub wyraźniejsze wrażenia. Możesz zostawić pole puste."
        : "Add only new or clearer impressions. You can leave the field empty."}</p>
      <blockquote>{step.first}</blockquote>
      <textarea rows={5} aria-label={pl ? "Twoje dalsze wrażenia" : "Your further impressions"} disabled={humanInputDisabled}
        value={secondBlind} onChange={event => setSecondBlind(event.target.value)} />
      <div className="telepathic-action-row">
        <button className="secondary-button danger-action" disabled={humanInputDisabled}
          onClick={() => void afterHumanAction(() => cancelCurrentTelepathicRoundBeforeReveal(engineDeps(), activeSeries.config.seriesId))}>
          <CircleStop size={14} />{pl ? "Anuluj rundę bez Revealu" : "Cancel round without Reveal"}
        </button>
        <button className="primary-button" disabled={humanInputDisabled}
          onClick={() => void afterHumanAction(() => sealHumanTelepathicBlind(engineDeps(), activeSeries.config.seriesId, secondBlind), true)}>
          <Check size={14} />{pl ? "Zamknij opis i przejdź dalej" : "Seal blind and continue"}
        </button>
      </div>
    </section>}

    {step.kind === "reflection" && <section className="telepathic-action-box telepathic-human-task">
      <h3>{pl ? "Twoja refleksja po Revealu" : "Your post-Reveal reflection"}</h3>
      <p>{step.role === "receiver" ? (pl ? "Porównaj zapisane wrażenia z celem. Oddziel potwierdzone zgodności od możliwości. Zachowaj pierwotny zapis."
        : "Compare your saved impressions with the target. Separate confirmed matches from possibilities. Keep the original record.")
        : (pl ? "Możesz krótko opisać, jak wybierałeś i przedstawiałeś cel." : "You can briefly describe how you chose and presented the target.")}</p>
      <textarea rows={6} aria-label={pl ? "Twoja refleksja" : "Your reflection"} disabled={humanInputDisabled}
        value={reflection} onChange={event => setReflection(event.target.value)} />
      <button className="primary-button" disabled={humanInputDisabled}
        onClick={() => void afterHumanAction(() => saveHumanTelepathicReflection(engineDeps(), activeSeries.config.seriesId, reflection), true)}>
        {pl ? "Zapisz refleksję i kontynuuj" : "Save reflection and continue"}
      </button>
    </section>}

    {step.kind === "sharing_consent" && <section className="telepathic-action-box telepathic-human-task">
      <h3>{pl ? "Czy chcesz zobaczyć wypowiedzi innych?" : "Would you like to see others' statements?"}</h3>
      <div className="telepathic-action-row">
        {(["yes", "no"] as const).map(consent => <button type="button" className="secondary-button" disabled={humanInputDisabled} key={consent}
          onClick={() => void afterHumanAction(() => saveHumanTelepathicSharing(engineDeps(), activeSeries.config.seriesId, consent), true)}>
          {consent === "yes" ? (pl ? "Tak" : "Yes") : (pl ? "Nie" : "No")}
        </button>)}
      </div>
    </section>}

    {step.kind === "sharing_comment" && <section className="telepathic-action-box telepathic-human-task">
      <h3>{pl ? "Komentarz po wymianie" : "Comment after sharing"}</h3>
      <p>{step.sharedText}</p>
      <textarea aria-label={pl ? "Twój komentarz" : "Your comment"} disabled={humanInputDisabled}
        value={guidanceText} onChange={event => setGuidanceText(event.target.value)} />
      <button type="button" className="primary-button" disabled={humanInputDisabled}
        onClick={() => void afterHumanAction(() => saveHumanTelepathicSharing(engineDeps(), activeSeries.config.seriesId, "yes", guidanceText), true)}>
        {pl ? "Zapisz i kontynuuj" : "Save and continue"}
      </button>
    </section>}
  </> : undefined;

  const completed = activeSeries.status === "completed" &&
    (activeSeries.finalization === "completed" || !activeSeries.finalization && activeSeries.config.participants
      .filter(item => item.kind === "ai").every(item => Object.hasOwn(activeSeries.finalReflections, item.id)));
  const status = activeSeries.archivedAt ? (pl ? "Zarchiwizowana" : "Archived")
    : stopping ? (pl ? "Zatrzymywanie…" : "Stopping…")
    : presentation === "other" ? (pl ? "Praca trwa w innym oknie" : "Work is running in another window")
    : presentation === "checking" ? (pl ? "Sprawdzanie stanu wykonania" : "Checking execution state")
    : presentation === "waiting" ? (pl ? "Oczekiwanie na odpowiedź" : "Waiting for response")
    : busy ? (pl ? "Praca trwa…" : "Work is running…")
    : hasHumanAction ? (pl ? "Twoja kolej" : "Your turn") : activeSeries.status === "completed" && !completed ? (pl ? "Oczekuje na refleksje końcowe" : "Awaiting final reflections")
    : telepathicStatusLabel(activeSeries.status, pl);
  const roundTopic = visibleRound?.topic;
  const events = activeSeries.transcript ?? [];
  const heading = <TelepathicHeading pl={pl} status={status} complete={completed}
    detail={`${activeSeries.config.participants.map(item => item.displayName).join(" · ")} · ${pl ? "runda" : "round"} ${fallbackVisibleRound?.assignment.roundNumber ?? "—"}/${activeSeries.rounds.length}`}
    actions={<>
      <button className="secondary-button" disabled={busy} onClick={() => void refreshSeries()}><RefreshCw size={14} />{pl ? "Odśwież" : "Refresh"}</button>
      <button className="secondary-button" disabled={busy || unavailable} onClick={() => {
        detailGeneration.current++; setActiveSeries(null); setViewRoundId(null); setError(null);
      }}>{pl ? "Nowa wymiana" : "New exchange"}</button>
    </>} />;

  return <TelepathicWorkspace heading={heading} history={historyPanel} sidebar={<TelepathicSeriesSummary pl={pl}
    workspaceName={workspace.name} completedRounds={activeSeries.rounds.filter(round => round.status === "completed").length}
    totalRounds={activeSeries.rounds.length} participantCount={activeSeries.config.participants.length} />}>
    {activeSeries.metrics&&<TelepathicMetrics pl={pl} metrics={activeSeries.metrics} actions={<TelepathicSeriesActions pl={pl} busy={busy} stopping={stopping} unavailable={unavailable} recovery={showRecoveryActions} awaitingHuman={hasHumanAction && unresolvedCalls.length === 0 && !checkpointFailure} uncertain={unresolvedCalls.length > 0} resumeBlocked={!recoveryDecision.canResume} resumeReason={telepathicRecoveryMessage(recoveryDecision, pl)} canRetry={Boolean(activeSeries.manualRetryCallId) && !checkpointFailure} onRetry={() => void execute(async () => { await authorizeTelepathicStepRetry(engineDeps(), activeSeries.config.seriesId, activeSeries.manualRetryCallId!); return advanceTelepathicConversationSeries(engineDeps(), activeSeries.config.seriesId); })} onStop={stopSeries} onResume={resumeSeries} onEnd={endSeries}/>}/>}

    {!activeSeries.archivedAt && activeSeries.status !== "cancelled" && activeSeries.status !== "completed" &&
      <TelepathicRecoveryPolicy pl={pl} automatic={activeSeries.config.recoveryPolicy?.mode === "automatic"}
        disabled={busy || unavailable || checkpointFailure} onChange={value => void execute(() => setTelepathicRecoveryPolicy(engineDeps(), activeSeries.config.seriesId, value))} />}

    {visibleRound && <TelepathicRound pl={pl} seriesId={activeSeries.config.seriesId} round={visibleRound}
      rounds={activeSeries.rounds} activeRoundIndex={activeSeries.currentRoundIndex} seriesCancelled={activeSeries.status === "cancelled"}
      participants={activeSeries.config.participants}
      events={activeSeries.transcript ?? legacyEvents(activeSeries)} legacy={activeSeries.legacyTranscript} locked={busy || unavailable}
      onRoundChange={id => setViewRoundId(id === fallbackVisibleRound?.assignment.roundId ? null : id)} callPresentation={callPresentation} humanAction={humanAction}
      topic={roundTopic ? topicLabel(roundTopic, pl) : undefined} />}

    {(activeSeries.status !== "completed" || Object.keys(activeSeries.finalReflections).length < activeSeries.config.participants.filter(p=>p.kind==="ai").length) && activeSeries.status !== "blocked" && activeSeries.status !== "cancelled" && !showRecoveryActions && step.kind === "none" && <button className="primary-button telepathic-start" disabled={busy || unavailable||Boolean(activeSeries.archivedAt)||unresolvedCalls.length>0} onClick={() => void execute(() => activeSeries.status==="completed" ? runTelepathicFinalReflections(engineDeps(),activeSeries.config.seriesId) : advanceTelepathicConversationSeries(engineDeps(), activeSeries.config.seriesId))}><Play size={15} />{pl ? "Kontynuuj / Resume" : "Continue / Resume"}</button>}

    {Object.keys(activeSeries.finalReflections).length > 0 && <TelepathicFinalReflections pl={pl}
      seriesId={activeSeries.config.seriesId} leadId={activeSeries.plan.rounds[0]?.senderParticipantId ?? ""}
      participants={activeSeries.config.participants} events={events} callPresentation={callPresentation} />}
      <ExportMenu key={activeSeries.config.seriesId} pl={pl} label={pl?"Zapisz wymianę":"Save exchange"} disabled={busy}
        rows={()=>thinkingRows(activeSeries.config.seriesId)} save={t=>saveSeriesDocument(activeSeries.config.seriesId,t)}/>

    {presentation === "recovery" && <section className="panel telepathic-action-box telepathic-blocked-resolution"><h3>{pl ? "Seria zatrzymana" : "Series blocked"}</h3>{activeSeries.repetitionStopped && <p>{pl ? "Wykryto zapętlenie odpowiedzi. Nie przyjęto niepełnego wyniku." : "Response repetition detected. The incomplete output was not accepted."}</p>}<p>{leadDecisionErrorMessage(activeSeries.rounds[activeSeries.currentRoundIndex]?.blockedReason ?? (pl ? "Wynik wywołania nie został potwierdzony." : "The provider result was not confirmed."),pl)}</p>{unresolvedCalls.length > 0 && recoveryDecision.needsManualResolution ? <><p>{pl ? "Co najmniej jedno wywołanie providera ma niepewny wynik po wysłaniu. Program nie ponowi go sam. Jeżeli świadomie uznasz tę próbę za nieudaną, możesz pozwolić zwykłemu Resume zdecydować, czy pozostała jeszcze bezpieczna próba." : "At least one provider call has an uncertain result after dispatch. The program will not retry it automatically. If you explicitly treat that attempt as failed, normal Resume can decide whether a safe attempt remains."}</p>{unresolvedCalls.map((call) => <div className="telepathic-uncertain-call" key={call.id}><span><strong>{telepathicStageLabel(call.callStage,pl)}</strong><small>{call.participantId} · attempt {call.technicalAttempt} · {call.status}</small></span><button className="secondary-button" disabled={busy || unavailable} onClick={() => void execute(() => allowRetryForUncertainTelepathicCall(engineDeps(), activeSeries.config.seriesId, call.id))}>{call.technicalAttempt<2?(pl ? "Zezwól na ponowienie" : "Allow retry"):(pl?"Rozstrzygnij wyczerpaną próbę":"Resolve exhausted attempt")}</button></div>)}</> : null}</section>}
    {error && <div className="provider-error">{leadDecisionErrorMessage(error,pl)}</div>}
  </TelepathicWorkspace>;
}
