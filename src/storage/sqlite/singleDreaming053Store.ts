import { sha256Text } from "../../application/sha256";
import { DREAMING_SINGLE_WRITE_OPERATIONS } from "../dreamingWriteContract053";

/** FG-4B2: isolated contract-2 persistence boundary. This adapter does not
 * enable the legacy Dreaming start path. All mutations must use the native
 * fixed-operation dispatcher (including its savepoint and SQLite guards).
 * It is NOT a replacement for the application-wide lifecycle ownership fence. */
export type SingleDreamingVersion = 1 | 2;
export type SingleDreamingScope = { profileId: string; viewerId: string };
export type SingleDreamingProgress = {
  phase: "paused" | "running" | "cancelled";
  owner: string | null;
  ownerEpoch: number;
  expiresAt: number;
  attempts: unknown[];
  memoryConflict?: unknown;
  preflightRefusal?: unknown;
};
/** Historical 052 snapshots remain readable after 053. Resume requires
 * the native eligibility check. */
export type SingleDreamingLegacySummary = {
  id:string;scope:SingleDreamingScope;version:1|2;language:"pl"|"en";modelRoute:string;
  createdAt:string;revision:number;phase:string;snapshotSha256:string;resumeCandidate?:boolean;
};
export type SingleDreamingRecord = {
  id: string;
  scope: SingleDreamingScope;
  revision: number;
  snapshot: Record<string, unknown>;
  snapshotSha256: string;
  progress: SingleDreamingProgress;
  createdAt: string;
};
type Row = { id: string; profile_id: string; viewer_id: string; revision: number; snapshot_json: string; snapshot_sha256: string; progress_json: string; created_at: string };
export interface SingleDreaming053Io {
  select<T>(sql: string, values: unknown[]): Promise<T>;
  /** Implemented ONLY by the fixed-operation dispatcher, never raw execute(). */
  fixedWrite(sql: string, values: unknown[]): Promise<{ rowsAffected: number }>;
  /** A committed 053 and an exclusively owned runtime are prerequisites. */
  assertWritable053(): Promise<void>;
}
const OPS = DREAMING_SINGLE_WRITE_OPERATIONS;
const READ = `SELECT id,profile_id,viewer_id,revision,snapshot_json,snapshot_sha256,progress_json,created_at
  FROM dreaming_runs WHERE id=$1 AND profile_id=$2 AND viewer_id=$3`;
function own(scope: SingleDreamingScope): void {
  if (!scope.profileId || !scope.viewerId) throw Error("Missing Dreaming Viewer scope.");
}
function clone<T>(value: T): T { return structuredClone(value); }
function frozenScope(scope: SingleDreamingScope): SingleDreamingScope {
  const frozen = clone(scope);
  own(frozen);
  return frozen;
}
function whole(value: number): boolean { return Number.isSafeInteger(value) && value >= 0; }
function progressValid(p: SingleDreamingProgress): boolean {
  return !!p && whole(p.ownerEpoch) && whole(p.expiresAt) && Array.isArray(p.attempts)
    && ["paused", "running", "cancelled"].includes(p.phase)
    && (p.phase === "running" ? !!p.owner && p.expiresAt > 0 : p.owner === null && p.expiresAt === 0);
}
function requireDocument(doc: unknown): asserts doc is { content: string; sha256: string } {
  if (!doc || typeof doc !== "object" || typeof (doc as {content?: unknown}).content !== "string"
    || !/^[a-f0-9]{64}$/.test(String((doc as {sha256?: unknown}).sha256))) {
    throw Error("Missing immutable Dreaming document proof.");
  }
}
async function snapshotValid(snapshot: Record<string, unknown>): Promise<void> {
  if (snapshot.fieldGuideContractVersion !== 2 || (snapshot.version !== 1 && snapshot.version !== 2)
    || (snapshot.language !== "pl" && snapshot.language !== "en")
    || typeof snapshot.modelRoute !== "string" || !snapshot.modelRoute
    || !Array.isArray(snapshot.sources) || snapshot.sources.length === 0
    || snapshot.fieldGuideLanguage !== undefined) throw Error("Invalid contract-2 Dreaming snapshot.");
  const preparation = snapshot.preparation as {route?:Record<string,unknown>;memory?:Record<string,unknown>} | undefined;
  const route=preparation?.route;
  if (!route || typeof route !== "object") throw Error("Missing frozen Viewer route.");
  for (const key of ["provider","providerConfigId","credentialFingerprint","modelId"]) {
    if (typeof route[key] !== "string" || !route[key]) throw Error("Invalid frozen Viewer route.");
  }
  if (route.normalizedBaseUrl !== undefined && route.normalizedBaseUrl !== null && typeof route.normalizedBaseUrl !== "string")
    throw Error("Invalid normalized base URL.");
  const memory=preparation?.memory;
  if (!memory || memory.guideBases !== undefined || memory.guideHashes !== undefined) throw Error("Legacy Field Guide pair is forbidden.");
  for (const key of ["fieldGuide","viewerNotes"]) {
    const doc=memory[key];requireDocument(doc);
    if (await sha256Text(doc.content) !== doc.sha256) throw Error("Dreaming document hash mismatch.");
  }
  for (const key of ["fieldGuide","viewerNotes"] as const) {
    const versionId = key === "fieldGuide" ? snapshot.fieldGuideVersionId : snapshot.viewerNotesVersionId;
    const doc = memory[key] as {versionId?:unknown};
    if (versionId !== null && (typeof versionId !== "string" || !versionId) || doc.versionId !== versionId)
      throw Error("Dreaming prepared base version mismatch.");
  }
}

