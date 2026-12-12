import { DreamingV2Repository } from "./dreamingV2";
import { SqliteDreamingV2Store } from "./sqlite/dreamingV2Store";
import { SqliteDreamingMemoryStore } from "./sqlite/dreamingMemoryStore";
import { SqliteDreamingRunStore } from "./sqlite/dreamingRunStore";
import { SqliteSingleDreaming053Store } from "./sqlite/singleDreaming053Store";
import { DreamingRuns } from "./dreamingRuns";
import { SqliteNativeConnectionsRepository } from "./sqlite/nativeConnectionsRepository";
import { planTrainingArchive } from "../application/trainingArchive";
import { SqliteWorkspaceSourcesRepository } from "./sqlite/workspaceSourcesRepository";
import { SqliteCustomProtocolsRepository } from "./sqlite/customProtocolsRepository";
import { evaluationKey, evaluationPrefix, validateResearchEvaluation, assertEvaluationUpdate, type ResearchEvaluation } from "../research/evaluationTypes";
import { validateResearchTermination, researchTerminationKey, researchScope, canEndResearchExecution } from "../research/executionLifecycle";
import { registerAbortOwnership, WorkflowAbortError } from "../application/abortOwnership";
import { ownSqliteWorkflow } from "./sqlite/workflowOwnership";
import type { WorkflowContext, WorkflowScope } from "../application/workflowOwnership";
import { workflowOwnershipNative, executeWorkflowOwnedDatabaseTransaction } from "./databaseNative";
import Database from "@tauri-apps/plugin-sql";
import type { CreateProfileInput, Profile, ProfileAiConfigurationInput, UpdateProfileInput } from "../types";
import type { AppRepository } from "./repository";
import { createId, nowIso } from "./repository";
import { createDatabaseSnapshotNative, executeDatabaseTransaction, executeDatabaseWrite, executeTelepathicFencedDatabaseTransaction,
  executePostRevealReviewFencedDatabaseTransaction, initializeDatabaseNative, selectDatabaseReadonly, type DatabaseTransactionStatement } from "./databaseNative";
import { sqliteWriteCoordinator } from "./sqliteWriteCoordinator";
import { SqliteProfilesRepository } from "./sqlite/profilesRepository";
import { SqliteTargetsRepository } from "./sqlite/targetsRepository";
import { SqliteSettingsModelsRepository } from "./sqlite/settingsModelsRepository";
import { SqliteWorkspacesConversationsRepository } from "./sqlite/workspacesConversationsRepository";
import { SqliteSessionsRepository } from "./sqlite/sessionsRepository";
import { SqliteTrainingRepository } from "./sqlite/trainingRepository";
import { SqliteTelepathicExchangeRepository } from "./sqlite/telepathicExchangeRepository";
import { SqliteAiCenterRepository } from "./sqlite/aiCenterRepository";
import { SqliteFieldGuideRepository } from "./sqlite/fieldGuideRepository";
import { SqliteSingleFieldGuideRepository } from "./sqlite/singleFieldGuideRepository";
import { SqliteMonitorRepository } from "./sqlite/monitorRepository";
import { SqliteJudgeRepository } from "./sqlite/judgeRepository";
import { SqliteResearchRepository } from "./sqlite/researchRepository";
import { SqliteExportRepository } from "./sqlite/exportRepository";
import { SqliteControlledPurge } from "./sqlite/controlledPurge";

export class SqliteRepository implements AppRepository {
  async getFieldGuideStorageContractVersion(): Promise<1 | 2> {
    // Query only the on-disk schema; an optional sidecar getter is not proof
    // of a completed 053 migration. A missing/incomplete table fails closed.
    const columns = await selectDatabaseReadonly<Array<{name: string}>>(
      "SELECT name FROM pragma_table_info('field_guide_settings')",
    );
    const names = new Set(columns.map(column => column.name));
    if (!["ai_identity_id", "capacity_tokens", "active_version_id", "updated_at"].every(name => names.has(name))) {
      throw Error("Field Guide settings schema is missing required columns.");
    }
    if (names.has("language")) return 1;
    const ledger = await selectDatabaseReadonly<Array<{version:number;success:number}>>(
      "SELECT version, success FROM _sqlx_migrations WHERE version=53",
    );
    if (ledger.length!==1 || ledger[0].version!==53 || ledger[0].success!==1) {
      throw Error("Single Field Guide 053 requires committed migration ledger.");
    }
    return 2;
  }

