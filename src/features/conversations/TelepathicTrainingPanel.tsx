import { beginAutomaticRun } from "../../application/automaticRun";
import { newRunGenerationSettings } from "../../providers/customCompatibility";
import { useTelepathicCheckpointRefresh } from "../../components/useTelepathicCheckpointRefresh";
import { telepathicManualRetryCandidate } from "../../telepathicExchange/recovery";
import { authorizeTelepathicStepRetry } from "../../telepathicExchange/engine";
import { TelepathicRecoveryPolicy } from "../../components/TelepathicRecoveryPolicy";
import { AUTOMATIC_TELEPATHIC_RECOVERY, blockTelepathicRecoveryForCheckpoint, telepathicRecoveryDecision, telepathicRecoveryMessage } from "../../telepathicExchange/recovery";
import { setTelepathicRecoveryPolicy, revalidateTelepathicConfiguration, isCheckpointFailure } from "../../telepathicExchange/engine";
import { leadDecisionErrorMessage } from "../../telepathicExchange/leadDecisionResponse";
import { TelepathicSeriesActions } from "../../components/TelepathicSeriesActions";
import { useTelepathicExecution, telepathicExecutionStore, createTelepathicConfigurationCheckSchedule } from "../../components/useTelepathicExecution";
import type { TelepathicLocalExecution } from "../../telepathicExchange/executionPresentation";
import { useTelepathicHistory } from "../../components/useTelepathicHistory";
import { TelepathicSetupStep } from "../../components/TelepathicSetupStep";
import { useTelepathicSetupConfirmation } from "../../components/useTelepathicSetupConfirmation";
import { telepathicStageLabel } from "../../telepathicExchange/stageLabels";
import { visibleTranscript } from "../../telepathicExchange/transcript";
import { TelepathicHistory } from "../../components/TelepathicHistory";
import { TelepathicFinalReflections, TelepathicRound } from "./TelepathicRound";
import { TelepathicHeading, TelepathicPlan, TelepathicRules, TelepathicSeriesSummary, TelepathicWorkspace, topicLabel } from "./TelepathicWorkspace";
import { TelepathicMetrics } from "../../components/TelepathicMetrics";
import { telepathicRuntimeMetrics } from "../../telepathicExchange/runtimeMetrics";
import { setTelepathicArchived } from "../../telepathicExchange/archive";
import { ExportMenu } from "../../components/ExportMenu";
import { telepathicThinkingRows } from "../../telepathicExchange/export";
import { saveTelepathicDocument } from "../../exports/telepathy";
import { LEAD_INSTRUCTION_VERSION } from "../../telepathicExchange/leadGuidance";
import { Play, Users } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { aiIsBeDisplayName } from "../../domain/isBeIdentity";
import { resolveSessionLanguage } from "../../domain/localization";
import { listEligibleViewerIdentities, preferredViewerIdentityId, viewerIdentityLabel, type EligibleViewerIdentity } from "../../aiCenter/viewerIdentitySelection";
import { resolveTechnicalWorkspaceForProfile } from "../../application/technicalWorkspace";
import { profileGenerationDefaults } from "../../profileViewerDefaults";
import type { getCopy } from "../../i18n";
import type { AppRepository } from "../../storage/repository";
import type { AppSettings, Profile, Workspace } from "../../types";
import {
  allowRetryForUncertainTelepathicCall,
  resumeBlockedTelepathicSeries,
  endTelepathicSeries,
  runNextTelepathicAiRound,
  runTelepathicFinalReflections,
  unresolvedTelepathicProviderCalls,
  type TelepathicExchangeEngineDependencies,
} from "../../telepathicExchange/engine";
import { planTelepathicSeries } from "../../telepathicExchange/planner";
import { resolveTelepathicAiRouteFromRepository } from "../../telepathicExchange/providerGateway";
import { createTelepathicAiTrainingSeries } from "../../telepathicExchange/training";
import { telepathicTrainingTargetCodeSummary } from "../../telepathicExchange/trainingTargetCode";
import type { TelepathicParticipant, TelepathicSeriesConfig, TelepathicSeriesState, TelepathicTopic } from "../../telepathicExchange/types";

interface Props {
  copy: ReturnType<typeof getCopy>;
  settings: AppSettings;
  profiles: Profile[];
  workspaces: Workspace[];
  repository: AppRepository | null;
  onBusyChange?: (busy: boolean) => void;
}

type IdentitySelections = Record<string, string>;