export class SqliteSingleDreaming053Store {
  constructor(
    private readonly io: SingleDreaming053Io,
    private readonly clock: () => number = Date.now,
    private readonly legacy?: { scope: SingleDreamingScope; id: string; snapshotSha256: string },
  ) {}

  async openLegacyResume(scope: SingleDreamingScope, id: string, revision: number) {
    const fixed = frozenScope(scope);
    await this.io.assertWritable053();
    const [row] = await this.io.select<Row[]>(
      `SELECT r.* FROM dreaming_runs r JOIN dreaming_single_guide_live live ON live.run_id=r.id
       WHERE r.id=$1 AND r.profile_id=$2 AND r.viewer_id=$3 AND r.revision=$4
         AND json_type(r.snapshot_json,'$.fieldGuideContractVersion') IS NULL`,
      [id, fixed.profileId, fixed.viewerId, revision],
    );
    if (!row) throw Error("Historical Dreaming base or revision changed. Run a fresh Dry Run.");
    const store = new SqliteSingleDreaming053Store(this.io, this.clock, {
      scope: fixed, id, snapshotSha256: row.snapshot_sha256,
    });
    const run = await store.read(fixed, id);
    if (!run || run.revision !== revision || run.progress.phase === "cancelled"
      || run.progress.expiresAt > this.clock() || run.progress.memoryConflict || run.progress.preflightRefusal) {
      throw Error("Historical Dreaming run is no longer available for Resume.");
    }
    return { store, run };
  }

  async read(scope: SingleDreamingScope, id: string): Promise<SingleDreamingRecord | null> {
    const fixedScope=frozenScope(scope);
    const fixedId=id;
    if (this.legacy && (fixedId !== this.legacy.id || fixedScope.profileId !== this.legacy.scope.profileId
      || fixedScope.viewerId !== this.legacy.scope.viewerId)) return null;
    const [row]=await this.io.select<Row[]>(READ,[fixedId,fixedScope.profileId,fixedScope.viewerId]);
    if (!row) return null;
    const snapshot=JSON.parse(row.snapshot_json) as Record<string,unknown>;
    const progress=JSON.parse(row.progress_json) as SingleDreamingProgress;
    const validContract = this.legacy
      ? !("fieldGuideContractVersion" in snapshot) && row.snapshot_sha256 === this.legacy.snapshotSha256
        && (snapshot.version === 1 || snapshot.version === 2)
      : snapshot.fieldGuideContractVersion === 2;
    if (!validContract || !progressValid(progress) || !whole(row.revision)
      || await sha256Text(row.snapshot_json) !== row.snapshot_sha256)
      throw Error("Corrupt or incompatible Dreaming snapshot.");
    return {id:row.id,scope:{profileId:row.profile_id,viewerId:row.viewer_id},revision:row.revision,
      snapshot,snapshotSha256:row.snapshot_sha256,createdAt:row.created_at,progress};
  }