  /** Contract-2 sidecar, available only once 053 is atomically installed.
   * No implicit migration or fallback to language-keyed rows. */
  get singleFieldGuide() {
    return new SqliteSingleFieldGuideRepository({
      select: <T>(query: string, values?: unknown[]) => selectDatabaseReadonly<T>(query, values ?? []),
      executeWrite: (query: string, values?: unknown[]) => this.executeWrite(query, values),
    });
  }

  async listLegacyDreaming053(scope: import("./sqlite/singleDreaming053Store").SingleDreamingScope) {
    const fixedScope=structuredClone(scope);
    if (await this.getFieldGuideStorageContractVersion()!==2)
      throw Error("Historical Dreaming 053 view requires committed migration 053.");
    return this.singleDreamingHistoryReader().listLegacy(fixedScope);
  }

  private singleDreamingHistoryReader() {
    return new SqliteSingleDreaming053Store({
      select: <T>(query:string,values:unknown[])=>selectDatabaseReadonly<T>(query,values),
      fixedWrite: async()=>{ throw Error("Read-only Dreaming history cannot write."); },
      assertWritable053: async()=>{ throw Error("Read-only Dreaming history cannot write."); },
    });
  }

  async listSingleDreaming053(scope: import("./sqlite/singleDreaming053Store").SingleDreamingScope) {
    const fixedScope = structuredClone(scope);
    if (await this.getFieldGuideStorageContractVersion() !== 2)
      throw Error("Contract-2 Dreaming history requires committed 053.");
    return this.singleDreamingHistoryReader().list(fixedScope);
  }

  /** This is reachable only through a workflow-owned repository. The native
   * dispatcher still enforces the immutable snapshot and SQLite 053 triggers.
   * UI Start/Resume remains gated until FG-4 is fully integrated. */
  get singleDreaming053() {
    const context=this.workflowContext;
    return new SqliteSingleDreaming053Store({
      select: <T>(query:string,values:unknown[])=> selectDatabaseReadonly<T>(query,values),
      fixedWrite: (query:string,values:unknown[])=> this.executeWrite(query,values),
      assertWritable053: async()=>{
        if (!context || context.closed || context.signal.aborted)
          throw Error("Contract-2 Dreaming requires active workflow ownership.");
        if (await this.getFieldGuideStorageContractVersion()!==2)
          throw Error("Contract-2 Dreaming requires committed migration 053.");
        await workflowOwnershipNative({action:"check",profileId:context.profileId,
          owner:context.owner,version:context.version,entities:context.entities});
      },
    });
  }

  get dreaming() {
    const io = { select: selectDatabaseReadonly, write: (query: string, values: unknown[]) => this.executeWrite(query, values) };
    return new DreamingRuns(new SqliteDreamingRunStore(io), Date.now, new SqliteDreamingMemoryStore(io));
  }

  get dreamingV2() {
    const io = { select: selectDatabaseReadonly, write: (query: string, values: unknown[]) => this.executeWrite(query, values) };
    return new DreamingV2Repository(new SqliteDreamingV2Store(io));
  }

  get nativeConnections() { return new SqliteNativeConnectionsRepository({select:(q,v)=>selectDatabaseReadonly(q,v??[]),executeTransaction:s=>this.executeTransaction(s)}); }

