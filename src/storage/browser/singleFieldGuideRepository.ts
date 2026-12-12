import type { FieldGuideCapacity, FieldGuideLegacyBaseline } from "../../aiCenter/fieldGuideTypes";
import { sha256Text } from "../../application/sha256";
import { estimateFieldGuideTokens, validateFieldGuideUpdateContent } from "../../aiCenter/memoryValidation";
import { validateSingleGuideWriteProof, isFieldGuideWriteTimestamp } from "../../aiCenter/fieldGuideNewWriteProof";
import { createId, nowIso } from "../repository";
import type { AtomicDreamingMemoryStorage } from "./dreamingMemoryStorage";
import { withBrowserDreamingWrites } from "./dreamingRunStore";
import { assertSingleFormat, readGuideArray, readSingleFieldGuideBundle, readSingleFieldGuideHistoricalVersion, FIELD_GUIDE_SETTINGS_KEY, FIELD_GUIDE_VERSIONS_KEY, FIELD_GUIDE_EVENTS_KEY, type SingleGuideSettings, type SingleGuideVersion, type SingleGuideActivation } from "./fieldGuideSingleMemoryMigration";

// FG-2 candidate. Not wired to the production repository until all callers are migrated.
const IDENTITIES="rvh.dev.ai_identities";
const BASELINES="rvh.dev.field_guide_legacy_baselines";
const CAPACITIES=[512,1024,2048,4096,8192] as const;
export type { SingleGuideCreateInput } from "../../aiCenter/singleFieldGuideTypes";
import type { SingleGuideCreateInput, SingleGuideResolveLegacyInput } from "../../aiCenter/singleFieldGuideTypes";
export type SingleGuideDependencies={now?:typeof nowIso;createId?:typeof createId};
const read=<T>(storage:Pick<Storage,"getItem">,key:string)=>readGuideArray<T>(storage.getItem(key),key);
const write=(storage:Storage,key:string,value:unknown)=>storage.setItem(key,JSON.stringify(value));
function viewer(storage:Pick<Storage,"getItem">,id:string) {
  const identities=read<{id:string;profileId:string;role:string}>(storage,IDENTITIES).filter(i=>i.id===id);
  return identities.length===1&&identities[0].role==="viewer"?identities[0]:null;
}
function ensureSettings(storage:Storage,id:string,now:string):SingleGuideSettings {
  assertSingleFormat(storage);
  if(!viewer(storage,id))throw Error("Field Guide requires an exact Viewer identity.");
  const all=read<SingleGuideSettings>(storage,FIELD_GUIDE_SETTINGS_KEY);
  const matches=all.filter(s=>s.aiIdentityId===id);
  if(matches.length>1)throw Error("Duplicate Field Guide settings.");
  if(matches[0])return matches[0];
  const created:SingleGuideSettings={aiIdentityId:id,capacityTokens:2048,updatedAt:now};
  write(storage,FIELD_GUIDE_SETTINGS_KEY,[...all,created]);return created;
}
/** Caller must already hold the memory write lock and pass the atomic transaction's staged storage.
 * Dreaming can therefore append and publish its own settlement in the SAME transaction. */