  async listLegacy(scope: SingleDreamingScope, limit = 100): Promise<SingleDreamingLegacySummary[]> {
    const fixedScope=frozenScope(scope);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw Error("Invalid legacy Dreaming history limit.");
    const rows = await this.io.select<Array<Row>>(
      `SELECT id,profile_id,viewer_id,revision,snapshot_json,snapshot_sha256,progress_json,created_at
       FROM dreaming_runs WHERE profile_id=$1 AND viewer_id=$2
       AND (json_type(snapshot_json,'$.fieldGuideContractVersion') IS NULL OR
          json_extract(snapshot_json,'$.fieldGuideContractVersion') != 2)
       ORDER BY created_at DESC,id DESC LIMIT $3`,
      [fixedScope.profileId,fixedScope.viewerId,limit],
    );
    const summaries: SingleDreamingLegacySummary[]=[];
    for (const row of rows) {
      if (row.profile_id!==fixedScope.profileId || row.viewer_id!==fixedScope.viewerId
        || !whole(row.revision) || await sha256Text(row.snapshot_json)!==row.snapshot_sha256)
        throw Error("Corrupt legacy Dreaming history proof.");
      const snapshot=JSON.parse(row.snapshot_json) as {
        version?: unknown; language?: unknown; modelRoute?: unknown; fieldGuideContractVersion?: unknown;
        preparation?: { resources?: { reviewProtocol?: unknown; executionProtocol?: unknown } };
      };
      const progress=JSON.parse(row.progress_json) as SingleDreamingProgress;
      if (snapshot.fieldGuideContractVersion!==undefined || (snapshot.version!==1 && snapshot.version!==2)
        || (snapshot.language!=="pl" && snapshot.language!=="en") || typeof progress.phase!=="string"
        || typeof snapshot.modelRoute !== "string" || !snapshot.modelRoute)
        throw Error("Unknown or corrupt historical Dreaming contract.");
      summaries.push({id:row.id,scope:fixedScope,version:snapshot.version,
        language:snapshot.language,modelRoute:snapshot.modelRoute,createdAt:row.created_at,revision:row.revision,
        phase:progress.phase,snapshotSha256:row.snapshot_sha256,
        resumeCandidate: progressValid(progress) && !progress.memoryConflict && !progress.preflightRefusal
          && (progress.phase === "paused" || progress.phase === "running" && progress.expiresAt <= this.clock())
          && snapshot.preparation?.resources?.reviewProtocol === 1
          && (snapshot.version === 1 || snapshot.preparation.resources.executionProtocol === 1),
      });
    }
    return summaries;
  }

  /** Read-only historical listing. Always re-read each record to verify the
   * immutable snapshot hash; never use the legacy DreamingRunStore on 053. */
  async list(scope: SingleDreamingScope, limit = 100): Promise<SingleDreamingRecord[]> {
    const fixedScope = frozenScope(scope);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw Error("Invalid Dreaming history limit.");
    const rows = await this.io.select<Array<{id:string}>>(
      `SELECT id FROM dreaming_runs WHERE profile_id=$1 AND viewer_id=$2
       AND json_extract(snapshot_json,'$.fieldGuideContractVersion')=2
       ORDER BY created_at DESC,id DESC LIMIT $3`,
      [fixedScope.profileId,fixedScope.viewerId,limit],
    );
    const records: SingleDreamingRecord[] = [];
    for (const row of rows) {
      const record = await this.read(fixedScope,row.id);
      if (!record) throw Error("Dreaming history changed during read.");
      records.push(record);
    }
    return records;
  }

