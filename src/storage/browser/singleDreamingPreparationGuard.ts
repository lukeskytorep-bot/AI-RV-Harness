import { factoryViewerFieldGuide, isExactLegacyFactoryViewerEditable } from "../../resources/systemPrompts";
import { sha256Text } from "../../application/sha256";
import { readGuideArray, readSingleFieldGuideBundle } from "./fieldGuideSingleMemoryMigration";
import type { FieldGuideLegacyBaseline } from "../../aiCenter/fieldGuideTypes";
import type { DreamingDocumentInput } from "../../dreaming/preparationContract";
import type { Profile } from "../../types";
import type { AiIdentity, ViewerNoteSettings, ViewerNoteVersion } from "../../aiCenter/types";

// Contract 2 only. Called by the future Browser Dreaming insert inside the
// existing cross-tab write lock and atomic memory transaction, not by Dry Run.
// This helper is read-only and does not change Viewer Notes or legacy runs.
type Reader=Pick<Storage,"getItem">;
const list=<T>(storage:Reader,key:string)=>readGuideArray<T>(storage.getItem(key),key);
function one<T>(rows:T[],predicate:(row:T)=>boolean):T|undefined {
  const found=rows.filter(predicate);if(found.length>1)throw Error("Duplicate Dreaming memory owner or setting.");return found[0];
}
export interface SingleDreamingPreparationProof {
  fieldGuideContractVersion:2;
  version:1|2;
  language:"pl"|"en";
  fieldGuideVersionId:string|null;
  viewerNotesVersionId:string|null;
  preparation:{route:{provider:AiIdentity["provider"];providerConfigId:string;credentialFingerprint:string;modelId:string;normalizedBaseUrl?:string|null};memory:{fieldGuide:DreamingDocumentInput;viewerNotes:DreamingDocumentInput}};
}
function expected(storage:Reader,profileId:string,viewerId:string,language:"pl"|"en") {
  const profile=one(list<Profile>(storage,"rvh.dev.profiles"),p=>p.id===profileId);
  const viewer=one(list<AiIdentity>(storage,"rvh.dev.ai_identities"),a=>a.id===viewerId);
  if(!profile||profile.archivedAt||!viewer||viewer.profileId!==profileId||viewer.role!=="viewer"||viewer.routeStatus!=="available")throw Error("Dreaming Viewer or profile unavailable.");
  const guide=readSingleFieldGuideBundle(storage,viewerId);
  if(!guide?.activeVersion&&!profile.cleanStart){
    const blocking=list<FieldGuideLegacyBaseline>(storage,"rvh.dev.field_guide_legacy_baselines").filter(b=>b.profileId===profileId&&b.resolutionStatus==="unresolved"&&!isExactLegacyFactoryViewerEditable(b.originalContent));
    if(blocking.length)throw Error("Unresolved custom legacy Field Guide requires explicit Viewer linking.");
  }
  // Identity and frozen route use the existing canonical normalized URL. Do not
  // normalize a forged frozen value into a match. Missing/null map to the same
  // empty URL as SQLite's COALESCE; no new route or credential is selected here.
  const route={provider:viewer.provider,providerConfigId:viewer.providerConfigId,credentialFingerprint:viewer.credentialFingerprint,modelId:viewer.modelId,normalizedBaseUrl:viewer.normalizedBaseUrl??""};
  for(const key of ["provider","providerConfigId","credentialFingerprint","modelId"] as const){if(typeof route[key]!=="string"||!route[key])throw Error("Incomplete Viewer route binding.");}
  const notes=one(list<ViewerNoteSettings>(storage,"rvh.dev.ai_note_settings"),n=>n.aiIdentityId===viewerId);
  const noteVersion=notes?.activeVersionId?one(list<ViewerNoteVersion>(storage,"rvh.dev.ai_note_versions"),v=>v.id===notes.activeVersionId&&v.aiIdentityId===viewerId):undefined;
  if(notes?.activeVersionId&&!noteVersion)throw Error("Missing active Viewer Notes version.");
  return {
    route,
    fieldGuide:{versionId:guide?.activeVersion?.id??null,content:guide?.activeVersion?.content??(profile.cleanStart?"":factoryViewerFieldGuide(language)),capacityTokens:guide?.settings.capacityTokens??2048,storedSha:guide?.activeVersion?.contentSha256},
    viewerNotes:{versionId:noteVersion?.id??null,content:noteVersion?.content??"",capacityTokens:notes?.capacityTokens??1024,storedSha:noteVersion?.contentSha256},
  };
}
export async function assertSingleDreamingPreparation(storage:Reader,profileId:string,viewerId:string,snapshot:SingleDreamingPreparationProof):Promise<void>{
  snapshot=structuredClone(snapshot);
  if(snapshot.fieldGuideContractVersion!==2||![1,2].includes(snapshot.version)||!["pl","en"].includes(snapshot.language)||Object.hasOwn(snapshot,"fieldGuideLanguage"))throw Error("New Dreaming requires canonical Field Guide contract.");
  const memory=snapshot.preparation?.memory;
  if(!memory||Object.hasOwn(memory,"guideBases")||Object.hasOwn(memory,"guideHashes"))throw Error("Legacy Field Guide pair is not allowed in a new run.");
  const current=expected(storage,profileId,viewerId,snapshot.language);
  const route=snapshot.preparation?.route;
  if(!route||typeof route!=="object"||Array.isArray(route)||
    route.provider!==current.route.provider||route.providerConfigId!==current.route.providerConfigId||
    route.credentialFingerprint!==current.route.credentialFingerprint||route.modelId!==current.route.modelId||
    (route.normalizedBaseUrl??"")!==current.route.normalizedBaseUrl)throw Error("Dreaming Viewer route binding changed.");
  for(const key of ["fieldGuide","viewerNotes"] as const){
    const frozen=memory[key],doc=current[key];
    const id=key==="fieldGuide"?snapshot.fieldGuideVersionId:snapshot.viewerNotesVersionId;
    if(!frozen||id!==doc.versionId||frozen.versionId!==doc.versionId||frozen.capacityTokens!==doc.capacityTokens||frozen.content!==doc.content)throw Error("Dreaming memory changed or baseline is not authorized.");
    const sha=await sha256Text(doc.content);
    if(frozen.sha256!==sha||(doc.storedSha!==undefined&&doc.storedSha!==sha))throw Error("Dreaming memory SHA-256 mismatch.");
  }
  // Detect changes during hash awaits; full writer fencing remains a prerequisite
  // for publication (including profile writes outside the memory envelope).
  if(JSON.stringify(expected(storage,profileId,viewerId,snapshot.language))!==JSON.stringify(current))throw Error("Dreaming baseline changed during validation.");
}
