import type { FieldGuideCapacity, FieldGuideSourceSnapshot, FieldGuideLegacyBaseline } from "../../aiCenter/fieldGuideTypes";
import type { SingleGuideSettings, SingleGuideVersion, SingleGuideActivation, SingleGuideCreateInput, SingleGuideBundle } from "../../aiCenter/singleFieldGuideTypes";
import { estimateFieldGuideTokens } from "../../aiCenter/memoryValidation";
import { sha256Text } from "../../application/sha256";
import { createId, nowIso } from "../repository";
import { SINGLE_FIELD_GUIDE_WRITE } from "../singleFieldGuideWriteContract";

type SettingsRow = { ai_identity_id: string; capacity_tokens: FieldGuideCapacity; active_version_id: string | null; updated_at: string };
type VersionRow = {
  id: string; ai_identity_id: string; legacy_language: "pl" | "en" | null; is_archived: number; version_number: number; content: string; content_sha256: string;
  estimated_tokens: number; estimator_version: "conservative-char-v1"; capacity_tokens_at_creation: FieldGuideCapacity; source_training_run_id: string | null;
  source_session_id: string | null; source_snapshot_json: string; lexicon_id: string | null; lexicon_version: string | null; previous_version_id: string | null;
  restored_from_version_id: string | null; created_at: string;
};
type EventRow = { id: string; ai_identity_id: string; from_version_id: string | null; to_version_id: string; activation_source: SingleGuideActivation["activationSource"]; created_at: string };
type LegacyRow = { id: string; profile_id: string; original_content: string; source_profile_updated_at: string; resolution_status: FieldGuideLegacyBaseline["resolutionStatus"]; resolved_ai_identity_id: string | null; resolved_language: "pl" | "en" | null; resolved_version_id: string | null; created_at: string; resolved_at: string | null };
interface Dependencies {
  select<T>(query: string, values?: unknown[]): Promise<T>;
  executeWrite(query: string, values?: unknown[]): Promise<{ rowsAffected: number }>;
  now?: () => string;
  createId?: (prefix: string) => string;
}
// All parts of a bundle come from a single SQLite read snapshot, not multiple
// readonly IPC calls that can observe different commits.
const BUNDLE_SQL = `SELECT s.*,
  (SELECT COALESCE(json_group_array(json_object('id',v.id,'ai_identity_id',v.ai_identity_id,'legacy_language',v.legacy_language,'is_archived',v.is_archived,'version_number',v.version_number,'content',v.content,'content_sha256',v.content_sha256,'estimated_tokens',v.estimated_tokens,'estimator_version',v.estimator_version,'capacity_tokens_at_creation',v.capacity_tokens_at_creation,'source_training_run_id',v.source_training_run_id,'source_session_id',v.source_session_id,'source_snapshot_json',v.source_snapshot_json,'lexicon_id',v.lexicon_id,'lexicon_version',v.lexicon_version,'previous_version_id',v.previous_version_id,'restored_from_version_id',v.restored_from_version_id,'created_at',v.created_at)), '[]') FROM field_guide_versions v WHERE v.ai_identity_id=s.ai_identity_id AND v.is_archived=0) AS versions_json,
  (SELECT COALESCE(json_group_array(json_object('id',e.id,'ai_identity_id',e.ai_identity_id,'from_version_id',e.from_version_id,'to_version_id',e.to_version_id,'activation_source',e.activation_source,'created_at',e.created_at)), '[]') FROM field_guide_activation_events e WHERE e.ai_identity_id=s.ai_identity_id AND e.is_archived=0) AS events_json
  FROM field_guide_settings s JOIN ai_identities a ON a.id=s.ai_identity_id AND a.role='viewer' WHERE s.ai_identity_id=$1`;
