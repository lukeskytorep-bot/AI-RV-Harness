import type { CustomProtocolsRepository } from "./contracts/customProtocolsRepository";
import type { WorkspaceSourcesRepository } from "./contracts/workspaceSourcesRepository";
import type { TelepathicHistoryQuery, TelepathicHistoryPage } from "../telepathicExchange/historySummaries";
import type { ProviderContinuationState } from "../providers/continuationContract";
import type { ProviderContinuationStateBinding } from "./providerContinuationState";
import type { AppSettings, ChatMessage, ChatMode, ChatThread, CreateProfileInput, CreateWorkspaceInput, Profile, ProfileAiConfigurationInput, UpdateProfileInput, Workspace } from "../types";
import type { CreateProviderConfigInput, CustomOpenAiCompatibilityProfile, CustomOpenAiOutputTokenField, ProviderConfig, ProviderModel } from "../providers/types";
import type { CreateRvSessionInput, RevealInput, RvSession, RvSessionState, SessionEventInput, SessionEventRecord, SessionSnapshot, TargetClarificationRecord } from "../sessions/types";
import type { CreateMonitorRunInput, MonitorInterventionInput, MonitorInterventionRecord, MonitorRunRecord } from "../monitor/types";
import type { CreateJudgeRunInput, FrozenJudgeResultInput, FrozenJudgeScoreInput, JudgeScoreRecord } from "../judge/types";
import type { CreateTargetInput, TargetRecord, TargetUsageInput, TargetUsageRecord, UpdateTargetInput } from "../targets/types";
import type { BlindingMappingRecord, ResearchAssignmentRecord, ResearchConditionRecord, ResearchConfig, ResearchLockPlan, ResearchProjectRecord, ResearchResults, ResearchState } from "../research/types";
import type { CreateTrainingRunInput, TrainingRunRecord, UpdateTrainingRunInput } from "../training/types";
import type { AiIdentity, BeginViewerNoteReflectionInput, CommitViewerNoteReflectionInput, DetachViewerNoteSourceReferencesInput, EnsureAiIdentityInput, ViewerNoteActivationEvent, ViewerNoteBundle, ViewerNoteCapacity, ViewerNoteReflectionResult, ViewerNoteReflectionRun, ViewerNoteVersion } from "../aiCenter/types";
import type { DeletionPreview, PurgeEntityKind } from "./controlledPurge";
import type { CreateFieldGuideVersionInput, FieldGuideActivationEvent, FieldGuideBundle, FieldGuideCapacity, FieldGuideLegacyBaseline, FieldGuideVersion, ResolveLegacyFieldGuideBaselineInput } from "../aiCenter/fieldGuideTypes";
import type { TelepathicSeriesState } from "../telepathicExchange/types";


export type {
  SingleDreamingScope, SingleDreamingProgress, SingleDreamingRecord, SingleDreamingLegacySummary,
} from "./sqlite/singleDreaming053Store";

// Public contract exposes only the writer's callable surface.
export type SingleDreaming053Store = Pick<
  import("./sqlite/singleDreaming053Store").SqliteSingleDreaming053Store,
  keyof import("./sqlite/singleDreaming053Store").SqliteSingleDreaming053Store
>;