function stateLabel(status: TelepathicSeriesState["status"], pl: boolean): string {
  const labels: Record<TelepathicSeriesState["status"], [string, string]> = {
    ready: ["Gotowy", "Ready"], running: ["W trakcie", "Running"], paused: ["Wstrzymany", "Paused"], completed: ["Zakończony", "Completed"], cancelled: ["Zakończony bez wznowienia", "Ended without resume"], blocked: ["Zablokowany", "Blocked"],
  };
  return labels[status][pl ? 0 : 1];
}

export function TelepathicTrainingPanel({ settings, profiles, workspaces, repository, onBusyChange }: Props) {
  const pl = settings.interfaceLanguage === "pl";
  const language = resolveSessionLanguage(settings.interfaceLanguage, settings.sessionLanguage);
  const [eligibleByProfile, setEligibleByProfile] = useState<Record<string, EligibleViewerIdentity[]>>({});
  const [selectedProfileIds, setSelectedProfileIds] = useState<string[]>([]);
  const [identitySelections, setIdentitySelections] = useState<IdentitySelections>({});
  const [leadProfileId,setLeadProfileId] = useState("");
  const stopController = useRef<AbortController | null>(null);
  const [stopping, setStopping] = useState(false);
  const [roundCount, setRoundCount] = useState(3);
  const [topic, setTopic] = useState<TelepathicTopic>("any");
  const [discloseTopic, setDiscloseTopic] = useState(false);
  const [automaticRecovery, setAutomaticRecovery] = useState(true);
  const [activeSeries, setActiveSeries] = useState<TelepathicSeriesState | null>(null);
  const history = useTelepathicHistory(repository, "ai_ai_training");
  const detailGeneration = useRef(0);
  useEffect(() => () => { detailGeneration.current++; }, [repository, profiles, language]);
  const [busy, setBusy] = useState(false);
  const [execution, setExecution] = useState<TelepathicLocalExecution | null>(null);
  const configurationChecks = useRef(createTelepathicConfigurationCheckSchedule());
  const checkpointRefresh = useRef<(id: string) => Promise<void>>(async () => {});
  const { presentation, callPresentation, unavailable } = useTelepathicExecution(repository, activeSeries, activeSeries ? unresolvedTelepathicProviderCalls(activeSeries) : [], execution, seriesId => checkpointRefresh.current(seriesId), async seriesId => {
    if (!activeSeries?.recoveryBlock || !["blocked", "paused"].includes(activeSeries.status) || activeSeries.archivedAt) { configurationChecks.current.reset(); return; }
    if (busy || unavailable || checkpointFailure || activeSeries.config.seriesId !== seriesId || !configurationChecks.current.due(seriesId)) return;
    await withBusy(async () => {
      const checked = await revalidateTelepathicConfiguration(engineDeps(), seriesId);
      if (!checked.recoveryBlock && checked.status === "blocked" && checked.config.recoveryPolicy?.mode === "automatic" && telepathicRecoveryDecision(checked).canResume) return continueTraining(seriesId);
      return checked;
    }, seriesId);
  });
  const [error, setError] = useState<string | null>(null);
  const [checkpointFailure, setCheckpointFailure] = useState(false);
  const [viewRoundId, setViewRoundId] = useState<string | null>(null);
  const runGuard = useRef(false);
  const pauseRequested = useRef(false);
  const showRecoveryActions = Boolean(activeSeries && !activeSeries.archivedAt && activeSeries.status !== "cancelled" && (unresolvedTelepathicProviderCalls(activeSeries).length > 0 || activeSeries.status === "paused" || activeSeries.status === "blocked" || activeSeries.status === "completed" && Object.keys(activeSeries.finalReflections).length < activeSeries.config.participants.filter(p => p.kind === "ai").length));
  const stopSeries = () => { if (!busy || stopping) return; pauseRequested.current = true; setStopping(true); stopController.current?.abort(new DOMException("Stopped by user", "AbortError")); };
  const recoveryDecision = activeSeries ? blockTelepathicRecoveryForCheckpoint(telepathicRecoveryDecision(activeSeries), checkpointFailure) : null;
  const resumeSeries = () => { if (!activeSeries || busy || unavailable || !recoveryDecision?.canResume) return; void runRemaining(); };
  const endSeries = () => { if (!activeSeries || busy || unavailable) return; void withBusy(() => endTelepathicSeries(engineDeps(), activeSeries.config.seriesId), activeSeries.config.seriesId); };

  const activeSeriesIdRef = useRef<string | null>(null);
  const refreshGenerationRef = useRef(0);

  useEffect(() => () => { stopController.current?.abort(new DOMException("Telepathic view closed", "AbortError")); onBusyChange?.(false); }, [onBusyChange]);

  const applyActiveSeries = (state: TelepathicSeriesState | null, resetRound = false) => {
    refreshGenerationRef.current += 1;
    const seriesId = state?.config.seriesId ?? null;
    if (resetRound || activeSeriesIdRef.current !== seriesId) setViewRoundId(null);
    activeSeriesIdRef.current = seriesId;
    setActiveSeries(state ? structuredClone(state) : null);
  };

  const refreshHistory = history.reset;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!repository) return;
      const epoch = ++detailGeneration.current;
      const [configs, models, page] = await Promise.all([
        repository.listProviderConfigs(),
        repository.listProviderModels(),
        history.reset(),
      ]);
      const entries = await Promise.all(profiles.map(async (profile) => [profile.id, await listEligibleViewerIdentities({ repository, profileId: profile.id, language, providerConfigs: configs, models })] as const));
      if (cancelled) return;
      setEligibleByProfile(Object.fromEntries(entries));
      if (!page) return;
      const recent = await history.recentActive(page);
      if (cancelled || epoch !== detailGeneration.current) return;
      const state = recent ? await repository.getTelepathicSeries(recent.seriesId) : null;
      if (!cancelled && epoch === detailGeneration.current) {
        if (state && state.config.mode !== "ai_ai_training") throw new Error("Training series not found.");
        applyActiveSeries(state);
      }

    })().catch((cause) => { if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { cancelled = true; };
  }, [repository, profiles, language]);

  const refresh = useTelepathicCheckpointRefresh({
    repository,
    seriesId: activeSeries?.config.seriesId,
    workspaceId: activeSeries?.config.seriesWorkspaceId,
    working: busy || presentation === "other",
    revision: refreshGenerationRef,
    read: id => repository!.getTelepathicSeries(id),
    apply: setActiveSeries,
  });
  checkpointRefresh.current = id => refresh.current(id);

  const selected = useMemo(() => selectedProfileIds.map((profileId) => {
    const profile = profiles.find((item) => item.id === profileId);
    const workspace = resolveTechnicalWorkspaceForProfile(workspaces, profileId);
    const identityId = identitySelections[profileId];
    const eligible = (eligibleByProfile[profileId] ?? []).find((item) => item.identity.id === identityId);
    return profile && workspace && eligible ? { profile, workspace, eligible } : null;
  }).filter((item): item is { profile: Profile; workspace: Workspace; eligible: EligibleViewerIdentity } => Boolean(item)), [selectedProfileIds, profiles, workspaces, identitySelections, eligibleByProfile]);

  const configReady = selectedProfileIds.length >= 2 && selectedProfileIds.length <= 6 && selected.length === selectedProfileIds.length;
  const setup = useTelepathicSetupConfirmation(
    JSON.stringify({ selectedProfileIds, selected, language }), configReady,
    leadProfileId, selectedProfileIds.includes(leadProfileId) && selected.some(item => item.profile.id === leadProfileId), repository);
  const editParticipants = () => { setup.editParticipants(); setLeadProfileId(""); };
  const previewConfig = useMemo<TelepathicSeriesConfig | null>(() => {
    if (!configReady || !setup.leadConfirmed) return null;
    const seriesWorkspaceId = selected[0]?.workspace.id;
    if (!seriesWorkspaceId) return null;
    const participants: TelepathicParticipant[] = selected.map(({ profile, workspace, eligible }) => ({
      id: `ai:${profile.id}`,
      kind: "ai",
      displayName: aiIsBeDisplayName(profile),
      ai: {
        profileId: profile.id,
        profileName: aiIsBeDisplayName(profile),
        workspaceId: workspace.id,
        aiIdentityId: eligible.identity.id,
        providerConfigId: eligible.providerConfig.id,
        credentialId: eligible.providerConfig.credentialId,
        credentialFingerprint: eligible.identity.credentialFingerprint,
        modelId: eligible.model.modelId,
        route: eligible.model.route,
          generationSettings: newRunGenerationSettings(eligible.providerConfig, {}),
      },
    }));
    return { schemaVersion: 1, seriesId: "preview", seriesWorkspaceId, mode: "ai_ai_training", recoveryPolicy: { ...AUTOMATIC_TELEPATHIC_RECOVERY, mode: automaticRecovery ? "automatic" : "manual" }, language, participants, roundCount, topic, discloseTopicToReceivers: discloseTopic, protocolVersion:"fixed_lead_v1",leadInstructionVersion:LEAD_INSTRUCTION_VERSION,maxGuidanceCycles:3,senderPolicy: { kind: "fixed_ai",participantId: `ai:${leadProfileId}` } };
  }, [configReady, selected, language, roundCount, topic, discloseTopic,automaticRecovery,leadProfileId,setup.leadConfirmed]);

  const schedule = useMemo(() => previewConfig ? planTelepathicSeries(previewConfig).rounds.map((round) => ({ ...round, sender: previewConfig.participants.find((item) => item.id === round.senderParticipantId)?.displayName ?? round.senderParticipantId })) : [], [previewConfig]);

  const engineDeps = (): TelepathicExchangeEngineDependencies => {
    if (!repository) throw new Error("Repository is not ready.");
    return {
      store: telepathicExecutionStore(repository, (seriesId, callIds) => {
        setExecution(current => current?.seriesId === seriesId ? { ...current, preexistingCallIds: callIds } : current);
      }),
      signal: stopController.current?.signal,
      resolveRoute: async (participant) => {
        if (!participant.ai) throw new Error("AI route snapshot is missing.");
        const liveProfile = profiles.find((item) => item.id === participant.ai!.profileId) ?? null;
        const model = (await repository.listProviderModels(participant.ai.providerConfigId)).find((item) => item.modelId === participant.ai!.modelId && item.route === participant.ai!.route) ?? null;
        if (!liveProfile || !model) throw new Error("Telepathic Training participant Profile or model route is no longer available.");
        return resolveTelepathicAiRouteFromRepository({ repository, participant, requestedSettings: profileGenerationDefaults(liveProfile, model) });
      },
    };
  };

  const withBusy = async (
    task: () => Promise<TelepathicSeriesState | void>,
    recoverySeriesId?: string,
    applyResult = true,
  ): Promise<TelepathicSeriesState | null> => {
    if (runGuard.current) return null;
    if (recoverySeriesId === activeSeries?.config.seriesId && unavailable) return null;
    detailGeneration.current++;
    runGuard.current = true;
    stopController.current = new AbortController();
    const endAutomatic = beginAutomaticRun(stopController.current.signal);
    setStopping(false);
    onBusyChange?.(true);
    setBusy(true);
    setExecution(recoverySeriesId ? { seriesId: recoverySeriesId, preexistingCallIds: activeSeries?.providerCalls.map(call => call.id) ?? [] } : null);
    setError(null);
    try {
      const state = await task();
      if (state && applyResult) applyActiveSeries(state);
      await refreshHistory();
      return state ?? null;
    } catch (cause) {
      setCheckpointFailure(isCheckpointFailure(cause));
      setError(cause instanceof Error ? cause.message : String(cause));
      const seriesId = recoverySeriesId ?? activeSeriesIdRef.current;
      if (repository && seriesId && applyResult) {
        const persisted = await repository.getTelepathicSeries(seriesId).catch(() => null);
        if (persisted) applyActiveSeries(persisted);
      }
      await refreshHistory().catch(() => undefined);
      return null;
    } finally {
      runGuard.current = false;
      endAutomatic();
      stopController.current = null;
      setStopping(false);
      setExecution(null);
      setBusy(false);
      onBusyChange?.(false);
    }
  };

  const startTraining = async () => {
    setCheckpointFailure(false);
    if (!repository || !previewConfig || !setup.leadConfirmed || busy) return;
    const seriesId = `telepathic-training-${crypto.randomUUID()}`;
    const config: TelepathicSeriesConfig = { ...structuredClone(previewConfig), seriesId, participants: previewConfig.participants.map((item) => ({ ...structuredClone(item), id: `ai:${item.ai!.profileId}` })) };
    pauseRequested.current = false;
    await withBusy(async () => {
      let current = await createTelepathicAiTrainingSeries({ repository, config });
      applyActiveSeries(current, true);
      while (current.status !== "completed" && current.status !== "cancelled") {
        stopController.current?.signal.throwIfAborted();
        current = await runNextTelepathicAiRound(engineDeps(), current.config.seriesId);
        applyActiveSeries(current);
        if (pauseRequested.current && current.status !== "completed") break;
      }
      return current;
    }, seriesId);
  };

  const continueTraining = async (seriesId: string): Promise<TelepathicSeriesState> => {
      let current = await repository!.getTelepathicSeries(seriesId);
      if (!current || current.config.mode !== "ai_ai_training") throw new Error("Telepathic Training series not found.");
      if (current.status === "blocked") current = await resumeBlockedTelepathicSeries(engineDeps(), current.config.seriesId);
      while (current.status !== "completed" && current.status !== "cancelled") {
        stopController.current?.signal.throwIfAborted();
        if (current.status === "blocked") throw new Error(pl ? "Trening jest zablokowany i wymaga rozstrzygnięcia operatora." : "Training is blocked and requires operator resolution.");
        current = await runNextTelepathicAiRound(engineDeps(), current.config.seriesId);
        applyActiveSeries(current);
        if (pauseRequested.current && current.status !== "completed") break;
      }
      if (current.status === "completed" && Object.keys(current.finalReflections).length < current.config.participants.filter(p=>p.kind==="ai").length) current=await runTelepathicFinalReflections(engineDeps(),current.config.seriesId);
      return current;
  };
  const runRemaining = async () => {
    if (!activeSeries || !repository || activeSeries.archivedAt) return;
    pauseRequested.current = false;
    await withBusy(() => continueTraining(activeSeries.config.seriesId), activeSeries.config.seriesId);
  };

  const openSeries = async (seriesId: string) => {
    if (!repository || busy) return;
    const epoch = ++detailGeneration.current;
    try {
      const state = await repository.getTelepathicSeries(seriesId);
      if (epoch !== detailGeneration.current) return;
      if (!state || state.config.mode !== "ai_ai_training") throw new Error("Training series not found.");
      setCheckpointFailure(false); applyActiveSeries(state, true); setError(null);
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


  const recoverBlocked = async () => {
    if (!activeSeries || activeSeries.archivedAt) return;
    await withBusy(() => resumeBlockedTelepathicSeries(engineDeps(), activeSeries.config.seriesId), activeSeries.config.seriesId);
  };

  const resolveUncertain = async (callId: string) => {
    if (!activeSeries || activeSeries.archivedAt) return;
    await withBusy(() => allowRetryForUncertainTelepathicCall(engineDeps(), activeSeries.config.seriesId, callId), activeSeries.config.seriesId);
  };

  const runFinal = async () => {
    if (!activeSeries || activeSeries.archivedAt) return;
    await withBusy(() => runTelepathicFinalReflections(engineDeps(), activeSeries.config.seriesId), activeSeries.config.seriesId);
  };

  const selectProfile = (profileId: string, checked: boolean) => {
    if (busy || setup.participantsConfirmed) return;
    setSelectedProfileIds((current) => checked ? (current.includes(profileId) ? current : [...current, profileId].slice(0, 6)) : current.filter((id) => id !== profileId));
    if (!checked) {
      setIdentitySelections((current) => { const next = { ...current }; delete next[profileId]; return next; });
      return;
    }
    const eligible = eligibleByProfile[profileId] ?? [];
    setIdentitySelections((current) => ({ ...current, [profileId]: eligible.length === 1 ? eligible[0].identity.id : preferredViewerIdentityId(eligible, profiles.find((item) => item.id === profileId)?.defaultViewerModelId) }));
  };

  const currentViewRound = activeSeries?.rounds.find((round) => round.assignment.roundId === viewRoundId) ?? activeSeries?.rounds[Math.min(activeSeries.currentRoundIndex, Math.max(0, activeSeries.rounds.length - 1))] ?? null;
  const unresolved = activeSeries && !activeSeries.archivedAt ? unresolvedTelepathicProviderCalls(activeSeries) : [];
  const events = useMemo(() => activeSeries ? visibleTranscript(activeSeries) : [], [activeSeries]);

  if (!repository) return <section className="panel"><p>{pl ? "Repozytorium nie jest gotowe." : "Repository is not ready."}</p></section>;

  const thinkingRows = async (id:string) => {
    const record = await repository.getTelepathicSeries(id);
    return record ? telepathicThinkingRows(record) : [];
  };
  const saveSeriesDocument = (id:string, thinking=false) => void withBusy(async()=>{
    const record=await repository.getTelepathicSeries(id);
    if(record) await saveTelepathicDocument(record,thinking);
  });
  const historyPanel = <TelepathicHistory sessionKind="exchange" pl={pl} busy={busy} activeId={activeSeries?.config.seriesId}
    scope={pl ? "Serie AI ↔ AI ze wszystkich przestrzeni RV" : "AI ↔ AI series across RV Workspaces"}
    items={history.items.map(item => ({id:item.seriesId,name:item.participantNames.join(" · "),kind:"AI ↔ AI",roundCount:item.roundCount,status:stateLabel(item.status,pl),updatedAt:item.updatedAt,archivedAt:item.archivedAt}))}
    loading={history.loading} error={history.error} hasMore={Boolean(history.nextCursor)} onLoadMore={()=>void history.loadMore()} onRetry={()=>void retryHistory()}
    onOpen={id=>void openSeries(id)} rows={thinkingRows} onSave={saveSeriesDocument}
    onArchive={(id,archived)=>void withBusy(()=>setTelepathicArchived(repository,id,archived),id,false).then(state=>{if(state){history.remove(id);if(activeSeriesIdRef.current===id)applyActiveSeries(null);}})}/>;
  const completed = activeSeries?.status === "completed" &&
    (activeSeries.finalization === "completed" || !activeSeries.finalization && activeSeries.config.participants
      .filter(item => item.kind === "ai").every(item => Object.hasOwn(activeSeries.finalReflections, item.id)));
  const status = !activeSeries ? undefined : activeSeries.archivedAt ? (pl ? "Zarchiwizowana" : "Archived")
    : stopping ? (pl ? "Zatrzymywanie…" : "Stopping…")
    : presentation === "other" ? (pl ? "Praca trwa w innym oknie" : "Work is running in another window")
    : presentation === "checking" ? (pl ? "Sprawdzanie stanu wykonania" : "Checking execution state")
    : presentation === "waiting" ? (pl ? "Oczekiwanie na odpowiedź" : "Waiting for response")
    : busy ? (pl ? "Wymiana trwa…" : "Exchange is running…") : activeSeries.status === "completed" && !completed ? (pl ? "Oczekuje na refleksje końcowe" : "Awaiting final reflections")
    : stateLabel(activeSeries.status, pl);
  const owningWorkspace = activeSeries ? workspaces.find(item => item.id === activeSeries.config.seriesWorkspaceId)?.name
    ?? activeSeries.config.seriesWorkspaceId : selected[0]?.workspace.name;
  const heading = <TelepathicHeading pl={pl} aiOnly status={status} complete={completed}
    detail={activeSeries ? `${activeSeries.config.participants.map(item => item.displayName).join(" · ")} · ${pl ? "runda" : "round"} ${Math.min(activeSeries.currentRoundIndex + 1, activeSeries.rounds.length)}/${activeSeries.rounds.length}` : undefined}
    actions={activeSeries && <button className="secondary-button" disabled={busy || unavailable} onClick={() => {
      detailGeneration.current++; applyActiveSeries(null); setError(null);
    }}>{pl ? "Nowa wymiana" : "New exchange"}</button>} />;
  return <TelepathicWorkspace heading={heading} history={historyPanel}
    sidebar={activeSeries ? <TelepathicSeriesSummary pl={pl} workspaceName={owningWorkspace ?? activeSeries.config.seriesWorkspaceId}
      completedRounds={activeSeries.rounds.filter(round => round.status === "completed").length}
      totalRounds={activeSeries.rounds.length} participantCount={activeSeries.config.participants.length}>
      <details>
        <summary>{pl ? "Zamrożona pamięć Viewera" : "Frozen Viewer memory"}</summary>
        <ul>{activeSeries.config.participants.map(item => <li key={item.id}>
          {item.displayName} · FG {item.fieldGuide ? `v${item.fieldGuide.version}` : "—"} · VN {item.viewerNotes ? `v${item.viewerNotes.version}` : "—"}
        </li>)}</ul>
      </details>
      <small>{pl ? "Zapisana preferencja kodu celu" : "Frozen target code preference"} · {telepathicTrainingTargetCodeSummary(activeSeries.config, pl)}</small>
    </TelepathicSeriesSummary> : <TelepathicPlan pl={pl} schedule={schedule} workspaceName={owningWorkspace} />}>
    {!activeSeries && <>
      <TelepathicSetupStep step={1} pl={pl} valid={configReady} confirmed={setup.participantsConfirmed} busy={busy} onConfirm={() => { setLeadProfileId(""); setup.confirmParticipants(); }} onEdit={editParticipants}><div className="telepathic-section-heading"><div><Users size={18} /><span><strong>{pl ? "Uczestnicy AI" : "AI participants"}</strong><small>{pl ? "Wybierz od 2 do 6 różnych Profili AI. Każdy używa własnego RV Workspace i własnej trasy Viewera." : "Choose 2 to 6 distinct AI Profiles. Each uses its own RV Workspace and Viewer route."}</small></span></div></div><div className="telepathic-profile-list">{profiles.map((profile) => {
        const workspace = resolveTechnicalWorkspaceForProfile(workspaces, profile.id);
        const eligible = eligibleByProfile[profile.id] ?? [];
        const checked = selectedProfileIds.includes(profile.id);
        const selectedIdentity = identitySelections[profile.id] ?? "";
        return <article className="telepathic-profile-row" key={profile.id}><label className="telepathic-profile-toggle"><input type="checkbox" checked={checked} disabled={busy || unavailable || !workspace || !eligible.length || (!checked && selectedProfileIds.length >= 6)} onChange={(event) => selectProfile(profile.id, event.target.checked)} /><span><strong>{aiIsBeDisplayName(profile)}</strong><small>{!workspace ? (pl ? "Brak aktywnego RV Workspace" : "No active RV Workspace") : !eligible.length ? (pl ? "Brak dostępnej tożsamości Viewera" : "No available Viewer identity") : `${workspace.name} · ${eligible.length} route`}</small></span></label>{checked && <label><span>{pl ? "Tożsamość / trasa" : "Identity / route"}</span><select value={selectedIdentity} onChange={(event) => setIdentitySelections((current) => ({ ...current, [profile.id]: event.target.value }))}><option value="">{pl ? "Wybierz trasę" : "Select route"}</option>{eligible.map((item) => <option value={item.identity.id} key={item.identity.id}>{viewerIdentityLabel(item, language)}</option>)}</select></label>}</article>;
      })}</div></TelepathicSetupStep>

      <TelepathicSetupStep step={2} pl={pl} enabled={setup.participantsConfirmed} valid={selected.some(item => item.profile.id === leadProfileId)} confirmed={setup.leadConfirmed} busy={busy} onConfirm={setup.confirmLead} onEdit={setup.editLead}>
        <label><span>{pl ? "Wybierz prowadzącego" : "Select lead"}</span><select value={leadProfileId} onChange={event => setLeadProfileId(event.target.value)}>
          <option value="">{pl ? "Wybierz prowadzącego" : "Select lead"}</option>{selected.map(item => <option key={item.profile.id} value={item.profile.id}>{aiIsBeDisplayName(item.profile)}</option>)}
        </select></label>
      </TelepathicSetupStep>
      <TelepathicRules pl={pl} disabled={busy || unavailable} roundCount={roundCount} maxRounds={50} topic={topic}
        discloseTopic={discloseTopic} automatic={automaticRecovery} onRounds={setRoundCount} onTopic={setTopic}
        onDisclose={setDiscloseTopic} onRecovery={setAutomaticRecovery}>
        {!previewConfig && <small>{!configReady
          ? (pl ? "Wybierz 2–6 Profili z poprawnym RV Workspace i trasą Viewera." : "Select 2–6 Profiles with a valid RV Workspace and Viewer route.")
          : !setup.participantsConfirmed ? (pl ? "Zatwierdź uczestników." : "Confirm participants.")
          : (pl ? "Wybierz i zatwierdź prowadzącego." : "Choose and confirm the lead.")}</small>}
        <button className="primary-button telepathic-start" disabled={!previewConfig || busy || unavailable} onClick={() => void startTraining()}>
          <Play size={15} />{pl ? "Rozpocznij wymianę" : "Start exchange"}
        </button>
      </TelepathicRules>
    </>}

    {activeSeries && <>
      <TelepathicMetrics metrics={telepathicRuntimeMetrics(activeSeries)} pl={pl} actions={<TelepathicSeriesActions pl={pl} busy={busy} stopping={stopping} unavailable={unavailable} recovery={showRecoveryActions} uncertain={unresolved.length > 0} resumeBlocked={!recoveryDecision?.canResume} resumeReason={recoveryDecision ? telepathicRecoveryMessage(recoveryDecision, pl) : undefined} canRetry={Boolean(telepathicManualRetryCandidate(activeSeries)) && !checkpointFailure} onRetry={() => void withBusy(async () => { await authorizeTelepathicStepRetry(engineDeps(), activeSeries.config.seriesId, telepathicManualRetryCandidate(activeSeries)!.id); return continueTraining(activeSeries.config.seriesId); }, activeSeries.config.seriesId)} onStop={stopSeries} onResume={resumeSeries} onEnd={endSeries}/>}/>
      {!activeSeries.archivedAt && activeSeries.status !== "cancelled" && activeSeries.status !== "completed" && <TelepathicRecoveryPolicy pl={pl} automatic={activeSeries.config.recoveryPolicy?.mode === "automatic"} disabled={busy || unavailable || checkpointFailure} onChange={value => void withBusy(() => setTelepathicRecoveryPolicy(engineDeps(), activeSeries.config.seriesId, value), activeSeries.config.seriesId)}/>}
      {!busy && !unavailable && !activeSeries.archivedAt && activeSeries.status !== "cancelled" &&
        (activeSeries.status !== "completed" || Object.keys(activeSeries.finalReflections).length < activeSeries.config.participants.filter(p => p.kind === "ai").length) &&
        !showRecoveryActions && activeSeries.status !== "blocked" && unresolved.length === 0 &&
        <button className="primary-button telepathic-start" onClick={() => void runRemaining()}>
          <Play size={15} />{pl ? "Uruchom / kontynuuj" : "Run / continue"}
        </button>}
      {!busy && !unavailable && !activeSeries.archivedAt && !showRecoveryActions && presentation === "recovery" &&
        activeSeries.status === "blocked" && unresolved.length === 0 &&
        <button className="secondary-button" onClick={() => void recoverBlocked()}>
          {pl ? "Odblokuj i wznów z checkpointu" : "Unblock and resume from checkpoint"}
        </button>}
      {presentation === "recovery" && activeSeries.providerCalls.at(-1)?.finishReason === "repetition_runaway" &&
        <p>{pl ? "Wykryto zapętlenie odpowiedzi. Nie przyjęto niepełnego wyniku." : "Response repetition detected. The incomplete output was not accepted."}</p>}
      {presentation === "recovery" && activeSeries.rounds[activeSeries.currentRoundIndex]?.blockedReason &&
        <div className="training-requirement-note"><span>{leadDecisionErrorMessage(activeSeries.rounds[activeSeries.currentRoundIndex]?.blockedReason ?? "", pl)}</span></div>}

      {presentation === "recovery" && unresolved.length > 0 && recoveryDecision?.needsManualResolution && <section className="panel telepathic-exchange-panel"><strong>{pl ? "Niepewne wywołania providera" : "Uncertain provider calls"}</strong><p>{pl ? "Nie zostaną ponowione automatycznie. Dostawca mógł już przetworzyć wiadomość. Ponowienie może oznaczać dodatkowy koszt; limit dwóch prób nadal obowiązuje." : "They will not be retried automatically. If you explicitly treat an attempt as failed, the normal two-attempt limit still applies."}</p><div className="telepathic-series-history">{unresolved.map((call) => <button type="button" className="secondary-button telepathic-series-history-item" key={call.id} disabled={busy || unavailable} onClick={() => void resolveUncertain(call.id)}><span><strong>{telepathicStageLabel(call.callStage,pl)} · {activeSeries.config.participants.find(p=>p.id===call.participantId)?.displayName??call.participantId}</strong><small>{call.roundId} · attempt {call.technicalAttempt}</small></span><span>{call.technicalAttempt<2 ? (pl ? "Zezwól na ponowienie" : "Allow retry") : (pl?"Rozstrzygnij wyczerpaną próbę":"Resolve exhausted attempt")}</span></button>)}</div></section>}

      {currentViewRound && <TelepathicRound pl={pl} seriesId={activeSeries.config.seriesId} round={currentViewRound}
        rounds={activeSeries.rounds} activeRoundIndex={activeSeries.currentRoundIndex} seriesCancelled={activeSeries.status === "cancelled"}
        participants={activeSeries.config.participants}
        events={events} legacy={!activeSeries.transcript} locked={false}
        onRoundChange={id => setViewRoundId(id === activeSeries.rounds[Math.min(activeSeries.currentRoundIndex, activeSeries.rounds.length - 1)]?.assignment.roundId ? null : id)} callPresentation={callPresentation}
        topic={currentViewRound.revealedAt || activeSeries.config.discloseTopicToReceivers ? topicLabel(activeSeries.config.topic, pl) : undefined} />}

      {Object.keys(activeSeries.finalReflections).length > 0 && <TelepathicFinalReflections pl={pl}
        seriesId={activeSeries.config.seriesId} leadId={activeSeries.plan.rounds[0]?.senderParticipantId ?? ""}
        participants={activeSeries.config.participants} events={events} callPresentation={callPresentation} />}
      <ExportMenu key={activeSeries.config.seriesId} pl={pl} label={pl?"Zapisz wymianę":"Save exchange"} disabled={busy}
        rows={()=>thinkingRows(activeSeries.config.seriesId)} save={t=>saveSeriesDocument(activeSeries.config.seriesId,t)}/>

    </>}

    {error && <div className="error-banner">{leadDecisionErrorMessage(error,pl)}</div>}
  </TelepathicWorkspace>;
}