const HISTORICAL_SQL = `SELECT v.*,s.active_version_id FROM field_guide_versions v JOIN ai_identities a ON a.id=v.ai_identity_id AND a.role='viewer' LEFT JOIN field_guide_settings s ON s.ai_identity_id=v.ai_identity_id WHERE v.ai_identity_id=$1 AND v.id=$2`;
function settings(row: SettingsRow): SingleGuideSettings { return { aiIdentityId:row.ai_identity_id,capacityTokens:row.capacity_tokens,updatedAt:row.updated_at,...(row.active_version_id!==null?{activeVersionId:row.active_version_id}:{}) }; }
function version(row: VersionRow, active: string | null): SingleGuideVersion {
  const sourceSnapshot=JSON.parse(row.source_snapshot_json) as FieldGuideSourceSnapshot;
  if(sourceSnapshot.schemaVersion!==1)throw Error("Unsupported Field Guide source snapshot version.");
  return {id:row.id,aiIdentityId:row.ai_identity_id,versionNumber:row.version_number,content:row.content,contentSha256:row.content_sha256,estimatedTokens:row.estimated_tokens,estimatorVersion:row.estimator_version,capacityTokensAtCreation:row.capacity_tokens_at_creation,activationStatus:!row.is_archived&&row.id===active?"active":"historical",sourceSnapshot,createdAt:row.created_at,isArchived:row.is_archived===1,
    ...(row.legacy_language?{legacyLanguage:row.legacy_language}:{}),...(row.source_training_run_id?{sourceTrainingRunId:row.source_training_run_id}:{}),...(row.source_session_id?{sourceSessionId:row.source_session_id}:{}),...(row.lexicon_id?{lexiconId:row.lexicon_id}:{}),...(row.lexicon_version?{lexiconVersion:row.lexicon_version}:{}),...(row.previous_version_id?{previousVersionId:row.previous_version_id}:{}),...(row.restored_from_version_id?{restoredFromVersionId:row.restored_from_version_id}:{})};
}
function live(v: SingleGuideVersion): Omit<SingleGuideVersion,"legacyLanguage"|"isArchived"> { const {legacyLanguage,isArchived,...result}=v; if(isArchived)throw Error("Archived Field Guide is not writable."); return result; }
function activation(row:EventRow): SingleGuideBundle["activationEvents"][number] { return {id:row.id,aiIdentityId:row.ai_identity_id,toVersionId:row.to_version_id,activationSource:row.activation_source,createdAt:row.created_at,...(row.from_version_id?{fromVersionId:row.from_version_id}:{})}; }

/** FG-3 candidate: actual canonical repository adapter. Wiring AppRepository and
 * Dreaming settlement callers is a separate prerequisite to activating 053. */
import type { SingleFieldGuideRepository } from "../contracts/singleFieldGuideRepository";

