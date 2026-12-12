import { BrowserDreamingV2Store } from "./browser/dreamingV2Store";
import { DreamingV2Repository } from "./dreamingV2";
import type { DreamingV2Run, HypothesisScope } from "../dreaming/v2StorageContract";
import { AtomicDreamingMemoryStorage } from "./browser/dreamingMemoryStorage";
import { BrowserDreamingMemoryStore } from "./browser/dreamingMemoryStore";
import { BrowserDreamingRunStore, withBrowserDreamingWrites } from "./browser/dreamingRunStore";
import { DreamingRuns } from "./dreamingRuns";
import type { DreamingRun } from "../dreaming/run";
import { BrowserNativeConnectionsRepository } from "./browser/nativeConnectionsRepository";
import { changeBrowserTrainingArchive, recoverBrowserTrainingArchive } from "./browser/trainingArchive";
import { BrowserWorkspaceSourcesRepository } from "./browser/workspaceSourcesRepository";
import { BrowserCustomProtocolsRepository } from "./browser/customProtocolsRepository";
import { evaluationKey, evaluationPrefix, validateResearchEvaluation, assertEvaluationUpdate, type ResearchEvaluation } from "../research/evaluationTypes";
import { validateResearchTermination, researchScope, canEndResearchExecution, researchTermination } from "../research/executionLifecycle";
import { ownBrowserWorkflow, browserOwnershipState, assertBrowserEvaluationWriter } from "./browser/workflowOwnership";
import type { WorkflowScope } from "../application/workflowOwnership";
import type { CreateProfileInput, Profile, ProfileAiConfigurationInput, UpdateProfileInput, Workspace } from "../types";
import type { AppRepository } from "./repository";
import { createId, nowIso } from "./repository";
import { BrowserProfilesRepository } from "./browser/profilesRepository";
import { BrowserTargetsRepository } from "./browser/targetsRepository";
import { BrowserSettingsModelsRepository } from "./browser/settingsModelsRepository";
import { BrowserWorkspacesConversationsRepository } from "./browser/workspacesConversationsRepository";
import { BrowserSessionsRepository } from "./browser/sessionsRepository";
import { BrowserTrainingRepository } from "./browser/trainingRepository";
import { BrowserTelepathicExchangeRepository } from "./browser/telepathicExchangeRepository";
import { BrowserAiCenterRepository } from "./browser/aiCenterRepository";
import { BrowserFieldGuideRepository } from "./browser/fieldGuideRepository";
import { BrowserSingleFieldGuideRepository } from "./browser/singleFieldGuideRepository";
import { BrowserMonitorRepository } from "./browser/monitorRepository";
import { BrowserJudgeRepository } from "./browser/judgeRepository";
import { BrowserResearchRepository } from "./browser/researchRepository";
import { BrowserExportRepository } from "./browser/exportRepository";
import { previewBrowserPermanentDelete, previewBrowserTelepathicDelete, purgeBrowserPermanentDelete } from "./browser/controlledPurge";

const PROFILES_KEY = "rvh.dev.profiles";
const WORKSPACES_KEY = "rvh.dev.workspaces";
const TARGET_USAGE_KEY = "rvh.dev.target_usage";

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write<T>(key: string, value: T): void {
  localStorage.setItem(key, JSON.stringify(value));
}

export class BrowserRepository implements AppRepository {
  async getFieldGuideStorageContractVersion(): Promise<1 | 2> {
    const format = localStorage.getItem("rvh.dev.field_guide_format");
    if (format === null) return 1;
    if (format === "2") {
      // A partial format marker must not silently enable contract 2.
      const { assertSingleFormat } = await import("./browser/fieldGuideSingleMemoryMigration");
      assertSingleFormat(this.atomicMemory.storage);
      return 2;
    }
    throw Error("Unknown Field Guide storage format.");
  }

  /** Exposes only the new schema, fails closed if Browser cutover was not done.
   * This sidecar does not migrate or alter existing 052 consumers. */
  get singleFieldGuide() {
    return new BrowserSingleFieldGuideRepository(this.atomicMemory);
  }

  get dreaming() {
    const canExecute = (run: DreamingRun | DreamingV2Run) => this.canExecuteDreaming(run);
    const runs = new BrowserDreamingRunStore(
      this.atomicMemory.storage, run => this.checkDreamingSources(run), globalThis.navigator?.locks, canExecute, this.atomicMemory,
    );
    return new DreamingRuns(runs, Date.now, new BrowserDreamingMemoryStore(this.atomicMemory, runs, canExecute));
  }

  get dreamingV2() {
    const canExecute = (run: DreamingRun | DreamingV2Run) => this.canExecuteDreaming(run);
    const runs = new BrowserDreamingRunStore(
      this.atomicMemory.storage, run => this.checkDreamingSources(run), globalThis.navigator?.locks, canExecute, this.atomicMemory,
    );
    return new DreamingV2Repository(new BrowserDreamingV2Store(this.atomicMemory, runs,
      scope => this.hasDreamingViewer(scope), canExecute));
  }

  private hasDreamingViewer({ profileId, viewerId, modelRoute }: HypothesisScope): boolean {
    const profiles = read<Profile[]>(PROFILES_KEY, []);
    const identities = read<Awaited<ReturnType<AppRepository["listAiIdentities"]>>>("rvh.dev.ai_identities", []);
    return profiles.some(profile => profile.id === profileId && !profile.archivedAt)
      && identities.some(identity => identity.id === viewerId && identity.profileId === profileId
        && identity.role === "viewer" && identity.modelRoute === modelRoute && identity.routeStatus === "available");
  }