  async listResearchEvaluations(projectId: string): Promise<ResearchEvaluation[]> {
    const prefix = `${evaluationPrefix}${projectId}:`;
    const rows = await selectDatabaseReadonly<Array<{value:string}>>("SELECT value FROM app_settings WHERE substr(key,1,length($1))=$1 ORDER BY key", [prefix]);
    return rows.map(row => validateResearchEvaluation(JSON.parse(row.value),{projectId})).sort((a,b)=>a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }
  async getResearchEvaluation(projectId:string,id:string):Promise<ResearchEvaluation|null> {
    const rows=await selectDatabaseReadonly<Array<{value:string}>>("SELECT value FROM app_settings WHERE key=$1",[evaluationKey(projectId,id)]);
    return rows[0]?validateResearchEvaluation(JSON.parse(rows[0].value),{projectId,id}):null;
  }
  async saveResearchEvaluation(record:ResearchEvaluation,expectedRevision:number):Promise<void> {
    const c=this.workflowContext;
    if(!c || c.closed || c.profileId!==`research:${record.projectId}` || c.entities.length!==1 || c.entities[0].kind!=="research_evaluation")throw new Error("Research evaluation ownership is required.");
    assertEvaluationUpdate(await this.getResearchEvaluation(record.projectId,record.id),record,expectedRevision);
    await this.writes.run(()=>workflowOwnershipNative({action:"evaluationSave",profileId:c.profileId,owner:c.owner,version:c.version,record,expectedRevision}));
  }

  async getResearchExecutionTermination(projectId:string):Promise<import("../research/executionLifecycle").ResearchExecutionTermination|null>{
    const rows=await selectDatabaseReadonly<Array<{value:string}>>("SELECT value FROM app_settings WHERE key=$1",[researchTerminationKey(projectId)]);
    return rows[0]?validateResearchTermination(JSON.parse(rows[0].value)):null;
  }
  async endResearchExecution(projectId:string,endedAt=new Date().toISOString()):Promise<import("../research/executionLifecycle").ResearchExecutionTermination>{
    return this.withWorkflowOwnership({...researchScope(projectId),terminal:true,entity:{kind:"research",id:projectId,allowEnded:true}},async owned=>{
      const current=await owned.getResearchProject(projectId);if(!current)throw new Error("Research project not found");
      const existing=await owned.getResearchExecutionTermination(projectId);if(existing)return existing;
      if(!canEndResearchExecution(current))throw new Error("Research execution cannot be ended in this state");
      const context=(owned as SqliteRepository).workflowContext!;
      return validateResearchTermination(await workflowOwnershipNative({action:"endResearch",profileId:context.profileId,owner:context.owner,version:context.version,endedAt}));
    });
  }
  async getWorkflowResearchProjectId(sessionId:string):Promise<string|undefined>{return (await this.getRvSession(sessionId))?.researchProjectId;}
  async getWorkflowProfileId(sessionId:string):Promise<string> {
    const session=await this.getRvSession(sessionId);
    const profileId=session?.profileId ?? (await this.getSessionSnapshot(sessionId))?.profileId;
    if(!profileId)throw new Error("RV ownership requires the durable Profile identity.");
    return profileId;
  }
  private readonly writes = sqliteWriteCoordinator("sqlite:rv_harness.db");
  private readonly workspaceSourcesRepository: SqliteWorkspaceSourcesRepository;
  private readonly customProtocolsRepository: SqliteCustomProtocolsRepository;
  private readonly profilesRepository: SqliteProfilesRepository;
  private readonly targetsRepository: SqliteTargetsRepository;
  private readonly settingsModelsRepository: SqliteSettingsModelsRepository;
  private readonly workspacesConversationsRepository: SqliteWorkspacesConversationsRepository;
  private readonly researchRepository: SqliteResearchRepository;
  private readonly sessionsRepository: SqliteSessionsRepository;
  private readonly trainingRepository: SqliteTrainingRepository;
  private readonly telepathicExchangeRepository: SqliteTelepathicExchangeRepository;
  private readonly aiCenterRepository: SqliteAiCenterRepository;
  private readonly fieldGuideRepository: SqliteFieldGuideRepository;
  private readonly monitorRepository: SqliteMonitorRepository;
  private readonly judgeRepository: SqliteJudgeRepository;
  private readonly exportRepository: SqliteExportRepository;
  private readonly controlledPurge: SqliteControlledPurge;

  readonly recoveryOwner: object;
  private constructor(private readonly db: Database, private readonly workflowContext?:WorkflowContext, recoveryOwner?: object) {
    this.recoveryOwner = recoveryOwner ?? this;
    this.workspaceSourcesRepository = new SqliteWorkspaceSourcesRepository({
      select: <T>(query: string, values?: unknown[]) => selectDatabaseReadonly<T>(query, values ?? []),
      executeWrite: (query: string, values?: unknown[]) => this.executeWrite(query, values),
    });
    this.customProtocolsRepository = new SqliteCustomProtocolsRepository({
      select: <T>(query: string, values?: unknown[]) => selectDatabaseReadonly<T>(query, values ?? []),
      executeWrite: (query: string, values?: unknown[]) => this.executeWrite(query, values),
    });
    this.profilesRepository = new SqliteProfilesRepository({
      select: <T>(query: string, bindValues?: unknown[]) => selectDatabaseReadonly<T>(query, bindValues ?? []),
      executeWrite: (query: string, bindValues?: unknown[]) => this.executeWrite(query, bindValues),
    });
    this.targetsRepository = new SqliteTargetsRepository({
      select: <T>(query: string, bindValues?: unknown[]) => selectDatabaseReadonly<T>(query, bindValues ?? []),
      executeWrite: (query: string, bindValues?: unknown[]) => this.executeWrite(query, bindValues),
    });
    this.settingsModelsRepository = new SqliteSettingsModelsRepository({
      select: <T>(query: string, bindValues?: unknown[]) => selectDatabaseReadonly<T>(query, bindValues ?? []),
      executeWrite: (query: string, bindValues?: unknown[]) => this.executeWrite(query, bindValues),
      executeTransaction: (statements) => this.executeTransaction(statements),
    });
    this.workspacesConversationsRepository = new SqliteWorkspacesConversationsRepository({
      select: <T>(query: string, bindValues?: unknown[]) => selectDatabaseReadonly<T>(query, bindValues ?? []),
      executeWrite: (query: string, bindValues?: unknown[]) => this.executeWrite(query, bindValues),
      executeTransaction: (statements) => this.executeTransaction(statements),
    });
    this.researchRepository = new SqliteResearchRepository({
      select: <T>(query: string, bindValues?: unknown[]) => selectDatabaseReadonly<T>(query, bindValues ?? []),
      executeWrite: (query: string, bindValues?: unknown[]) => this.executeWrite(query, bindValues),
      executeTransaction: (statements) => this.executeTransaction(statements),
    });
    this.sessionsRepository = new SqliteSessionsRepository({
      select: <T>(query: string, bindValues?: unknown[]) => selectDatabaseReadonly<T>(query, bindValues ?? []),
      executeWrite: (query: string, bindValues?: unknown[]) => this.executeWrite(query, bindValues),
      executeTransaction: (statements) => this.executeTransaction(statements),
      executePostRevealReviewFencedTransaction: (input) => this.writes.run(() => this.workflowContext ? executeWorkflowOwnedDatabaseTransaction(this.workflowContext,input.statements,input) : executePostRevealReviewFencedDatabaseTransaction(input)),
      isResearchScoresFrozen: (projectId) => this.researchRepository.isScoresFrozen(projectId),
    });
    this.trainingRepository = new SqliteTrainingRepository({
      select: <T>(query: string, bindValues?: unknown[]) => selectDatabaseReadonly<T>(query, bindValues ?? []),
      executeWrite: (query: string, bindValues?: unknown[]) => this.executeWrite(query, bindValues),
    });
    this.telepathicExchangeRepository = new SqliteTelepathicExchangeRepository({
      select: <T>(query: string, bindValues?: unknown[]) => selectDatabaseReadonly<T>(query, bindValues ?? []),
      executeWrite: (query: string, bindValues?: unknown[]) => this.executeWrite(query, bindValues),
      executeTransaction: (statements) => this.executeTransaction(statements),
      executeFencedTransaction: (input) => this.writes.run(() => executeTelepathicFencedDatabaseTransaction(input)),
    });
    this.aiCenterRepository = new SqliteAiCenterRepository({
      select: <T>(query: string, bindValues?: unknown[]) => selectDatabaseReadonly<T>(query, bindValues ?? []),
      executeWrite: (query: string, bindValues?: unknown[]) => this.executeWrite(query, bindValues),
      executeTransaction: (statements) => this.executeTransaction(statements),
    });
    this.fieldGuideRepository = new SqliteFieldGuideRepository({
      select: <T>(query: string, bindValues?: unknown[]) => selectDatabaseReadonly<T>(query, bindValues ?? []),
      executeWrite: (query: string, bindValues?: unknown[]) => this.executeWrite(query, bindValues),
      executeTransaction: (statements) => this.executeTransaction(statements),
    });
    this.monitorRepository = new SqliteMonitorRepository({
      select: <T>(query: string, bindValues?: unknown[]) => selectDatabaseReadonly<T>(query, bindValues ?? []),
      executeWrite: (query: string, bindValues?: unknown[]) => this.executeWrite(query, bindValues),
    });
    this.judgeRepository = new SqliteJudgeRepository({
      select: <T>(query: string, bindValues?: unknown[]) => selectDatabaseReadonly<T>(query, bindValues ?? []),
      executeTransaction: (statements) => this.executeTransaction(statements),
    });
    this.exportRepository = new SqliteExportRepository({
      executeWrite: (query: string, bindValues?: unknown[]) => this.executeWrite(query, bindValues),
    });
    this.controlledPurge = new SqliteControlledPurge({
      select: <T>(query: string, bindValues?: unknown[]) => selectDatabaseReadonly<T>(query, bindValues ?? []),
    });
  }

  static async connect(): Promise<SqliteRepository> {
    const db = await Database.load("sqlite:rv_harness.db");
    const repository = new SqliteRepository(db);
    // WAL keeps readers responsive while the single coordinated writer persists evidence.
    await repository.writes.run(() => initializeDatabaseNative());
    return repository;
  }

  private executeWrite(query: string, bindValues?: unknown[]) {
    return this.writes.run(async () => this.workflowContext ? { rowsAffected:(await executeWorkflowOwnedDatabaseTransaction(this.workflowContext,[{query,values:bindValues??[]}]))[0] } : executeDatabaseWrite(query, bindValues ?? []));
  }

  private executeTransaction(statements: DatabaseTransactionStatement[]) {
    return this.writes.run(() => this.workflowContext ? executeWorkflowOwnedDatabaseTransaction(this.workflowContext,statements) : executeDatabaseTransaction(statements));
  }

  private readonly workflowOwners = new Map<string,string>();
  async getWorkflowOwnership(profileId:string):Promise<"idle"|"local"|"other"|"unknown"> {
    try { const state=await workflowOwnershipNative<{active:boolean;owner:string|null}>({action:"inspect",profileId});return state.active ? (state.owner===this.workflowOwners.get(profileId)?"local":"other") : "idle"; } catch {return "unknown";}
  }
  async withWorkflowOwnership<T>(scope:WorkflowScope,task:(repository:AppRepository,signal:AbortSignal)=>Promise<T>):Promise<T> {
    if(this.workflowContext) {
      if(scope.terminal)throw new Error("End requires the active workflow to settle first");
      const context=this.workflowContext;if(context.closed || context.profileId!==scope.profileId)throw new Error("Invalid or settled workflow ownership scope");
      const nested={...context,entities:[...context.entities.filter(entity=>entity.kind!==scope.entity.kind).map(entity=>({...entity,allowEnded:scope.entity.kind==="research"?entity.allowEnded:false})),scope.entity]};
      await workflowOwnershipNative({action:"check",profileId:context.profileId,owner:context.owner,version:context.version,entities:nested.entities});
      const ended=new AbortController();nested.signal=AbortSignal.any([context.signal,...(scope.signal?[scope.signal]:[]),ended.signal]);
      registerAbortOwnership(nested.signal,async()=>{if(nested.closed)throw new Error("Workflow ownership has settled");await workflowOwnershipNative({action:"check",profileId:nested.profileId,owner:nested.owner,version:nested.version,entities:nested.entities.map(entity=>({...entity,allowEnded:false}))});},()=>({profileId:nested.profileId,owner:nested.owner,version:nested.version,entities:nested.entities.map(entity=>({...entity,allowEnded:false}))}));
      try{return await task(new SqliteRepository(this.db,nested,this.recoveryOwner),nested.signal);}finally{nested.closed=true;ended.abort(new WorkflowAbortError("workflow_settled","Workflow settled"));}
    }
    return ownSqliteWorkflow(scope,context=>new SqliteRepository(this.db,context,this.recoveryOwner),task,owner=>{if(owner)this.workflowOwners.set(scope.profileId,owner);else this.workflowOwners.delete(scope.profileId);});
  }
  async createDatabaseSnapshot(destinationPath: string): Promise<void> {
    await this.writes.run(() => createDatabaseSnapshotNative(destinationPath));
  }

  async closeForRestore(): Promise<void> {
    await this.writes.idle();
    await this.db.close();
  }

  ensureAiIdentity: AppRepository["ensureAiIdentity"] = (input) => this.aiCenterRepository.ensureAiIdentity(input);
  listAiIdentities: AppRepository["listAiIdentities"] = (profileId) => this.aiCenterRepository.listAiIdentities(profileId);
  getViewerNoteBundle: AppRepository["getViewerNoteBundle"] = (aiIdentityId) => this.aiCenterRepository.getViewerNoteBundle(aiIdentityId);
  getExistingViewerNoteBundle: AppRepository["getExistingViewerNoteBundle"] = (aiIdentityId) => this.aiCenterRepository.getExistingViewerNoteBundle(aiIdentityId);
  listViewerNoteVersions: AppRepository["listViewerNoteVersions"] = (aiIdentityId) => this.aiCenterRepository.listViewerNoteVersions(aiIdentityId);
  listViewerNoteActivationEvents: AppRepository["listViewerNoteActivationEvents"] = (aiIdentityId) => this.aiCenterRepository.listViewerNoteActivationEvents(aiIdentityId);
  listViewerNoteReflectionRuns: AppRepository["listViewerNoteReflectionRuns"] = (aiIdentityId) => this.aiCenterRepository.listViewerNoteReflectionRuns(aiIdentityId);
  setViewerNoteCapacity: AppRepository["setViewerNoteCapacity"] = (aiIdentityId, capacityTokens) => this.aiCenterRepository.setViewerNoteCapacity(aiIdentityId, capacityTokens);
  setViewerNotesDefaultEnabled: AppRepository["setViewerNotesDefaultEnabled"] = (aiIdentityId, enabled) => this.aiCenterRepository.setViewerNotesDefaultEnabled(aiIdentityId, enabled);
  beginViewerNoteReflection: AppRepository["beginViewerNoteReflection"] = (input) => this.aiCenterRepository.beginViewerNoteReflection(input);
  failViewerNoteReflection: AppRepository["failViewerNoteReflection"] = (runId, status, failureMessage, providerRequestId, rawFinalResponseSha256, attemptCount) => this.aiCenterRepository.failViewerNoteReflection(runId, status, failureMessage, providerRequestId, rawFinalResponseSha256, attemptCount);
  commitViewerNoteReflection: AppRepository["commitViewerNoteReflection"] = (input) => this.aiCenterRepository.commitViewerNoteReflection(input);
  restoreViewerNoteVersion: AppRepository["restoreViewerNoteVersion"] = (aiIdentityId, versionId, workspaceId) => this.aiCenterRepository.restoreViewerNoteVersion(aiIdentityId, versionId, workspaceId);
  detachViewerNoteSourceReferences: AppRepository["detachViewerNoteSourceReferences"] = (input) => this.aiCenterRepository.detachViewerNoteSourceReferences(input);
  getFieldGuideBundle: AppRepository["getFieldGuideBundle"] = (aiIdentityId, language) => this.fieldGuideRepository.getFieldGuideBundle(aiIdentityId, language);
  getExistingFieldGuideBundle: AppRepository["getExistingFieldGuideBundle"] = (aiIdentityId, language) => this.fieldGuideRepository.getExistingFieldGuideBundle(aiIdentityId, language);
  listFieldGuideVersions: AppRepository["listFieldGuideVersions"] = (aiIdentityId, language) => this.fieldGuideRepository.listFieldGuideVersions(aiIdentityId, language);
  listFieldGuideActivationEvents: AppRepository["listFieldGuideActivationEvents"] = (aiIdentityId, language) => this.fieldGuideRepository.listFieldGuideActivationEvents(aiIdentityId, language);
  listFieldGuideLegacyBaselines: AppRepository["listFieldGuideLegacyBaselines"] = (profileId) => this.fieldGuideRepository.listFieldGuideLegacyBaselines(profileId);
  createFieldGuideVersion: AppRepository["createFieldGuideVersion"] = (input) => this.fieldGuideRepository.createFieldGuideVersion(input);
  resolveLegacyFieldGuideBaseline: AppRepository["resolveLegacyFieldGuideBaseline"] = (input) => this.fieldGuideRepository.resolveLegacyFieldGuideBaseline(input);
  setFieldGuideCapacity: AppRepository["setFieldGuideCapacity"] = (aiIdentityId, language, capacityTokens) => this.fieldGuideRepository.setFieldGuideCapacity(aiIdentityId, language, capacityTokens);
  restoreFieldGuideVersion: AppRepository["restoreFieldGuideVersion"] = (aiIdentityId, language, versionId) => this.fieldGuideRepository.restoreFieldGuideVersion(aiIdentityId, language, versionId);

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
    if (!this.workflowContext) {
      return this.withWorkflowOwnership({ profileId: run.profileId, entity: { kind: "profile", id: run.profileId } },
        owned => restore ? owned.restoreTrainingRun(id) : owned.archiveTrainingRun(id));
    }
    const sessions = await Promise.all([...new Set([...(run.sessionIds ?? []), ...(run.activeTargetCheckpoint?.sessionId ? [run.activeTargetCheckpoint.sessionId] : [])])]
      .map(id => this.sessionsRepository.getRvSession(id)));
    const plan = planTrainingArchive(run, sessions.filter((session): session is NonNullable<typeof session> => Boolean(session)), restore, nowIso());
    const context = this.workflowContext;
    if (context.closed) throw new Error("Workflow ownership has settled; late writes are refused.");
    await this.writes.run(() => workflowOwnershipNative({
      action: "trainingArchive", profileId: context.profileId, owner: context.owner,
      version: context.version, entities: context.entities, plan,
    }));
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
    const prior = await selectDatabaseReadonly<Array<{ latest: string | null }>>("SELECT MAX(archived_at) AS latest FROM workspaces WHERE profile_id = $1", [id]);
    const latest = prior[0]?.latest ? Date.parse(prior[0].latest) : 0;
    const timestamp = new Date(Math.max(Date.now(), (Number.isFinite(latest) ? latest : 0) + 1)).toISOString();
    await this.executeTransaction([
      { query: "UPDATE workspaces SET archived_at = $1, updated_at = $1 WHERE profile_id = $2 AND archived_at IS NULL", values: [timestamp, id] },
      { query: "UPDATE profiles SET archived_at = $1, updated_at = $1 WHERE id = $2 AND archived_at IS NULL", values: [timestamp, id] },
    ]);
  }