export class SqliteSingleFieldGuideRepository implements SingleFieldGuideRepository {
  constructor(private readonly deps:Dependencies){}
  private now(){return (this.deps.now??nowIso)();}
  private next(prefix:string){return (this.deps.createId??createId)(prefix);}
  async getExistingFieldGuideBundle(id:string):Promise<SingleGuideBundle|null>{
    const [row]=await this.deps.select<(SettingsRow&{versions_json:string;events_json:string})[]>(BUNDLE_SQL,[id]);
    if(!row)return null;
    const versions=(JSON.parse(row.versions_json) as VersionRow[]).map(v=>live(version(v,row.active_version_id))).sort((a,b)=>b.versionNumber-a.versionNumber);
    const activeVersion=versions.find(v=>v.id===row.active_version_id);
    if(row.active_version_id!==null&&!activeVersion)throw Error("Missing canonical active Field Guide.");
    const activationEvents=(JSON.parse(row.events_json) as EventRow[]).map(activation).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id));
    return {identityId:id,settings:settings(row),versions,activationEvents,activeVersion};
  }
  async getFieldGuideBundle(id:string){
    const current=await this.getExistingFieldGuideBundle(id);if(current)return current;
    const [owner]=await this.deps.select<{id:string}[]>("SELECT id FROM ai_identities WHERE id=$1 AND role='viewer'",[id]);if(!owner)return null;
    await this.deps.executeWrite(SINGLE_FIELD_GUIDE_WRITE.ensure,[id,this.now()]);
    const bundle=await this.getExistingFieldGuideBundle(id);if(!bundle)throw Error("Field Guide initialization was not published.");return bundle;
  }
  async listFieldGuideVersions(id:string){return (await this.getExistingFieldGuideBundle(id))?.versions??[];}
  async listFieldGuideActivationEvents(id:string){return (await this.getExistingFieldGuideBundle(id))?.activationEvents??[];}
  async getHistoricalFieldGuideVersion(id:string,versionId:string):Promise<SingleGuideVersion|null>{
    const [row]=await this.deps.select<(VersionRow&{active_version_id:string|null})[]>(HISTORICAL_SQL,[id,versionId]);return row?version(row,row.active_version_id):null;
  }
  async listFieldGuideLegacyBaselines(profileId:string):Promise<FieldGuideLegacyBaseline[]>{
    const rows=await this.deps.select<LegacyRow[]>("SELECT * FROM field_guide_legacy_baselines WHERE profile_id=$1 ORDER BY created_at DESC",[profileId]);
    return rows.map(r=>({id:r.id,profileId:r.profile_id,originalContent:r.original_content,sourceProfileUpdatedAt:r.source_profile_updated_at,resolutionStatus:r.resolution_status,createdAt:r.created_at,...(r.resolved_ai_identity_id?{resolvedAiIdentityId:r.resolved_ai_identity_id}:{}),...(r.resolved_language?{resolvedLanguage:r.resolved_language}:{}),...(r.resolved_version_id?{resolvedVersionId:r.resolved_version_id}:{}),...(r.resolved_at?{resolvedAt:r.resolved_at}:{})}));
  }
  async createFieldGuideVersion(input:SingleGuideCreateInput){
    input=structuredClone(input);
    if(input.activationSource==="dreaming")throw Error("Dreaming requires a dedicated settlement.");
    if(await sha256Text(input.content)!==input.contentSha256||estimateFieldGuideTokens(input.content)!==input.estimatedTokens)throw Error("Invalid Field Guide content proof.");
    const versionId=this.next("field_guide_version");
    const result=await this.deps.executeWrite(SINGLE_FIELD_GUIDE_WRITE.append,[{versionId,activationId:this.next("field_guide_activation"),aiIdentityId:input.aiIdentityId,expectedBaseVersionId:input.expectedBaseVersionId,content:input.content,contentSha256:input.contentSha256,estimatedTokens:input.estimatedTokens,sourceSnapshotJson:JSON.stringify(input.sourceSnapshot),sourceTrainingRunId:input.sourceTrainingRunId??null,sourceSessionId:input.sourceSessionId??null,lexiconId:input.lexiconId??null,lexiconVersion:input.lexiconVersion??null,restoredFromVersionId:input.restoredFromVersionId??null,legacyBaselineId:input.legacyBaselineId??null,activationSource:input.activationSource,createdAt:this.now()}]);
    if(result.rowsAffected!==1)throw Error("Field Guide append was not published.");
    const published=await this.getHistoricalFieldGuideVersion(input.aiIdentityId,versionId);
    if(!published||published.contentSha256!==input.contentSha256||published.content!==input.content)throw Error("Published Field Guide proof missing.");return live(published);
  }
  async resolveLegacyFieldGuideBaseline(input:Omit<SingleGuideCreateInput,"activationSource"|"legacyBaselineId">&{baselineId:string}){
    const {baselineId,...document}=input;return this.createFieldGuideVersion({...document,activationSource:"legacy_profile_baseline",legacyBaselineId:baselineId});
  }
  async setFieldGuideCapacity(id:string,capacity:FieldGuideCapacity){
    const result=await this.deps.executeWrite(SINGLE_FIELD_GUIDE_WRITE.capacity,[id,capacity,this.now()]);if(result.rowsAffected!==1)throw Error("Field Guide capacity was not published.");
  }
  async restoreFieldGuideVersion(id:string,versionId:string){
    const bundle=await this.getExistingFieldGuideBundle(id);const source=bundle?.versions.find(v=>v.id===versionId);
    if(!bundle||!source)throw Error("Field Guide version not found in canonical history.");
    if(source.estimatedTokens>bundle.settings.capacityTokens)throw Error("The selected Field Guide version does not fit the current capacity.");
    return this.createFieldGuideVersion({aiIdentityId:id,expectedBaseVersionId:bundle.settings.activeVersionId??null,content:source.content,contentSha256:source.contentSha256,estimatedTokens:estimateFieldGuideTokens(source.content),sourceSnapshot:{schemaVersion:1,sourceKind:"human-restore",profileId:source.sourceSnapshot.profileId,capturedAt:this.now(),restoredFromVersionId:source.id,...(source.lexiconId?{lexiconId:source.lexiconId}:{}),...(source.lexiconVersion?{lexiconVersion:source.lexiconVersion}:{})},restoredFromVersionId:source.id,activationSource:"human_restore",...(source.lexiconId?{lexiconId:source.lexiconId}:{}),...(source.lexiconVersion?{lexiconVersion:source.lexiconVersion}:{})});
  }
}