export async function appendSingleGuideVersionInTransaction(storage:Storage,input:SingleGuideCreateInput,deps:SingleGuideDependencies={}):Promise<Omit<SingleGuideVersion,"legacyLanguage"|"isArchived">> {
  // Capture an immutable input before hashing/awaiting, so caller mutations cannot change the proof.
  input = structuredClone(input);
  const now=deps.now??nowIso, next=deps.createId??createId;
  const identity=viewer(storage,input.aiIdentityId);
  if(!identity)throw Error("Field Guide requires an exact Viewer identity.");
  const bundle=readSingleFieldGuideBundle(storage,input.aiIdentityId);
  if((bundle?.settings.activeVersionId??null)!==input.expectedBaseVersionId)throw Error("STALE_FIELD_GUIDE_BASE");
  validateSingleGuideWriteProof(input, identity.profileId);
  if(typeof input.content!=="string")throw Error("Invalid Field Guide content.");
  const capacity=bundle?.settings.capacityTokens??2048;
  const actualEstimate=estimateFieldGuideTokens(input.content);
  if(!CAPACITIES.includes(capacity)||!Number.isSafeInteger(input.estimatedTokens)||input.estimatedTokens!==actualEstimate||actualEstimate>capacity)throw Error("Field Guide content exceeds configured capacity or has invalid size.");
  // Reuse the complete existing AI-update contract. Baseline/restore keep their
  // historical content semantics; neither migration nor restore edits old rows.
  if(input.activationSource==="training_reflection"||input.activationSource==="dreaming")validateFieldGuideUpdateContent(input.content,capacity);
  if(await sha256Text(input.content)!==input.contentSha256)throw Error("Field Guide content SHA-256 mismatch.");
  const allVersions=read<SingleGuideVersion>(storage,FIELD_GUIDE_VERSIONS_KEY);
  const allEvents=read<SingleGuideActivation>(storage,FIELD_GUIDE_EVENTS_KEY);
  const restored=input.restoredFromVersionId===undefined?undefined:bundle?.versions.find(v=>v.id===input.restoredFromVersionId);
  if(input.restoredFromVersionId!==undefined&&!restored)throw Error("Field Guide restore cannot cross identity or archived lineage.");
  if((input.activationSource==="initial_version"&&input.expectedBaseVersionId!==null)
    ||(input.activationSource==="training_reflection"&&input.expectedBaseVersionId===null)
    ||(input.activationSource==="human_restore"&&(!restored||input.expectedBaseVersionId===null||input.sourceSnapshot.restoredFromVersionId!==restored.id||input.content!==restored.content||input.contentSha256!==restored.contentSha256))
    ||(input.activationSource!=="human_restore"&&(input.restoredFromVersionId!==undefined||input.sourceSnapshot.restoredFromVersionId!==undefined)))throw Error("Invalid Field Guide activation provenance.");
  const baselines=read<FieldGuideLegacyBaseline>(storage,BASELINES);
  const legacy=baselines.find(b=>b.id===input.legacyBaselineId);
  if(input.legacyBaselineId&&(!legacy||legacy.resolutionStatus!=="unresolved"||legacy.profileId!==identity.profileId||input.activationSource!=="legacy_profile_baseline"))throw Error("Legacy Field Guide baseline unavailable for this Viewer.");
  const createdAt=now();
  if(!isFieldGuideWriteTimestamp(createdAt))throw Error("Invalid Field Guide write timestamp.");
  const id=next("field_guide_version");const eventId=next("field_guide_activation");
  if(allVersions.some(v=>v.id===id)||allEvents.some(e=>e.id===eventId))throw Error("Duplicate Field Guide record ID.");
  const settings=ensureSettings(storage,input.aiIdentityId,createdAt);
  const previous=bundle?.activeVersion;
  const version:SingleGuideVersion={id,aiIdentityId:input.aiIdentityId,versionNumber:(previous?.versionNumber??0)+1,content:input.content,contentSha256:input.contentSha256,estimatedTokens:input.estimatedTokens,estimatorVersion:"conservative-char-v1",capacityTokensAtCreation:settings.capacityTokens,activationStatus:"active",sourceSnapshot:input.sourceSnapshot,isArchived:false,createdAt,
    ...(input.sourceTrainingRunId?{sourceTrainingRunId:input.sourceTrainingRunId}:{}),...(input.sourceSessionId?{sourceSessionId:input.sourceSessionId}:{}),...(input.lexiconId?{lexiconId:input.lexiconId}:{}),...(input.lexiconVersion?{lexiconVersion:input.lexiconVersion}:{}),...(previous?{previousVersionId:previous.id}:{}),...(restored?{restoredFromVersionId:restored.id}:{})};
  const event:SingleGuideActivation={id:eventId,aiIdentityId:input.aiIdentityId,toVersionId:id,activationSource:input.activationSource,isArchived:false,createdAt,...(previous?{fromVersionId:previous.id}:{})};
  write(storage,FIELD_GUIDE_VERSIONS_KEY,[version,...allVersions]);
  write(storage,FIELD_GUIDE_EVENTS_KEY,[event,...allEvents]);
  write(storage,FIELD_GUIDE_SETTINGS_KEY,read<SingleGuideSettings>(storage,FIELD_GUIDE_SETTINGS_KEY).map(s=>s.aiIdentityId===input.aiIdentityId?{...s,activeVersionId:id,updatedAt:createdAt}:s));
  if(legacy)write(storage,BASELINES,baselines.map(b=>b.id===legacy.id?{...b,resolutionStatus:"resolved",resolvedAiIdentityId:identity.id,resolvedVersionId:id,resolvedAt:createdAt}:b));
  const {isArchived,legacyLanguage,...result}=version;return result;
}

import type { SingleFieldGuideRepository } from "../contracts/singleFieldGuideRepository";