  private canExecuteDreaming(run: DreamingRun | DreamingV2Run): boolean {
    const { profileId, viewerId } = run.scope;
    const profiles = read<Profile[]>(PROFILES_KEY, []);
    const identities = read<Awaited<ReturnType<AppRepository["listAiIdentities"]>>>("rvh.dev.ai_identities", []);
    const route = run.snapshot.preparation?.route;
    return profiles.some(profile => profile.id === profileId && !profile.archivedAt)
      && identities.some(identity => identity.id === viewerId && identity.profileId === profileId
        && identity.role === "viewer" && identity.modelRoute === run.snapshot.modelRoute
        && (!route || (identity.routeStatus === "available" && route.modelId === identity.modelId
          && route.providerConfigId === identity.providerConfigId && route.provider === identity.provider
          && route.credentialFingerprint === identity.credentialFingerprint
          && route.normalizedBaseUrl === (identity.normalizedBaseUrl ?? null))));
  }

  private async checkDreamingSources(run: DreamingRun | DreamingV2Run): Promise<boolean> {
    const { profileId, viewerId } = run.scope;
    const sources = new Map<string, DreamingRun["snapshot"]["sources"]>();
    for (const source of run.snapshot.sources) {
      const sessionSources = sources.get(source.sessionId) ?? [];
      sessionSources.push(source);
      sources.set(source.sessionId, sessionSources);
    }
    for (const [sessionId, reviews] of sources) {
      const session = await this.getRvSession(sessionId);
      if (!session || session.profileId !== profileId || session.archivedAt || session.researchProjectId
        || session.state !== "Completed" || !session.completedAt || !await this.getReveal(sessionId)) return false;
      const snapshot = await this.getSessionSnapshot(sessionId);
      if (!snapshot || snapshot.sessionId !== sessionId || snapshot.profileId !== profileId
        || snapshot.workspaceId !== session.workspaceId || snapshot.telepathic || snapshot.researchProjectId
        || snapshot.sessionLanguage !== run.snapshot.language || snapshot.modelRoute !== run.snapshot.modelRoute) return false;
      const guide = snapshot.rvSystemPrompt?.fieldGuide?.aiIdentityId;
      const notes = snapshot.viewerNotes?.aiIdentityId;
      if ((guide ?? notes) !== viewerId || (notes ?? viewerId) !== viewerId) return false;
      const events = await this.listSessionEvents(sessionId);
      if (events.some(event => event.eventType === "RV_USER_FINISHED")) return false;
      if (!reviews.every(review => events.some(event => event.id === review.eventId && event.eventType === "POST_REVEAL_ASSISTANT"
        && event.role === "assistant" && event.content === review.text))) return false;
    }
    return true;
  }

  get nativeConnections() { return new BrowserNativeConnectionsRepository(); }