  async insert(scope: SingleDreamingScope, id: string, supplied: Record<string, unknown>): Promise<SingleDreamingRecord> {
    const fixedScope=frozenScope(scope);
    const fixedId=id;
    const snapshot=clone(supplied);
    if (this.legacy) throw Error("Historical Resume cannot create a Dreaming run.");
    if (!fixedId) throw Error("Dreaming run ID is required.");
    await this.io.assertWritable053();
    await snapshotValid(snapshot);
    const snapshotJson=JSON.stringify(snapshot), snapshotSha=await sha256Text(snapshotJson);
    const progress:SingleDreamingProgress={phase:"paused",owner:null,ownerEpoch:0,expiresAt:0,attempts:[]};
    const createdAt=new Date(this.clock()).toISOString();
    await this.io.assertWritable053();
    const result=await this.io.fixedWrite(OPS.dreaming_single_insert_run_02.sql,
      [fixedId,fixedScope.profileId,fixedScope.viewerId,snapshotJson,snapshotSha,createdAt,JSON.stringify(progress)]);
    if (result.rowsAffected !== 1) throw Error("Dreaming insert was refused or run already exists.");
    const stored=await this.read(fixedScope,fixedId);
    if (!stored || stored.snapshotSha256 !== snapshotSha || stored.revision !== 0)
      throw Error("Dreaming snapshot publication proof missing.");
    return stored;
  }

  /** A revision-CAS update. Native/SQL triggers enforce fencing and lease
   * ownership; JS checks are necessary but not a sufficient security boundary. */
  private async update(scope: SingleDreamingScope,id:string,expectedRevision:number,
    change:(p:SingleDreamingProgress)=>void):Promise<SingleDreamingRecord> {
    const fixedScope=frozenScope(scope);
    const fixedId=id;
    await this.io.assertWritable053();
    const previous=await this.read(fixedScope,fixedId);
    if (!previous || previous.revision!==expectedRevision) throw Error("STALE_DREAMING_REVISION");
    const next=clone(previous.progress);
    change(next);
    if (!progressValid(next)) throw Error("Invalid Dreaming progress.");
    await this.io.assertWritable053();
    const version=previous.snapshot.version as SingleDreamingVersion;
    const op=version===2 ? OPS.dreaming_single_v2_update_run_02 : OPS.dreaming_single_update_run_02;
    const result=await this.io.fixedWrite(op.sql,[JSON.stringify(next),fixedId,fixedScope.profileId,fixedScope.viewerId,expectedRevision]);
    if (result.rowsAffected!==1) throw Error("STALE_DREAMING_REVISION");
    const stored=await this.read(fixedScope,fixedId);
    if (!stored || stored.revision!==expectedRevision+1 || JSON.stringify(stored.progress)!==JSON.stringify(next))
      throw Error("Dreaming progress publication proof missing.");
    return stored;
  }

  async claim(scope:SingleDreamingScope,id:string,owner:string,expectedRevision?:number):Promise<SingleDreamingRecord>{
    const fixedScope=frozenScope(scope);
    if (!owner) throw Error("Dreaming lease owner is required.");
    const run=await this.read(fixedScope,id);
    if (!run) throw Error("Dreaming run not found.");
    if (expectedRevision !== undefined && run.revision !== expectedRevision) throw Error("STALE_DREAMING_REVISION");
    const now=this.clock();
    return this.update(fixedScope,id,expectedRevision ?? run.revision,p=>{
      if (p.phase==="cancelled" || p.memoryConflict || p.expiresAt>now) throw Error("Dreaming lease unavailable.");
      p.owner=owner;p.ownerEpoch++;p.expiresAt=now+30_000;p.phase="running";
    });
  }

  async checkpoint(scope:SingleDreamingScope,id:string,expectedRevision:number,owner:string,ownerEpoch:number,
    attempts:unknown[]):Promise<SingleDreamingRecord>{
    const fixedScope=frozenScope(scope);
    const fixedOwner=owner;
    const fixedEpoch=ownerEpoch;
    const now=this.clock();
    const frozenAttempts=clone(attempts);
    return this.update(fixedScope,id,expectedRevision,p=>{
      if (p.phase!=="running" || p.owner!==fixedOwner || p.ownerEpoch!==fixedEpoch || p.expiresAt<=now)
        throw Error("Dreaming lease was lost.");
      if (frozenAttempts.length<p.attempts.length || frozenAttempts.length>16)
        throw Error("Dreaming attempt ledger cannot be truncated or oversized.");
      p.attempts=frozenAttempts;
    });
  }