export interface AppRepository extends WorkspaceSourcesRepository, CustomProtocolsRepository {
  /** FG-3B compatibility bridge. Contract 2 is intentionally opt-in until the
   * native 053 migration, Browser cutover and every writer have been switched.
   * Never infer a Field Guide document from the session or interface language. */
  readonly singleFieldGuide?: import("./contracts/singleFieldGuideRepository").SingleFieldGuideRepository;
  /** FG-4B2 candidate: fenced contract-2 native Dreaming persistence; unavailable in Browser until its atomic store is integrated. */
  readonly singleDreaming053?: SingleDreaming053Store;
  /** 053 read-only history, independent of workflow ownership and legacy PL/EN stores. */
  listSingleDreaming053?(scope: import("./sqlite/singleDreaming053Store").SingleDreamingScope): Promise<import("./sqlite/singleDreaming053Store").SingleDreamingRecord[]>;
  listLegacyDreaming053?(scope: import("./sqlite/singleDreaming053Store").SingleDreamingScope): Promise<import("./sqlite/singleDreaming053Store").SingleDreamingLegacySummary[]>;
  /** 1: historical language-keyed 052, 2: one canonical guide in 053. Never inferred from the sidecar getter. */
  getFieldGuideStorageContractVersion?(): Promise<1 | 2>;
  readonly dreamingV2: import("./dreamingV2").DreamingV2Repository;
  readonly dreaming: import("./dreamingRuns").DreamingRuns;
  readonly nativeConnections: import("./contracts/nativeConnectionsRepository").NativeConnectionsRepository;
  listResearchEvaluations(projectId: string): Promise<import("../research/evaluationTypes").ResearchEvaluation[]>;
  getResearchEvaluation(projectId: string, id: string): Promise<import("../research/evaluationTypes").ResearchEvaluation | null>;
  saveResearchEvaluation(record: import("../research/evaluationTypes").ResearchEvaluation, expectedRevision: number): Promise<void>;
  readonly recoveryOwner?: object;
  withWorkflowOwnership<T>(scope: import("../application/workflowOwnership").WorkflowScope, task: (owned: AppRepository, signal: AbortSignal) => Promise<T>): Promise<T>;
  getWorkflowResearchProjectId(sessionId:string):Promise<string|undefined>;
  getResearchExecutionTermination(projectId:string):Promise<import("../research/executionLifecycle").ResearchExecutionTermination|null>;
  endResearchExecution(projectId:string,endedAt?:string):Promise<import("../research/executionLifecycle").ResearchExecutionTermination>;
  getWorkflowProfileId(sessionId: string): Promise<string>;
  getWorkflowOwnership(profileId: string): Promise<"idle" | "local" | "other" | "unknown">;
  listProfiles(): Promise<Profile[]>;
  listArchivedProfiles(): Promise<Profile[]>;
  createProfile(input: CreateProfileInput): Promise<Profile>;
  updateProfile(id: string, input: UpdateProfileInput): Promise<void>;
  archiveProfile(id: string): Promise<void>;
  restoreProfile(id: string): Promise<void>;
  setProfileAiConfiguration(profileId: string, input: ProfileAiConfigurationInput): Promise<void>;
  setProfileMonitorSystemPrompt(profileId: string, prompt: string): Promise<void>;
  listWorkspaces(profileId?: string): Promise<Workspace[]>;
  listArchivedWorkspaces(): Promise<Workspace[]>;
  createWorkspace(input: CreateWorkspaceInput): Promise<Workspace>;
  renameWorkspace(id: string, name: string): Promise<void>;
  archiveWorkspace(id: string): Promise<void>;
  restoreWorkspace(id: string, name?: string): Promise<void>;
  touchWorkspace(id: string): Promise<void>;
  setProfileCredential(profileId: string, credentialId?: string, provider?: string): Promise<void>;
  listChatThreads(workspaceId: string, mode: ChatMode): Promise<ChatThread[]>;
  createChatThread(workspaceId: string, mode: ChatMode, title?: string): Promise<ChatThread>;
  getOrCreateChatThread(workspaceId: string, mode: ChatMode): Promise<ChatThread>;
  touchChatThread(threadId: string): Promise<void>;
  renameChatThread(threadId: string, title: string): Promise<void>;
  archiveChatThread(threadId: string): Promise<void>;
  listArchivedChatThreads(): Promise<ChatThread[]>;
  restoreChatThread(threadId: string): Promise<void>;
  setChatThreadFormalRvState(threadId: string, state?: ChatThread["formalRvState"]): Promise<void>;
  listChatMessages(threadId: string): Promise<ChatMessage[]>;
  appendChatMessage(threadId: string, role: ChatMessage["role"], content: string, metadata?: ChatMessage["metadata"]): Promise<ChatMessage>;
  updateChatMessageMetadata(messageId: string, metadata?: ChatMessage["metadata"]): Promise<void>;
  appendAssistantMessageWithProviderState(threadId: string, content: string, state: ProviderContinuationState): Promise<ChatMessage>;
  listChatMessageProviderStates(threadId: string): Promise<ProviderContinuationStateBinding[]>;
  resetChatMessageProviderStates(threadId: string): Promise<void>;
  loadSettings(): Promise<Partial<AppSettings>>;
  saveSettings(settings: AppSettings): Promise<void>;
  listProviderConfigs(): Promise<ProviderConfig[]>;
  createProviderConfig(input: CreateProviderConfigInput): Promise<ProviderConfig>;
  updateProviderCredentialMetadata(id: string, credentialHint: string, fingerprint: string): Promise<void>;
  updateProviderCustomOutputTokenField(id: string, field?: CustomOpenAiOutputTokenField): Promise<void>;
  updateProviderCustomCompatibilityProfile(id: string, profile: CustomOpenAiCompatibilityProfile): Promise<void>;
  updateProviderCustomStreamingEnabled(id: string, enabled: boolean): Promise<void>;
  deleteProviderConfig(id: string): Promise<void>;
  updateProviderConnectionStatus(id: string, status: "ok" | "error", error?: string): Promise<void>;
  listProviderModels(providerConfigId?: string): Promise<ProviderModel[]>;
  replaceProviderModels(providerConfigId: string, models: ProviderModel[]): Promise<void>;
  setProviderModelFavorite(providerConfigId: string, modelId: string, favorite: boolean): Promise<void>;
  clearProviderModelCache(): Promise<void>;
  listTargets(collection?: TargetRecord["collection"]): Promise<TargetRecord[]>;
  listArchivedTargets(): Promise<TargetRecord[]>;
  createTarget(input: CreateTargetInput): Promise<TargetRecord>;
  syncFactoryTrainingTargetClassification(id: string, sourceMetadata: Record<string, unknown>): Promise<void>;
  updateTarget(id: string, input: UpdateTargetInput): Promise<TargetRecord>;
  archiveTarget(id: string): Promise<void>;
  restoreTarget(id: string): Promise<void>;
  previewPermanentDelete(kind: PurgeEntityKind, id: string): Promise<DeletionPreview>;
  purgeProfile(id: string): Promise<void>;
  purgeWorkspace(id: string): Promise<void>;
  purgeChatThread(id: string): Promise<void>;
  purgeRvSession(id: string): Promise<void>;
  purgeTrainingRun(id: string): Promise<void>;
  purgeResearchProject(id: string): Promise<void>;
  purgeTarget(id: string): Promise<void>;
  purgeTelepathicSeries(id: string, expectedArchiveRevision: number): Promise<void>;
  recordTargetUsage(input: TargetUsageInput): Promise<void>;
  listTargetUsage(): Promise<TargetUsageRecord[]>;
  createTrainingRun(input: CreateTrainingRunInput): Promise<TrainingRunRecord>;
  updateTrainingRun(id: string, input: UpdateTrainingRunInput): Promise<void>;
  listTrainingRuns(): Promise<TrainingRunRecord[]>;
  listArchivedTrainingRuns(): Promise<TrainingRunRecord[]>;
  getTelepathicSeries(seriesId: string): Promise<TelepathicSeriesState | null>;
  listTelepathicSeries(seriesWorkspaceId?: string): Promise<TelepathicSeriesState[]>;
  listTelepathicSeriesSummaries(query: TelepathicHistoryQuery): Promise<TelepathicHistoryPage>;
  saveTelepathicSeries(state: TelepathicSeriesState): Promise<void>;
  withTelepathicSeriesLease<T>(seriesId: string, task: () => Promise<T>): Promise<T>;
  assertTelepathicSeriesLease(seriesId: string): Promise<void>;
  telepathicSeriesLeaseSignal(seriesId: string): AbortSignal | undefined;
  /** Read-only ownership check; no provider dispatch or lease acquisition. */
  getTelepathicSeriesLeaseState?(seriesId: string): Promise<"idle" | "local" | "other" | "unknown">;
  archiveTrainingRun(id: string): Promise<void>;
  restoreTrainingRun(id: string): Promise<void>;
  ensureAiIdentity(input: EnsureAiIdentityInput): Promise<AiIdentity>;
  listAiIdentities(profileId: string): Promise<AiIdentity[]>;
  getViewerNoteBundle(aiIdentityId: string): Promise<ViewerNoteBundle | null>;
  getExistingViewerNoteBundle(aiIdentityId: string): Promise<ViewerNoteBundle | null>;
  listViewerNoteVersions(aiIdentityId: string): Promise<ViewerNoteVersion[]>;
  listViewerNoteActivationEvents(aiIdentityId: string): Promise<ViewerNoteActivationEvent[]>;
  listViewerNoteReflectionRuns(aiIdentityId: string): Promise<ViewerNoteReflectionRun[]>;
  setViewerNoteCapacity(aiIdentityId: string, capacityTokens: ViewerNoteCapacity): Promise<void>;
  setViewerNotesDefaultEnabled(aiIdentityId: string, enabled: boolean): Promise<void>;
  beginViewerNoteReflection(input: BeginViewerNoteReflectionInput): Promise<ViewerNoteReflectionRun>;
  failViewerNoteReflection(runId: string, status: Exclude<ViewerNoteReflectionRun["status"], "PENDING" | "UPDATE" | "NO_CHANGE" | "STALE_BASE">, failureMessage: string, providerRequestId?: string, rawFinalResponseSha256?: string, attemptCount?: number): Promise<void>;
  commitViewerNoteReflection(input: CommitViewerNoteReflectionInput): Promise<ViewerNoteReflectionResult>;
  restoreViewerNoteVersion(aiIdentityId: string, versionId: string, workspaceId?: string): Promise<void>;
  detachViewerNoteSourceReferences(input: DetachViewerNoteSourceReferencesInput): Promise<void>;
  getFieldGuideBundle(aiIdentityId: string, language: "pl" | "en"): Promise<FieldGuideBundle | null>;
  getExistingFieldGuideBundle(aiIdentityId: string, language: "pl" | "en"): Promise<FieldGuideBundle | null>;
  listFieldGuideVersions(aiIdentityId: string, language: "pl" | "en"): Promise<FieldGuideVersion[]>;
  listFieldGuideActivationEvents(aiIdentityId: string, language: "pl" | "en"): Promise<FieldGuideActivationEvent[]>;
  listFieldGuideLegacyBaselines(profileId: string): Promise<FieldGuideLegacyBaseline[]>;
  createFieldGuideVersion(input: CreateFieldGuideVersionInput): Promise<FieldGuideVersion>;
  resolveLegacyFieldGuideBaseline(input: ResolveLegacyFieldGuideBaselineInput): Promise<FieldGuideVersion>;
  setFieldGuideCapacity(aiIdentityId: string, language: "pl" | "en", capacityTokens: FieldGuideCapacity): Promise<void>;
  restoreFieldGuideVersion(aiIdentityId: string, language: "pl" | "en", versionId: string): Promise<FieldGuideVersion>;
  createRvSession(input: CreateRvSessionInput): Promise<RvSession>;
  updateRvSessionState(id: string, state: RvSessionState, stopReason?: string): Promise<void>;
  appendSessionEvent(sessionId: string, event: SessionEventInput): Promise<void>;
  appendSessionEventWithProviderState(sessionId: string, event: SessionEventInput, state: ProviderContinuationState): Promise<SessionEventRecord>;
  getSessionEventProviderState(sessionEventId: string): Promise<ProviderContinuationStateBinding | null>;
  listSessionEvents(sessionId: string): Promise<SessionEventRecord[]>;
  withPostRevealReviewLease<T>(sessionId: string, task: () => Promise<T>): Promise<T>;
  assertPostRevealReviewLease(sessionId: string): Promise<void>;
  postRevealReviewLeaseSignal(sessionId: string): AbortSignal | undefined;
  updatePreRevealTranscript(sessionId: string, transcript: string): Promise<void>;
  appendPostRevealTurn(sessionId: string, role: "user" | "assistant" | "monitor", content: string, metadata?: Record<string, unknown>): Promise<string>;
  appendPostRevealTurnWithProviderState(sessionId: string, content: string, state: ProviderContinuationState): Promise<string>;
  saveSessionSnapshot(sessionId: string, snapshot: SessionSnapshot, hash: string): Promise<void>;
  getSessionSnapshot(sessionId: string): Promise<SessionSnapshot | null>;
  sealPreReveal(sessionId: string, transcript: string, hash: string): Promise<void>;
  acceptReveal(sessionId: string, reveal: RevealInput): Promise<void>;
  getReveal(sessionId: string): Promise<RevealInput | null>;
  getViewerEvidence(sessionId: string): Promise<string>;
  getRvSession(id: string): Promise<RvSession | null>;
  listRvSessions(workspaceId: string): Promise<RvSession[]>;
  listArchivedRvSessions(): Promise<RvSession[]>;
  archiveRvSession(id: string): Promise<void>;
  restoreRvSession(id: string): Promise<void>;
  listRecentRvSessions(limit: number): Promise<RvSession[]>;
  addTargetClarification(sessionId: string, content: string): Promise<TargetClarificationRecord>;
  listTargetClarifications(sessionId: string): Promise<TargetClarificationRecord[]>;
  createMonitorRun(input: CreateMonitorRunInput): Promise<string>;
  appendMonitorIntervention(monitorRunId: string, intervention: MonitorInterventionInput): Promise<void>;
  listMonitorRuns(workspaceId: string): Promise<MonitorRunRecord[]>;
  listMonitorInterventions(monitorRunId: string): Promise<MonitorInterventionRecord[]>;
  recordFrozenJudgeResult(run: CreateJudgeRunInput, score: FrozenJudgeScoreInput): Promise<JudgeScoreRecord>;
  recordFrozenJudgeResults(results: FrozenJudgeResultInput[]): Promise<JudgeScoreRecord[]>;
  listJudgeScores(sessionId: string): Promise<JudgeScoreRecord[]>;
  createResearchProject(config: ResearchConfig): Promise<ResearchProjectRecord>;
  getResearchProject(id: string): Promise<ResearchProjectRecord | null>;
  listResearchProjects(workspaceId?: string): Promise<ResearchProjectRecord[]>;
  listArchivedResearchProjects(): Promise<ResearchProjectRecord[]>;
  archiveResearchProject(id: string): Promise<void>;
  restoreResearchProject(id: string): Promise<void>;
  setResearchProjectState(id: string, state: ResearchState): Promise<void>;
  lockResearchProject(id: string, plan: ResearchLockPlan): Promise<void>;
  listResearchConditions(projectId: string): Promise<ResearchConditionRecord[]>;
  listResearchAssignments(projectId: string): Promise<ResearchAssignmentRecord[]>;
  listBlindingMappings(projectId: string): Promise<BlindingMappingRecord[]>;
  updateResearchAssignment(id: string, sessionId: string | undefined, status: string): Promise<void>;
  initializeResearchSession(assignmentId: string, session: CreateRvSessionInput): Promise<RvSession>;
  saveResearchResults(projectId: string, results: ResearchResults, hash: string): Promise<void>;
  getResearchResults(projectId: string): Promise<ResearchResults | null>;
  recordExport(workspaceId: string, researchProjectId: string | undefined, exportType: string, artifactPath: string, manifestHash: string): Promise<void>;
  createDatabaseSnapshot(destinationPath: string): Promise<void>;
  closeForRestore(): Promise<void>;
}

export function createId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}