  async restoreProfile(id: string): Promise<void> {
    const rows = await selectDatabaseReadonly<Array<{ archived_at: string }>>("SELECT archived_at FROM profiles WHERE id = $1 AND archived_at IS NOT NULL", [id]);
    const archivedAt = rows[0]?.archived_at;
    if (!archivedAt) throw new Error("Archived Profile not found.");
    const timestamp = nowIso();
    await this.executeTransaction([
      { query: "UPDATE profiles SET archived_at = NULL, updated_at = $1 WHERE id = $2", values: [timestamp, id] },
      { query: "UPDATE workspaces SET archived_at = NULL, updated_at = $1 WHERE profile_id = $2 AND archived_at = $3", values: [timestamp, id, archivedAt] },
    ]);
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

  async setProfileCredential(profileId: string, credentialId?: string, _provider?: string): Promise<void> {
    await this.profilesRepository.setProfileCredential(profileId, credentialId, _provider);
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
  previewPermanentDelete: AppRepository["previewPermanentDelete"] = (kind, id) => this.controlledPurge.preview(kind, id);
  purgeProfile: AppRepository["purgeProfile"] = (id) => this.controlledPurge.purge("profile", id);
  purgeWorkspace: AppRepository["purgeWorkspace"] = (id) => this.controlledPurge.purge("workspace", id);
  purgeChatThread: AppRepository["purgeChatThread"] = (id) => this.controlledPurge.purge("conversation", id);
  purgeRvSession: AppRepository["purgeRvSession"] = (id) => this.controlledPurge.purge("rv_session", id);
  purgeTrainingRun: AppRepository["purgeTrainingRun"] = (id) => this.controlledPurge.purge("training", id);
  purgeResearchProject: AppRepository["purgeResearchProject"] = (id) => this.controlledPurge.purge("research", id);
  purgeTelepathicSeries: AppRepository["purgeTelepathicSeries"] = (id,revision) => this.controlledPurge.purge("telepathic_series", id,revision);
  purgeTarget: AppRepository["purgeTarget"] = (id) => this.controlledPurge.purge("target", id);
  recordTargetUsage: AppRepository["recordTargetUsage"] = (input) => this.targetsRepository.recordTargetUsage(input);
  listTargetUsage: AppRepository["listTargetUsage"] = () => this.targetsRepository.listTargetUsage();

  listCustomProtocols: AppRepository["listCustomProtocols"] = (language) => this.customProtocolsRepository.listCustomProtocols(language);
  saveCustomProtocolVersion: AppRepository["saveCustomProtocolVersion"] = (input) => this.customProtocolsRepository.saveCustomProtocolVersion(input);

  createRvSession: AppRepository["createRvSession"] = async (input) => { const session=await this.sessionsRepository.createRvSession(input);if(this.workflowContext)this.workflowContext.entities=[...this.workflowContext.entities.filter(entity=>entity.kind!=="rv"),{kind:"rv",id:session.id,profileId:session.profileId}];return session; };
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
    const timestamp = nowIso();
    await this.executeTransaction([
      {
        query: `INSERT INTO rv_sessions
          (id, workspace_id, profile_id, session_code, state, run_type, pre_reveal_transcript, post_reveal_transcript, target_id, target_id_snapshot, research_project_id, created_at, updated_at)
          VALUES ($1, $2, $3, $4, 'Draft', $5, '', '', $6, $6, $7, $8, $8)`,
        values: [input.id, input.workspaceId, input.profileId, input.sessionCode, input.runType, input.targetId ?? null, input.researchProjectId ?? null, timestamp],
      },
      {
        query: "INSERT INTO session_events (id, session_id, sequence_number, event_type, role, content, metadata_json, created_at) SELECT $1, $2, COALESCE(MAX(sequence_number), 0) + 1, $3, $4, $5, $6, $7 FROM session_events WHERE session_id = $2",
        values: [createId("event"), input.id, "SESSION_CREATED", "controller", null, JSON.stringify({ sessionCode: input.sessionCode, researchInitialization: true }), timestamp],
      },
      { query: "UPDATE research_assignments SET session_id = $1, status = $2 WHERE id = $3", values: [input.id, "Initializing", assignmentId] },
    ]);
    return {
      id: input.id, workspaceId: input.workspaceId, profileId: input.profileId, sessionCode: input.sessionCode, state: "Draft", runType: input.runType,
      preRevealTranscript: "", postRevealTranscript: "", ...(input.targetId ? { targetId: input.targetId } : {}),
      ...(input.researchProjectId ? { researchProjectId: input.researchProjectId } : {}), createdAt: timestamp, updatedAt: timestamp,
    };
  }
  saveResearchResults: AppRepository["saveResearchResults"] = (projectId, results, hash) => this.researchRepository.saveResearchResults(projectId, results, hash);
  getResearchResults: AppRepository["getResearchResults"] = (projectId) => this.researchRepository.getResearchResults(projectId);

  recordExport: AppRepository["recordExport"] = (workspaceId, researchProjectId, exportType, artifactPath, manifestHash) => this.exportRepository.recordExport(workspaceId, researchProjectId, exportType, artifactPath, manifestHash);

}