  /** Renew using the *same* native revision CAS and run-update guards. This is
   * an explicit application-level heartbeat, not a background timer. The caller
   * must update its expectedRevision from the returned record after each renew.
   * Native SQLite triggers must validate the lease against SQLite server time. */
  async renew(scope:SingleDreamingScope,id:string,expectedRevision:number,owner:string,ownerEpoch:number):Promise<SingleDreamingRecord>{
    const fixedScope=frozenScope(scope);
    const fixedOwner=owner;
    const fixedEpoch=ownerEpoch;
    const now=this.clock();
    return this.update(fixedScope,id,expectedRevision,p=>{
      if (p.phase!=="running" || p.owner!==fixedOwner || p.ownerEpoch!==fixedEpoch || p.expiresAt<=now)
        throw Error("Dreaming lease was lost.");
      p.expiresAt=now+30_000;
    });
  }

  async pause(scope:SingleDreamingScope,id:string,expectedRevision:number,owner:string,ownerEpoch:number,
    preflightRefusal?:unknown):Promise<SingleDreamingRecord>{
    const fixedScope=frozenScope(scope);
    const fixedOwner=owner;
    const fixedEpoch=ownerEpoch;
    const frozenRefusal=clone(preflightRefusal);
    const now=this.clock();
    return this.update(fixedScope,id,expectedRevision,p=>{
      if (p.phase!=="running" || p.owner!==fixedOwner || p.ownerEpoch!==fixedEpoch || p.expiresAt<=now)
        throw Error("Dreaming lease was lost.");
      p.owner=null;p.expiresAt=0;p.phase="paused";
      if (frozenRefusal!==undefined) p.preflightRefusal=frozenRefusal;
    });
  }

  /** A settlement command is one native savepoint operation. No public raw
   * append to Field Guide is exposed here. Native SQL verifies the frozen base,
   * lease, accepted attempt, publisher and per-document SHA before committing.
   * V2 additionally requires its existing hypothesis checkpoint/settlement. */
  async settleMemory(scope:SingleDreamingScope,id:string,expectedRevision:number,
    owner:string,ownerEpoch:number,stage:"field_guide"|"viewer_notes",
    candidatePlan:Record<string,unknown>,resultVersionId:string|null):Promise<{status:string;versionId:string|null}> {
    const fixedScope=frozenScope(scope);
    const fixedOwner=owner;
    const fixedEpoch=ownerEpoch;
    const fixedStage=stage;
    const plan=clone(candidatePlan);
    const fixedResultVersionId=resultVersionId;
    await this.io.assertWritable053();
    const run=await this.read(fixedScope,id),now=this.clock();
    if (!run || run.revision!==expectedRevision) throw Error("STALE_DREAMING_REVISION");
    if (run.progress.phase!=="running" || run.progress.owner!==fixedOwner || run.progress.ownerEpoch!==fixedEpoch
      || run.progress.expiresAt<=now) throw Error("Dreaming lease was lost.");
    if (fixedStage!=="field_guide" && fixedStage!=="viewer_notes") throw Error("Invalid Dreaming settlement stage.");
    if (plan.stage!==undefined && plan.stage!==fixedStage) throw Error("Dreaming settlement stage mismatch.");
    if (plan.owner!==undefined && plan.owner!==fixedOwner || plan.epoch!==undefined && plan.epoch!==fixedEpoch
      || plan.revision!==undefined && plan.revision!==expectedRevision) throw Error("Dreaming settlement proof mismatch.");
    plan.stage=fixedStage;plan.owner=fixedOwner;plan.epoch=fixedEpoch;plan.revision=expectedRevision;
    if (typeof plan.content==="string") {
      if (typeof plan.contentSha256!=="string" || await sha256Text(plan.content)!==plan.contentSha256)
        throw Error("Dreaming settlement content hash mismatch.");
    }
    if (fixedResultVersionId!==null && (typeof fixedResultVersionId!=="string" || !fixedResultVersionId))
      throw Error("Invalid published Dreaming memory ID.");
    await this.io.assertWritable053();
    const version=run.snapshot.version as SingleDreamingVersion;
    const op=version===2 ? OPS.dreaming_single_v2_settle_memory_02 : OPS.dreaming_single_settle_memory_02;
    const planJson=JSON.stringify(plan),createdAt=new Date(this.clock()).toISOString();
    const bind=version===2
      ? [id,fixedStage,planJson,fixedResultVersionId,createdAt,fixedScope.profileId,fixedScope.viewerId]
      : [fixedStage,id,fixedScope.profileId,fixedResultVersionId,planJson,createdAt,fixedScope.viewerId];
    const result=await this.io.fixedWrite(op.sql,bind);
    if (result.rowsAffected!==1) throw Error("Dreaming memory settlement was refused or already committed.");
    const [stored]=await this.io.select<Array<{status:string;version_id:string|null}>>(
      `SELECT s.status,s.version_id FROM dreaming_memory_settlements s JOIN dreaming_runs r ON r.id=s.run_id
       WHERE s.run_id=$1 AND s.stage=$2 AND r.profile_id=$3 AND r.viewer_id=$4`,
      [id,fixedStage,fixedScope.profileId,fixedScope.viewerId]);
    if (!stored || !["updated","no_change","preserved","conflict"].includes(stored.status)
      || (stored.status==="updated" && stored.version_id!==fixedResultVersionId))
      throw Error("Dreaming settlement publication proof missing.");
    return {status:stored.status,versionId:stored.version_id};
  }