export class BrowserSingleFieldGuideRepository implements SingleFieldGuideRepository {
  constructor(private readonly atomic:AtomicDreamingMemoryStorage,private readonly locks:LockManager|undefined=globalThis.navigator?.locks,private readonly deps:SingleGuideDependencies={}){}
  private locked<T>(fn:(storage:Storage)=>Promise<T>):Promise<T>{
    if(!this.locks)return Promise.reject(Error("Exclusive browser memory lock required."));
    return withBrowserDreamingWrites(()=>this.atomic.transaction(fn),this.locks);
  }
  private frozenReader():Pick<Storage,"getItem"> {
    const memory=this.atomic.snapshot(); const identities=this.atomic.storage.getItem(IDENTITIES);
    return {getItem:key=>key===IDENTITIES?identities:memory.get(key)??null};
  }
  async getExistingFieldGuideBundle(id:string){const storage=this.frozenReader();return viewer(storage,id)?readSingleFieldGuideBundle(storage,id):null;}
  async getFieldGuideBundle(id:string){return this.locked(async storage=>{if(!viewer(storage,id))return null;ensureSettings(storage,id,(this.deps.now??nowIso)());return readSingleFieldGuideBundle(storage,id);});}
  async listFieldGuideVersions(id:string){return (await this.getExistingFieldGuideBundle(id))?.versions??[];}
  async listFieldGuideActivationEvents(id:string){return (await this.getExistingFieldGuideBundle(id))?.activationEvents??[];}
  async getHistoricalFieldGuideVersion(id:string,versionId:string){const storage=this.frozenReader();return viewer(storage,id)?readSingleFieldGuideHistoricalVersion(storage,id,versionId):null;}
  async listFieldGuideLegacyBaselines(profileId:string){const storage=this.frozenReader();return read<FieldGuideLegacyBaseline>(storage,BASELINES).filter(b=>b.profileId===profileId).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));}
  async resolveLegacyFieldGuideBaseline(input:SingleGuideResolveLegacyInput){const {baselineId,...document}=input;return this.createFieldGuideVersion({...document,activationSource:"legacy_profile_baseline",legacyBaselineId:baselineId});}
  async createFieldGuideVersion(input:SingleGuideCreateInput){
    // Freeze before waiting for the lock; a caller must not switch source while queued.
    input=structuredClone(input);
    if(input.activationSource==="dreaming")throw Error("Dreaming Field Guide updates require fenced settlement.");
    return this.locked(storage=>appendSingleGuideVersionInTransaction(storage,input,this.deps));
  }
  async setFieldGuideCapacity(id:string,capacityTokens:FieldGuideCapacity){
    return this.locked(async storage=>{if(!CAPACITIES.includes(capacityTokens))throw Error("Unsupported Field Guide capacity.");
      ensureSettings(storage,id,(this.deps.now??nowIso)());const bundle=readSingleFieldGuideBundle(storage,id)!;
      const active=bundle.activeVersion;
      if(active){
        if(active.estimatedTokens>capacityTokens||estimateFieldGuideTokens(active.content)>capacityTokens)throw Error("Capacity cannot be reduced below active Field Guide size.");
        const source=active.sourceSnapshot.sourceKind;
        if(capacityTokens<bundle.settings.capacityTokens&&(source==="training-reflection"||source==="dreaming")&&new TextEncoder().encode(active.content).byteLength>capacityTokens*5)throw Error("Capacity cannot be reduced below the active Field Guide UTF-8 byte limit.");
      }
      write(storage,FIELD_GUIDE_SETTINGS_KEY,read<SingleGuideSettings>(storage,FIELD_GUIDE_SETTINGS_KEY).map(s=>s.aiIdentityId===id?{...s,capacityTokens,updatedAt:(this.deps.now??nowIso)()}:s));
    });
  }
  async restoreFieldGuideVersion(id:string,versionId:string){
    return this.locked(async storage=>{const bundle=readSingleFieldGuideBundle(storage,id);const source=bundle?.versions.find(v=>v.id===versionId);
      if(!bundle||!source)throw Error("Field Guide version not found in canonical history.");
      if(source.estimatedTokens>bundle.settings.capacityTokens)throw Error("The selected Field Guide version does not fit the current capacity.");
      return appendSingleGuideVersionInTransaction(storage,{aiIdentityId:id,expectedBaseVersionId:bundle.settings.activeVersionId??null,content:source.content,contentSha256:source.contentSha256,estimatedTokens:estimateFieldGuideTokens(source.content),sourceSnapshot:{schemaVersion:1,sourceKind:"human-restore",profileId:source.sourceSnapshot.profileId,capturedAt:(this.deps.now??nowIso)(),restoredFromVersionId:source.id,...(source.lexiconId?{lexiconId:source.lexiconId}:{}),...(source.lexiconVersion?{lexiconVersion:source.lexiconVersion}:{})},restoredFromVersionId:source.id,activationSource:"human_restore",...(source.lexiconId?{lexiconId:source.lexiconId}:{}),...(source.lexiconVersion?{lexiconVersion:source.lexiconVersion}:{})},this.deps);
    });
  }
}