  constructor() {
    recoverBrowserTrainingArchive(localStorage);
    return new Proxy(this, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          recoverBrowserTrainingArchive(localStorage);
          return Reflect.apply(value, target, args);
        };
      },
    });
  }
  async listResearchEvaluations(projectId:string):Promise<ResearchEvaluation[]> {
    return Object.keys(localStorage).filter(key=>key.startsWith(`${evaluationPrefix}${projectId}:`)).map(key=>validateResearchEvaluation(JSON.parse(localStorage.getItem(key)!),{projectId})).sort((a,b)=>a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }
  async getResearchEvaluation(projectId:string,id:string):Promise<ResearchEvaluation|null>{
    const raw=localStorage.getItem(evaluationKey(projectId,id));return raw?validateResearchEvaluation(JSON.parse(raw),{projectId,id}):null;
  }
  async saveResearchEvaluation(record:ResearchEvaluation,expectedRevision:number):Promise<void>{
    assertBrowserEvaluationWriter(this,record.projectId);
    assertEvaluationUpdate(await this.getResearchEvaluation(record.projectId,record.id),record,expectedRevision);
    localStorage.setItem(evaluationKey(record.projectId,record.id),JSON.stringify(record));
  }

  async getResearchExecutionTermination(projectId:string):Promise<import("../research/executionLifecycle").ResearchExecutionTermination|null>{
    // Deliberately fail closed for corrupt runtime data; the marker is outside frozen config.
    const projects=JSON.parse(localStorage.getItem("rvh.dev.research_projects")??"[]") as Array<import("../research/types").ResearchProjectRecord>;
    const project=projects.find(project=>project.id===projectId);
    return project && "executionTermination" in project?validateResearchTermination(project.executionTermination):null;
  }
  async endResearchExecution(projectId:string,endedAt=new Date().toISOString()):Promise<import("../research/executionLifecycle").ResearchExecutionTermination>{
    return this.withWorkflowOwnership({...researchScope(projectId),terminal:true,entity:{kind:"research",id:projectId,allowEnded:true}},async owned=>{
      const current=await owned.getResearchProject(projectId);if(!current)throw new Error("Research project not found");
      const existing=await owned.getResearchExecutionTermination(projectId);if(existing)return existing;
      if(!canEndResearchExecution(current))throw new Error("Research execution cannot be ended in this state");
      const marker=researchTermination(current,endedAt);
      const projects=JSON.parse(localStorage.getItem("rvh.dev.research_projects")??"[]") as Array<import("../research/types").ResearchProjectRecord>;
      localStorage.setItem("rvh.dev.research_projects",JSON.stringify(projects.map(project=>project.id===projectId?{...project,executionTermination:marker}:project)));
      return marker;
    });
  }
  async getWorkflowResearchProjectId(sessionId:string):Promise<string|undefined>{return (await this.getRvSession(sessionId))?.researchProjectId;}
  async getWorkflowProfileId(sessionId:string):Promise<string> {
    const session=await this.getRvSession(sessionId);
    const profileId=session?.profileId ?? (await this.getSessionSnapshot(sessionId))?.profileId;
    if(!profileId)throw new Error("RV ownership requires the durable Profile identity.");
    return profileId;
  }
  withWorkflowOwnership<T>(scope:WorkflowScope,task:(owned:AppRepository,signal:AbortSignal)=>Promise<T>):Promise<T> {return ownBrowserWorkflow(this,scope,task);}
  getWorkflowOwnership(profileId:string){return browserOwnershipState(this,profileId);}

  private readonly workspaceSourcesRepository = new BrowserWorkspaceSourcesRepository();
  private readonly customProtocolsRepository = new BrowserCustomProtocolsRepository();
  private readonly profilesRepository = new BrowserProfilesRepository();
  private readonly workspacesConversationsRepository = new BrowserWorkspacesConversationsRepository();
  private readonly researchRepository = new BrowserResearchRepository();
  private readonly sessionsRepository = new BrowserSessionsRepository({
    isResearchScoresFrozen: (projectId) => this.researchRepository.isScoresFrozen(projectId),
  });
  private readonly trainingRepository = new BrowserTrainingRepository();
  private readonly telepathicExchangeRepository = new BrowserTelepathicExchangeRepository();
  private readonly atomicMemory = new AtomicDreamingMemoryStorage(localStorage);
  private readonly aiCenterRepository = new BrowserAiCenterRepository({ storage: this.atomicMemory.storage });
  private readonly fieldGuideRepository = new BrowserFieldGuideRepository({ storage: this.atomicMemory.storage });
  private readonly monitorRepository = new BrowserMonitorRepository({
    listRvSessions: (workspaceId) => this.sessionsRepository.listRvSessions(workspaceId),
  });
  private readonly judgeRepository = new BrowserJudgeRepository();
  private readonly exportRepository = new BrowserExportRepository();
  private readonly targetsRepository = new BrowserTargetsRepository({
    hasRecordedUse: (id) => read<Array<{ targetId: string }>>(TARGET_USAGE_KEY, []).some((item) => item.targetId === id)
      || this.sessionsRepository.hasRecordedTargetUse(id)
      || this.researchRepository.hasRecordedTargetUse(id),
  });
  private readonly settingsModelsRepository = new BrowserSettingsModelsRepository({
    clearProfileReferences: (removed, timestamp) => {
      write(PROFILES_KEY, read<Profile[]>(PROFILES_KEY, []).map((profile) => {
        const ownsRemovedCredential = profile.credentialId === removed.credentialId;
        const usesRemovedMonitor = profile.defaultMonitorProviderConfigId === removed.id;
        const usesRemovedJudge = profile.defaultJudgeProviderConfigId === removed.id;
        if (!ownsRemovedCredential && !usesRemovedMonitor && !usesRemovedJudge) return profile;
        return {
          ...profile,
          ...(ownsRemovedCredential ? {
            credentialId: undefined,
            credentialProvider: undefined,
            defaultViewerModelId: undefined,
            defaultViewerReasoningEffort: undefined,
            defaultViewerTemperature: undefined,
            defaultViewerCustomTemperatureMode: undefined,
            defaultViewerCustomReasoningMode: undefined,
          } : {}),
          ...(usesRemovedMonitor ? { defaultMonitorProviderConfigId: undefined, defaultMonitorModelId: undefined } : {}),
          ...(usesRemovedJudge ? { defaultJudgeProviderConfigId: undefined, defaultJudgeModelId: undefined } : {}),
          updatedAt: timestamp,
        };
      }));
    },
  });

  ensureAiIdentity: AppRepository["ensureAiIdentity"] = (input) => withBrowserDreamingWrites(() => this.aiCenterRepository.ensureAiIdentity(input));
  listAiIdentities: AppRepository["listAiIdentities"] = (profileId) => this.aiCenterRepository.listAiIdentities(profileId);
  getViewerNoteBundle: AppRepository["getViewerNoteBundle"] = (aiIdentityId) => withBrowserDreamingWrites(() => this.aiCenterRepository.getViewerNoteBundle(aiIdentityId));
  getExistingViewerNoteBundle: AppRepository["getExistingViewerNoteBundle"] = (aiIdentityId) => this.aiCenterRepository.getExistingViewerNoteBundle(aiIdentityId);
  listViewerNoteVersions: AppRepository["listViewerNoteVersions"] = (aiIdentityId) => this.aiCenterRepository.listViewerNoteVersions(aiIdentityId);
  listViewerNoteActivationEvents: AppRepository["listViewerNoteActivationEvents"] = (aiIdentityId) => this.aiCenterRepository.listViewerNoteActivationEvents(aiIdentityId);
  listViewerNoteReflectionRuns: AppRepository["listViewerNoteReflectionRuns"] = (aiIdentityId) => this.aiCenterRepository.listViewerNoteReflectionRuns(aiIdentityId);
  setViewerNoteCapacity: AppRepository["setViewerNoteCapacity"] = (aiIdentityId, capacityTokens) => withBrowserDreamingWrites(() => this.aiCenterRepository.setViewerNoteCapacity(aiIdentityId, capacityTokens));
  setViewerNotesDefaultEnabled: AppRepository["setViewerNotesDefaultEnabled"] = (aiIdentityId, enabled) => withBrowserDreamingWrites(() => this.aiCenterRepository.setViewerNotesDefaultEnabled(aiIdentityId, enabled));
  beginViewerNoteReflection: AppRepository["beginViewerNoteReflection"] = (input) => withBrowserDreamingWrites(() => this.aiCenterRepository.beginViewerNoteReflection(input));
  failViewerNoteReflection: AppRepository["failViewerNoteReflection"] = (runId, status, failureMessage, providerRequestId, rawFinalResponseSha256, attemptCount) => withBrowserDreamingWrites(() => this.aiCenterRepository.failViewerNoteReflection(runId, status, failureMessage, providerRequestId, rawFinalResponseSha256, attemptCount));
  commitViewerNoteReflection: AppRepository["commitViewerNoteReflection"] = (input) => withBrowserDreamingWrites(() => this.aiCenterRepository.commitViewerNoteReflection(input));
  restoreViewerNoteVersion: AppRepository["restoreViewerNoteVersion"] = (aiIdentityId, versionId, workspaceId) => withBrowserDreamingWrites(() => this.aiCenterRepository.restoreViewerNoteVersion(aiIdentityId, versionId, workspaceId));
  detachViewerNoteSourceReferences: AppRepository["detachViewerNoteSourceReferences"] = (input) => withBrowserDreamingWrites(() => this.aiCenterRepository.detachViewerNoteSourceReferences(input));
  getFieldGuideBundle: AppRepository["getFieldGuideBundle"] = (aiIdentityId, language) => withBrowserDreamingWrites(() => this.fieldGuideRepository.getFieldGuideBundle(aiIdentityId, language));
  getExistingFieldGuideBundle: AppRepository["getExistingFieldGuideBundle"] = (aiIdentityId, language) => this.fieldGuideRepository.getExistingFieldGuideBundle(aiIdentityId, language);
  listFieldGuideVersions: AppRepository["listFieldGuideVersions"] = (aiIdentityId, language) => this.fieldGuideRepository.listFieldGuideVersions(aiIdentityId, language);
  listFieldGuideActivationEvents: AppRepository["listFieldGuideActivationEvents"] = (aiIdentityId, language) => this.fieldGuideRepository.listFieldGuideActivationEvents(aiIdentityId, language);
  listFieldGuideLegacyBaselines: AppRepository["listFieldGuideLegacyBaselines"] = (profileId) => this.fieldGuideRepository.listFieldGuideLegacyBaselines(profileId);
  createFieldGuideVersion: AppRepository["createFieldGuideVersion"] = (input) => withBrowserDreamingWrites(() => this.fieldGuideRepository.createFieldGuideVersion(input));
  resolveLegacyFieldGuideBaseline: AppRepository["resolveLegacyFieldGuideBaseline"] = (input) => withBrowserDreamingWrites(() => this.fieldGuideRepository.resolveLegacyFieldGuideBaseline(input));
  setFieldGuideCapacity: AppRepository["setFieldGuideCapacity"] = (aiIdentityId, language, capacityTokens) => withBrowserDreamingWrites(() => this.fieldGuideRepository.setFieldGuideCapacity(aiIdentityId, language, capacityTokens));
  restoreFieldGuideVersion: AppRepository["restoreFieldGuideVersion"] = (aiIdentityId, language, versionId) => withBrowserDreamingWrites(() => this.fieldGuideRepository.restoreFieldGuideVersion(aiIdentityId, language, versionId));

  createTrainingRun: AppRepository["createTrainingRun"] = (input) => this.trainingRepository.createTrainingRun(input);
  updateTrainingRun: AppRepository["updateTrainingRun"] = (id, input) => this.trainingRepository.updateTrainingRun(id, input);
  listTrainingRuns: AppRepository["listTrainingRuns"] = () => this.trainingRepository.listTrainingRuns();
  listArchivedTrainingRuns: AppRepository["listArchivedTrainingRuns"] = () => this.trainingRepository.listArchivedTrainingRuns();
  getTelepathicSeries: AppRepository["getTelepathicSeries"] = (seriesId) => this.telepathicExchangeRepository.getTelepathicSeries(seriesId);
  listTelepathicSeries: AppRepository["listTelepathicSeries"] = (seriesWorkspaceId) => this.telepathicExchangeRepository.listTelepathicSeries(seriesWorkspaceId);
  listTelepathicSeriesSummaries: AppRepository["listTelepathicSeriesSummaries"] = (query) => this.telepathicExchangeRepository.listTelepathicSeriesSummaries(query);
  saveTelepathicSeries: AppRepository["saveTelepathicSeries"] = (state) => this.telepathicExchangeRepository.saveTelepathicSeries(state);
  withTelepathicSeriesLease<T>(seriesId: string, task: () => Promise<T>): Promise<T> {
    return this.telepathicExchangeRepository.withTelepathicSeriesLease(seriesId, task);
  }
  assertTelepathicSeriesLease: AppRepository["assertTelepathicSeriesLease"] = (seriesId) => this.telepathicExchangeRepository.assertTelepathicSeriesLease(seriesId);
  telepathicSeriesLeaseSignal: AppRepository["telepathicSeriesLeaseSignal"] = (seriesId) => this.telepathicExchangeRepository.telepathicSeriesLeaseSignal(seriesId);
  getTelepathicSeriesLeaseState: NonNullable<AppRepository["getTelepathicSeriesLeaseState"]> = (seriesId) => this.telepathicExchangeRepository.getTelepathicSeriesLeaseState(seriesId);

  async archiveTrainingRun(id: string): Promise<void> {
    await this.changeTrainingArchive(id, false);
  }

  async restoreTrainingRun(id: string): Promise<void> {
    await this.changeTrainingArchive(id, true);
  }

  private async changeTrainingArchive(id: string, restore: boolean): Promise<void> {
    const run = (await (restore ? this.trainingRepository.listArchivedTrainingRuns() : this.trainingRepository.listTrainingRuns())).find(run => run.id === id);
    if (!run) throw new Error(restore ? "Archived Training run not found." : "Active Training run not found.");
    if (await this.getWorkflowOwnership(run.profileId) === "other") {
      throw new Error("Work for this Profile is running in another window");
    }
    await changeBrowserTrainingArchive(localStorage, id, restore);
  }

  async createDatabaseSnapshot(_destinationPath: string): Promise<void> {
    throw new Error("Backup snapshots are available in the desktop app.");
  }

  async closeForRestore(): Promise<void> {
    throw new Error("Restore is available in the desktop app.");
  }

  async listProfiles(): Promise<Profile[]> {
    return this.profilesRepository.listProfiles();
  }

  async listArchivedProfiles(): Promise<Profile[]> {
    return this.profilesRepository.listArchivedProfiles();
  }

  async createProfile(input: CreateProfileInput): Promise<Profile> {
    return this.profilesRepository.createProfile(input);
  }

  async updateProfile(id: string, input: UpdateProfileInput): Promise<void> {
    await this.profilesRepository.updateProfile(id, input);
  }

  async archiveProfile(id: string): Promise<void> {
    await withBrowserDreamingWrites(() => {
      const priorWorkspaceArchives = read<Workspace[]>(WORKSPACES_KEY, []).filter((workspace) => workspace.profileId === id && workspace.archivedAt).map((workspace) => Date.parse(workspace.archivedAt!)).filter(Number.isFinite);
      const timestamp = new Date(Math.max(Date.now(), (priorWorkspaceArchives.length ? Math.max(...priorWorkspaceArchives) : 0) + 1)).toISOString();
      write(PROFILES_KEY, read<Profile[]>(PROFILES_KEY, []).map((profile) => profile.id === id ? { ...profile, archivedAt: timestamp, updatedAt: timestamp } : profile));
      write(WORKSPACES_KEY, read<Workspace[]>(WORKSPACES_KEY, []).map((workspace) => workspace.profileId === id ? { ...workspace, archivedAt: timestamp, updatedAt: timestamp } : workspace));
    });
  }

  async restoreProfile(id: string): Promise<void> {
    await withBrowserDreamingWrites(() => {
      const profiles = read<Profile[]>(PROFILES_KEY, []);
      const profile = profiles.find((item) => item.id === id && item.archivedAt);
      if (!profile) throw new Error("Archived Profile not found.");
      const archivedAt = profile.archivedAt;
      const timestamp = nowIso();
      write(PROFILES_KEY, profiles.map((item) => item.id === id ? { ...item, archivedAt: undefined, updatedAt: timestamp } : item));
      write(WORKSPACES_KEY, read<Workspace[]>(WORKSPACES_KEY, []).map((workspace) => workspace.profileId === id && workspace.archivedAt === archivedAt ? { ...workspace, archivedAt: undefined, updatedAt: timestamp } : workspace));
    });
  }

  async setProfileAiConfiguration(profileId: string, input: ProfileAiConfigurationInput): Promise<void> {
    await this.profilesRepository.setProfileAiConfiguration(profileId, input);
  }

  async setProfileMonitorSystemPrompt(profileId: string, prompt: string): Promise<void> {
    await this.profilesRepository.setProfileMonitorSystemPrompt(profileId, prompt);
  }

  listWorkspaces: AppRepository["listWorkspaces"] = (profileId) => this.workspacesConversationsRepository.listWorkspaces(profileId);
  listArchivedWorkspaces: AppRepository["listArchivedWorkspaces"] = () => this.workspacesConversationsRepository.listArchivedWorkspaces();
  createWorkspace: AppRepository["createWorkspace"] = (input) => this.workspacesConversationsRepository.createWorkspace(input);
  renameWorkspace: AppRepository["renameWorkspace"] = (id, name) => this.workspacesConversationsRepository.renameWorkspace(id, name);
  archiveWorkspace: AppRepository["archiveWorkspace"] = (id) => this.workspacesConversationsRepository.archiveWorkspace(id);
  restoreWorkspace: AppRepository["restoreWorkspace"] = (id, name) => this.workspacesConversationsRepository.restoreWorkspace(id, name);
  touchWorkspace: AppRepository["touchWorkspace"] = (id) => this.workspacesConversationsRepository.touchWorkspace(id);

  async setProfileCredential(profileId: string, credentialId?: string, provider?: string): Promise<void> {
    await this.profilesRepository.setProfileCredential(profileId, credentialId, provider);
  }

  listChatThreads: AppRepository["listChatThreads"] = (workspaceId, mode) => this.workspacesConversationsRepository.listChatThreads(workspaceId, mode);
  createChatThread: AppRepository["createChatThread"] = (workspaceId, mode, title) => this.workspacesConversationsRepository.createChatThread(workspaceId, mode, title);
  getOrCreateChatThread: AppRepository["getOrCreateChatThread"] = (workspaceId, mode) => this.workspacesConversationsRepository.getOrCreateChatThread(workspaceId, mode);
  touchChatThread: AppRepository["touchChatThread"] = (threadId) => this.workspacesConversationsRepository.touchChatThread(threadId);
  renameChatThread: AppRepository["renameChatThread"] = (threadId, title) => this.workspacesConversationsRepository.renameChatThread(threadId, title);
  archiveChatThread: AppRepository["archiveChatThread"] = (threadId) => this.workspacesConversationsRepository.archiveChatThread(threadId);
  listArchivedChatThreads: AppRepository["listArchivedChatThreads"] = () => this.workspacesConversationsRepository.listArchivedChatThreads();
  restoreChatThread: AppRepository["restoreChatThread"] = (threadId) => this.workspacesConversationsRepository.restoreChatThread(threadId);
  setChatThreadFormalRvState: AppRepository["setChatThreadFormalRvState"] = (threadId, state) => this.workspacesConversationsRepository.setChatThreadFormalRvState(threadId, state);
  listChatMessages: AppRepository["listChatMessages"] = (threadId) => this.workspacesConversationsRepository.listChatMessages(threadId);
  appendChatMessage: AppRepository["appendChatMessage"] = (threadId, role, content, metadata) => this.workspacesConversationsRepository.appendChatMessage(threadId, role, content, metadata);
  updateChatMessageMetadata: AppRepository["updateChatMessageMetadata"] = (messageId, metadata) => this.workspacesConversationsRepository.updateChatMessageMetadata(messageId, metadata);
  appendAssistantMessageWithProviderState: AppRepository["appendAssistantMessageWithProviderState"] = (threadId, content, state) => this.workspacesConversationsRepository.appendAssistantMessageWithProviderState(threadId, content, state);
  listChatMessageProviderStates: AppRepository["listChatMessageProviderStates"] = (threadId) => this.workspacesConversationsRepository.listChatMessageProviderStates(threadId);
  resetChatMessageProviderStates: AppRepository["resetChatMessageProviderStates"] = (threadId) => this.workspacesConversationsRepository.resetChatMessageProviderStates(threadId);

  listWorkspaceSources: AppRepository["listWorkspaceSources"] = (workspaceId) => this.workspaceSourcesRepository.listWorkspaceSources(workspaceId);
  createWorkspaceSource: AppRepository["createWorkspaceSource"] = (input) => this.workspaceSourcesRepository.createWorkspaceSource(input);
  deleteWorkspaceSource: AppRepository["deleteWorkspaceSource"] = (id) => this.workspaceSourcesRepository.deleteWorkspaceSource(id);
  listActiveChatSourceIds: AppRepository["listActiveChatSourceIds"] = (threadId) => this.workspaceSourcesRepository.listActiveChatSourceIds(threadId);
  setChatSourceActive: AppRepository["setChatSourceActive"] = (threadId, sourceId, active) => this.workspaceSourcesRepository.setChatSourceActive(threadId, sourceId, active);

  loadSettings: AppRepository["loadSettings"] = () => this.settingsModelsRepository.loadSettings();
  saveSettings: AppRepository["saveSettings"] = (settings) => this.settingsModelsRepository.saveSettings(settings);
  listProviderConfigs: AppRepository["listProviderConfigs"] = () => this.settingsModelsRepository.listProviderConfigs();
  createProviderConfig: AppRepository["createProviderConfig"] = (input) => this.settingsModelsRepository.createProviderConfig(input);
  updateProviderCredentialMetadata: AppRepository["updateProviderCredentialMetadata"] = (id, credentialHint, fingerprint) => this.settingsModelsRepository.updateProviderCredentialMetadata(id, credentialHint, fingerprint);
  updateProviderCustomOutputTokenField: AppRepository["updateProviderCustomOutputTokenField"] = (id, field) => this.settingsModelsRepository.updateProviderCustomOutputTokenField(id, field);
  updateProviderCustomCompatibilityProfile: AppRepository["updateProviderCustomCompatibilityProfile"] = (id, profile) => this.settingsModelsRepository.updateProviderCustomCompatibilityProfile(id, profile);
  updateProviderCustomStreamingEnabled: AppRepository["updateProviderCustomStreamingEnabled"] = (id, enabled) => this.settingsModelsRepository.updateProviderCustomStreamingEnabled(id, enabled);
  deleteProviderConfig: AppRepository["deleteProviderConfig"] = (id) => this.settingsModelsRepository.deleteProviderConfig(id);
  updateProviderConnectionStatus: AppRepository["updateProviderConnectionStatus"] = (id, status, error) => this.settingsModelsRepository.updateProviderConnectionStatus(id, status, error);
  listProviderModels: AppRepository["listProviderModels"] = (providerConfigId) => this.settingsModelsRepository.listProviderModels(providerConfigId);
  replaceProviderModels: AppRepository["replaceProviderModels"] = (providerConfigId, models) => this.settingsModelsRepository.replaceProviderModels(providerConfigId, models);
  setProviderModelFavorite: AppRepository["setProviderModelFavorite"] = (providerConfigId, modelId, favorite) => this.settingsModelsRepository.setProviderModelFavorite(providerConfigId, modelId, favorite);
  clearProviderModelCache: AppRepository["clearProviderModelCache"] = () => this.settingsModelsRepository.clearProviderModelCache();

  listTargets: AppRepository["listTargets"] = (collection) => this.targetsRepository.listTargets(collection);
  listArchivedTargets: AppRepository["listArchivedTargets"] = () => this.targetsRepository.listArchivedTargets();
  createTarget: AppRepository["createTarget"] = (input) => this.targetsRepository.createTarget(input);
  syncFactoryTrainingTargetClassification: AppRepository["syncFactoryTrainingTargetClassification"] = (id, sourceMetadata) => this.targetsRepository.syncFactoryTrainingTargetClassification(id, sourceMetadata);
  updateTarget: AppRepository["updateTarget"] = (id, input) => this.targetsRepository.updateTarget(id, input);
  archiveTarget: AppRepository["archiveTarget"] = (id) => this.targetsRepository.archiveTarget(id);
  restoreTarget: AppRepository["restoreTarget"] = (id) => this.targetsRepository.restoreTarget(id);
  previewPermanentDelete: AppRepository["previewPermanentDelete"] = async (kind, id) => kind === "telepathic_series" ? previewBrowserTelepathicDelete(this.atomicMemory.storage,id) : previewBrowserPermanentDelete(this.atomicMemory.storage, kind, id);
  purgeProfile: AppRepository["purgeProfile"] = async (id) => withBrowserDreamingWrites(() => purgeBrowserPermanentDelete(this.atomicMemory.storage, "profile", id));
  purgeWorkspace: AppRepository["purgeWorkspace"] = async (id) => withBrowserDreamingWrites(() => purgeBrowserPermanentDelete(this.atomicMemory.storage, "workspace", id));
  purgeChatThread: AppRepository["purgeChatThread"] = async (id) => withBrowserDreamingWrites(() => purgeBrowserPermanentDelete(this.atomicMemory.storage, "conversation", id));
  purgeRvSession: AppRepository["purgeRvSession"] = async (id) => withBrowserDreamingWrites(() => purgeBrowserPermanentDelete(this.atomicMemory.storage, "rv_session", id));
  purgeTrainingRun: AppRepository["purgeTrainingRun"] = async (id) => withBrowserDreamingWrites(() => purgeBrowserPermanentDelete(this.atomicMemory.storage, "training", id));
  purgeResearchProject: AppRepository["purgeResearchProject"] = async (id) => withBrowserDreamingWrites(() => purgeBrowserPermanentDelete(this.atomicMemory.storage, "research", id));
  purgeTelepathicSeries: AppRepository["purgeTelepathicSeries"] = async (id,revision) => withBrowserDreamingWrites(() => purgeBrowserPermanentDelete(this.atomicMemory.storage,"telepathic_series",id,revision));
  purgeTarget: AppRepository["purgeTarget"] = async (id) => purgeBrowserPermanentDelete(this.atomicMemory.storage, "target", id);
  recordTargetUsage: AppRepository["recordTargetUsage"] = (input) => this.targetsRepository.recordTargetUsage(input);
  listTargetUsage: AppRepository["listTargetUsage"] = () => this.targetsRepository.listTargetUsage();

  listCustomProtocols: AppRepository["listCustomProtocols"] = (language) => this.customProtocolsRepository.listCustomProtocols(language);
  saveCustomProtocolVersion: AppRepository["saveCustomProtocolVersion"] = (input) => this.customProtocolsRepository.saveCustomProtocolVersion(input);

  createRvSession: AppRepository["createRvSession"] = (input) => this.sessionsRepository.createRvSession(input);
  updateRvSessionState: AppRepository["updateRvSessionState"] = (id, state, stopReason) => this.sessionsRepository.updateRvSessionState(id, state, stopReason);
  appendSessionEvent: AppRepository["appendSessionEvent"] = (sessionId, event) => this.sessionsRepository.appendSessionEvent(sessionId, event);
  appendSessionEventWithProviderState: AppRepository["appendSessionEventWithProviderState"] = (sessionId, event, state) => this.sessionsRepository.appendSessionEventWithProviderState(sessionId, event, state);
  getSessionEventProviderState: AppRepository["getSessionEventProviderState"] = (sessionEventId) => this.sessionsRepository.getSessionEventProviderState(sessionEventId);
  listSessionEvents: AppRepository["listSessionEvents"] = (sessionId) => this.sessionsRepository.listSessionEvents(sessionId);
  withPostRevealReviewLease<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    return this.sessionsRepository.withPostRevealReviewLease(sessionId, task);
  }
  assertPostRevealReviewLease: AppRepository["assertPostRevealReviewLease"] = (sessionId) => this.sessionsRepository.assertPostRevealReviewLease(sessionId);
  postRevealReviewLeaseSignal: AppRepository["postRevealReviewLeaseSignal"] = (sessionId) => this.sessionsRepository.postRevealReviewLeaseSignal(sessionId);
  updatePreRevealTranscript: AppRepository["updatePreRevealTranscript"] = (sessionId, transcript) => this.sessionsRepository.updatePreRevealTranscript(sessionId, transcript);
  appendPostRevealTurn: AppRepository["appendPostRevealTurn"] = (sessionId, role, content, metadata) => this.sessionsRepository.appendPostRevealTurn(sessionId, role, content, metadata);
  appendPostRevealTurnWithProviderState: AppRepository["appendPostRevealTurnWithProviderState"] = (sessionId, content, state) => this.sessionsRepository.appendPostRevealTurnWithProviderState(sessionId, content, state);
  saveSessionSnapshot: AppRepository["saveSessionSnapshot"] = (sessionId, snapshot, hash) => this.sessionsRepository.saveSessionSnapshot(sessionId, snapshot, hash);
  getSessionSnapshot: AppRepository["getSessionSnapshot"] = (sessionId) => this.sessionsRepository.getSessionSnapshot(sessionId);
  sealPreReveal: AppRepository["sealPreReveal"] = (sessionId, transcript, hash) => this.sessionsRepository.sealPreReveal(sessionId, transcript, hash);
  acceptReveal: AppRepository["acceptReveal"] = (sessionId, reveal) => this.sessionsRepository.acceptReveal(sessionId, reveal);
  getReveal: AppRepository["getReveal"] = (sessionId) => this.sessionsRepository.getReveal(sessionId);
  getViewerEvidence: AppRepository["getViewerEvidence"] = (sessionId) => this.sessionsRepository.getViewerEvidence(sessionId);
  getRvSession: AppRepository["getRvSession"] = (id) => this.sessionsRepository.getRvSession(id);
  listRvSessions: AppRepository["listRvSessions"] = (workspaceId) => this.sessionsRepository.listRvSessions(workspaceId);
  listArchivedRvSessions: AppRepository["listArchivedRvSessions"] = async () => {
    const trainingSessionIds = new Set([...(await this.trainingRepository.listTrainingRuns()), ...(await this.trainingRepository.listArchivedTrainingRuns())].flatMap((run) => [...(run.sessionIds ?? []), ...(run.activeTargetCheckpoint?.sessionId ? [run.activeTargetCheckpoint.sessionId] : [])]));
    return (await this.sessionsRepository.listArchivedRvSessions()).filter((session) => !session.researchProjectId && !trainingSessionIds.has(session.id));
  };
  archiveRvSession: AppRepository["archiveRvSession"] = async (id) => {
    const session = await this.sessionsRepository.getRvSession(id);
    if (!session || session.archivedAt) throw new Error("Active RV Session not found.");
    if (session.researchProjectId) throw new Error("Research-owned sessions are archived with their Research project.");
    const trainingOwned = [...(await this.trainingRepository.listTrainingRuns()), ...(await this.trainingRepository.listArchivedTrainingRuns())].some((run) => (run.sessionIds ?? []).includes(id) || run.activeTargetCheckpoint?.sessionId === id);
    if (trainingOwned) throw new Error("Training-owned sessions are archived with their Training run.");
    await this.sessionsRepository.archiveRvSession(id);
  };
  restoreRvSession: AppRepository["restoreRvSession"] = async (id) => {
    const session = await this.sessionsRepository.getRvSession(id);
    if (!session?.archivedAt) throw new Error("Archived RV Session not found.");
    if (session.researchProjectId) throw new Error("Research-owned sessions are restored with their Research project.");
    const trainingOwned = [...(await this.trainingRepository.listTrainingRuns()), ...(await this.trainingRepository.listArchivedTrainingRuns())].some((run) => (run.sessionIds ?? []).includes(id) || run.activeTargetCheckpoint?.sessionId === id);
    if (trainingOwned) throw new Error("Training-owned sessions are restored with their Training run.");
    await this.sessionsRepository.restoreRvSession(id);
  };
  listRecentRvSessions: AppRepository["listRecentRvSessions"] = async (limit) => {
    const workspaces = await this.workspacesConversationsRepository.listWorkspaces();
    return this.sessionsRepository.listRecentRvSessions(workspaces.map((workspace) => workspace.id), limit);
  };
  addTargetClarification: AppRepository["addTargetClarification"] = (sessionId, content) => this.sessionsRepository.addTargetClarification(sessionId, content);
  listTargetClarifications: AppRepository["listTargetClarifications"] = (sessionId) => this.sessionsRepository.listTargetClarifications(sessionId);

  createMonitorRun: AppRepository["createMonitorRun"] = (input) => this.monitorRepository.createMonitorRun(input);
  appendMonitorIntervention: AppRepository["appendMonitorIntervention"] = (monitorRunId, intervention) => this.monitorRepository.appendMonitorIntervention(monitorRunId, intervention);
  listMonitorRuns: AppRepository["listMonitorRuns"] = (workspaceId) => this.monitorRepository.listMonitorRuns(workspaceId);
  listMonitorInterventions: AppRepository["listMonitorInterventions"] = (monitorRunId) => this.monitorRepository.listMonitorInterventions(monitorRunId);

  recordFrozenJudgeResult: AppRepository["recordFrozenJudgeResult"] = (run, score) => this.judgeRepository.recordFrozenJudgeResult(run, score);
  recordFrozenJudgeResults: AppRepository["recordFrozenJudgeResults"] = (results) => this.judgeRepository.recordFrozenJudgeResults(results);
  listJudgeScores: AppRepository["listJudgeScores"] = (sessionId) => this.judgeRepository.listJudgeScores(sessionId);

  createResearchProject: AppRepository["createResearchProject"] = (config) => this.researchRepository.createResearchProject(config);
  getResearchProject: AppRepository["getResearchProject"] = (id) => this.researchRepository.getResearchProject(id);
  listResearchProjects: AppRepository["listResearchProjects"] = (workspaceId) => this.researchRepository.listResearchProjects(workspaceId);
  listArchivedResearchProjects: AppRepository["listArchivedResearchProjects"] = () => this.researchRepository.listArchivedResearchProjects();

  async archiveResearchProject(id: string): Promise<void> {
    const project = (await this.researchRepository.listResearchProjects()).find((item) => item.id === id);
    if (!project) throw new Error("Active Research project not found.");
    const sessionIds = (await this.sessionsRepository.listRvSessions(project.workspaceId)).filter((session) => session.researchProjectId === id).map((session) => session.id);
    const changed: string[] = [];
    try {
      for (const sessionId of sessionIds) { await this.sessionsRepository.archiveRvSession(sessionId); changed.push(sessionId); }
      await this.researchRepository.archiveResearchProject(id);
    } catch (cause) {
      for (const sessionId of changed.reverse()) await this.sessionsRepository.restoreRvSession(sessionId).catch(() => undefined);
      throw cause;
    }
  }

  async restoreResearchProject(id: string): Promise<void> {
    const project = (await this.researchRepository.listArchivedResearchProjects()).find((item) => item.id === id);
    if (!project) throw new Error("Archived Research project not found.");
    const sessionIds = (await this.sessionsRepository.listArchivedRvSessions()).filter((session) => session.researchProjectId === id).map((session) => session.id);
    const changed: string[] = [];
    try {
      for (const sessionId of sessionIds) { await this.sessionsRepository.restoreRvSession(sessionId); changed.push(sessionId); }
      await this.researchRepository.restoreResearchProject(id);
    } catch (cause) {
      for (const sessionId of changed.reverse()) await this.sessionsRepository.archiveRvSession(sessionId).catch(() => undefined);
      throw cause;
    }
  }

  setResearchProjectState: AppRepository["setResearchProjectState"] = (id, state) => this.researchRepository.setResearchProjectState(id, state);
  lockResearchProject: AppRepository["lockResearchProject"] = (id, plan) => this.researchRepository.lockResearchProject(id, plan);
  listResearchConditions: AppRepository["listResearchConditions"] = (projectId) => this.researchRepository.listResearchConditions(projectId);
  listResearchAssignments: AppRepository["listResearchAssignments"] = (projectId) => this.researchRepository.listResearchAssignments(projectId);
  listBlindingMappings: AppRepository["listBlindingMappings"] = (projectId) => this.researchRepository.listBlindingMappings(projectId);
  updateResearchAssignment: AppRepository["updateResearchAssignment"] = (id, sessionId, status) => this.researchRepository.updateResearchAssignment(id, sessionId, status);
  async initializeResearchSession(assignmentId: string, input: Parameters<AppRepository["initializeResearchSession"]>[1]): Promise<Awaited<ReturnType<AppRepository["initializeResearchSession"]>>> {
    const session = await this.sessionsRepository.createRvSession(input);
    try {
      await this.sessionsRepository.appendSessionEvent(session.id, { eventType: "SESSION_CREATED", role: "controller", metadata: { sessionCode: session.sessionCode, researchInitialization: true } });
      await this.researchRepository.updateResearchAssignment(assignmentId, session.id, "Initializing");
      return session;
    } catch (cause) {
      // BrowserRepository is a development fallback without SQLite FK transactions. Keep the assignment authoritative;
      // production SQLite uses one atomic transaction in SqliteRepository.initializeResearchSession().
      throw cause;
    }
  }
  saveResearchResults: AppRepository["saveResearchResults"] = (projectId, results, hash) => this.researchRepository.saveResearchResults(projectId, results, hash);
  getResearchResults: AppRepository["getResearchResults"] = (projectId) => this.researchRepository.getResearchResults(projectId);

  recordExport: AppRepository["recordExport"] = (workspaceId, researchProjectId, exportType, artifactPath, manifestHash) => this.exportRepository.recordExport(workspaceId, researchProjectId, exportType, artifactPath, manifestHash);

}