  /** Compatibility bridge for the mature Dreaming engines. The supplied
   * progress is still checked by the fixed native operation and 053 triggers;
   * callers cannot change snapshot identity through this path. */
  async commitOwnedProgress(scope:SingleDreamingScope,id:string,expectedRevision:number,owner:string,ownerEpoch:number,
    supplied:SingleDreamingProgress):Promise<SingleDreamingRecord>{
    const fixedScope=frozenScope(scope), next=clone(supplied), fixedOwner=owner, fixedEpoch=ownerEpoch;
    const now=this.clock();
    if (!progressValid(next) || next.phase!=="running" || next.owner!==fixedOwner || next.ownerEpoch!==fixedEpoch || next.expiresAt<=now)
      throw Error("Invalid owned Dreaming progress.");
    return this.update(fixedScope,id,expectedRevision,p=>{
      if (p.phase!=="running" || p.owner!==fixedOwner || p.ownerEpoch!==fixedEpoch || p.expiresAt<=now)
        throw Error("Dreaming lease was lost.");
      Object.assign(p,next);
    });
  }

  async cancel(scope:SingleDreamingScope,id:string,expectedRevision:number):Promise<SingleDreamingRecord>{
    const fixedScope=frozenScope(scope);
    const run=await this.read(fixedScope,id);
    const now=this.clock();
    if (!run || run.revision!==expectedRevision || run.progress.phase==="cancelled"
      || (run.progress.phase==="running" && run.progress.expiresAt>now))
      throw Error("Dreaming run is no longer available for cancellation.");
    return this.update(fixedScope,id,expectedRevision,p=>{p.owner=null;p.expiresAt=0;p.phase="cancelled";});
  }

  async memorySettlement(scope:SingleDreamingScope,id:string,stage:"field_guide"|"viewer_notes") {
    const fixedScope=frozenScope(scope);
    const [row]=await this.io.select<Array<{status:string;versionId:string|null;planJson:string}>>(
      `SELECT s.status,s.version_id AS versionId,s.plan_json AS planJson FROM dreaming_memory_settlements s
       JOIN dreaming_runs r ON r.id=s.run_id WHERE s.run_id=$1 AND s.stage=$2 AND r.profile_id=$3 AND r.viewer_id=$4`,
      [id,stage,fixedScope.profileId,fixedScope.viewerId]);
    return row ? {...row,plan:JSON.parse(row.planJson) as Record<string,unknown>} : null;
  }

  async memoryBases(scope:SingleDreamingScope,id:string) {
    const fixedScope=frozenScope(scope);
    const [row]=await this.io.select<Array<{guideId:string|null;notesId:string|null;guideCapacity:2048|4096|8192;notesCapacity:1024|2048|4096|8192}>>(
      `SELECT guide_id AS guideId,notes_id AS notesId,guide_capacity AS guideCapacity,notes_capacity AS notesCapacity
       FROM dreaming_memory_bases WHERE run_id=$1 AND profile_id=$2 AND viewer_id=$3`,
      [id,fixedScope.profileId,fixedScope.viewerId]);
    if (!row) throw Error("Dreaming memory bases not found.");
    return row;
  }

  async hypothesisHistory(scope:SingleDreamingScope & {modelRoute:string;language:"pl"|"en"}) {
    const fixedScope=frozenScope(scope);
    const [result]=await this.io.select<Array<{incomplete:number;rowsJson:string|null}>>(
      `SELECT EXISTS (SELECT 1 FROM dreaming_v2_incomplete_history WHERE profile_id=$1 AND viewer_id=$2 AND model_route=$3 AND language=$4) AS incomplete,
       (SELECT json_group_array(json_patch(json_object('runId',run_id,'payload',payload,'sha256',payload_sha256,'baseRevision',base_revision,
        'baseSha256',base_sha256,'resultRevision',result_revision,'resultSha256',result_sha256,'createdAt',created_at),
        CASE WHEN stage IS NULL THEN '{}' ELSE json_object('stage',stage) END)) FROM (SELECT * FROM dreaming_hypothesis_history
        WHERE profile_id=$1 AND viewer_id=$2 AND model_route=$3 AND language=$4 ORDER BY sequence)) AS rowsJson`,
      [fixedScope.profileId,fixedScope.viewerId,scope.modelRoute,scope.language]);
    if (!result || result.incomplete) throw Error("Incomplete Dreaming V2 hypothesis history.");
    return JSON.parse(result.rowsJson ?? "[]") as Array<{runId:string;stage?:"field_guide"|"viewer_notes";payload:string;sha256:string;baseRevision:number;baseSha256:string;resultRevision:number;resultSha256:string;createdAt:string}>;
  }

  async settleV2Analysis(scope:SingleDreamingScope & {modelRoute:string;language:"pl"|"en"},id:string,expectedRevision:number,
    owner:string,ownerEpoch:number,row:{payload:string;sha256:string;baseRevision:number;baseSha256:string;resultRevision:number;resultSha256:string;createdAt:string}) {
    const fixedScope=frozenScope(scope), frozen=clone(row);
    await this.io.assertWritable053();
    const run=await this.read(fixedScope,id),now=this.clock();
    if (!run || run.revision!==expectedRevision || run.progress.phase!=="running" || run.progress.owner!==owner
      || run.progress.ownerEpoch!==ownerEpoch || run.progress.expiresAt<=now || run.snapshot.version!==2
      || run.snapshot.modelRoute!==scope.modelRoute || run.snapshot.language!==scope.language)
      throw Error("Dreaming V2 lease or revision changed.");
    const result=await this.io.fixedWrite(OPS.dreaming_single_v2_settle_02.sql,[id,expectedRevision,owner,ownerEpoch,
      frozen.payload,frozen.sha256,frozen.baseRevision,frozen.baseSha256,frozen.resultRevision,frozen.resultSha256,frozen.createdAt,
      fixedScope.profileId,fixedScope.viewerId,scope.modelRoute,scope.language]);
    if (result.rowsAffected!==1) throw Error("Dreaming V2 settlement conflicted.");
    const rows=await this.hypothesisHistory(scope);
    const committed=rows.find(item=>item.runId===id && !item.stage);
    if (!committed || committed.payload!==frozen.payload) throw Error("Dreaming V2 settlement publication proof missing.");
    return committed;
  }

  async v2MemoryResult(scope:SingleDreamingScope,id:string,stage:"field_guide"|"viewer_notes") {
    const row=await this.memorySettlement(scope,id,stage);
    if (!row) return null;
    const result=(row.plan as {result?:unknown}).result;
    if (!result || typeof result!=="object") throw Error("Dreaming V2 document checkpoint is missing.");
    return clone(result) as Record<string,unknown>;
  }

}
