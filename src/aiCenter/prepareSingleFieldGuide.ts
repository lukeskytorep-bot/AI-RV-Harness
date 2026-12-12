import { sha256Text } from "../application/sha256";
import { factoryViewerFieldGuide, isExactLegacyFactoryViewerEditable, stripKnownLockedBaseVocabulary, buildEffectiveViewerPrompt, VIEWER_PROMPT_VERSION } from "../resources/systemPrompts";
import { estimateFieldGuideTokens } from "./memoryValidation";
import type { SingleFieldGuideRepository } from "../storage/contracts/singleFieldGuideRepository";
import type { FieldGuideSessionSnapshot, FieldGuideSourceSnapshot } from "./fieldGuideTypes";
import type { AiIdentity } from "./types";
import type { Profile, InterfaceLanguage, ViewerSystemPromptSnapshot } from "../types";

export type SingleFieldGuideSessionSnapshot = Omit<FieldGuideSessionSnapshot,"language"|"sharedGuideBinding"> & {fieldGuideContractVersion:2};
export type SingleViewerSystemPromptSnapshot = Omit<ViewerSystemPromptSnapshot,"fieldGuide"> & {fieldGuide:SingleFieldGuideSessionSnapshot};
export class SingleFieldGuideLinkRequiredError extends Error {
  constructor(public readonly profileId:string,public readonly baselineIds:string[]){super("A preserved legacy Viewer prompt requires explicit Field Guide identity linking in Viewer Learning before a new session.");this.name="SingleFieldGuideLinkRequiredError";}
}

/** Called after the existing exact credential/route resolution. Session locale
 * controls only first factory seed and the ordinary system prompt renderer. */
export async function prepareSingleFieldGuideForViewer(input:{repository:SingleFieldGuideRepository;identity:AiIdentity;profile:Profile;language:InterfaceLanguage;now?:()=>string}):Promise<SingleFieldGuideSessionSnapshot>{
  const {repository,identity,profile,language}=input;
  const now=input.now??(()=>new Date().toISOString());
  if(identity.profileId!==profile.id||identity.role!=="viewer"||identity.routeStatus!=="available"||profile.archivedAt)throw Error("Viewer identity or profile unavailable.");
  let bundle=await repository.getExistingFieldGuideBundle(identity.id);
  if(!bundle?.activeVersion){
    const baselines=profile.cleanStart?[]:await repository.listFieldGuideLegacyBaselines(profile.id);
    const blocking=baselines.filter(b=>b.resolutionStatus==="unresolved"&&!isExactLegacyFactoryViewerEditable(b.originalContent));
    if(blocking.length)throw new SingleFieldGuideLinkRequiredError(profile.id,blocking.map(b=>b.id));
    const exact=baselines.find(b=>b.resolutionStatus==="unresolved"&&isExactLegacyFactoryViewerEditable(b.originalContent)===language);
    const content=exact?stripKnownLockedBaseVocabulary(exact.originalContent,language):profile.cleanStart?"":factoryViewerFieldGuide(language);
    const sourceSnapshot:FieldGuideSourceSnapshot={schemaVersion:1,sourceKind:exact?"legacy-profile-baseline":profile.cleanStart?"clean-start":"factory-baseline",profileId:profile.id,capturedAt:now(),identitySnapshot:{aiIdentityId:identity.id,profileId:identity.profileId,credentialFingerprint:identity.credentialFingerprint,provider:identity.provider,...(identity.normalizedBaseUrl?{normalizedBaseUrl:identity.normalizedBaseUrl}:{}),modelId:identity.modelId,modelRoute:identity.modelRoute},...(exact?{legacyBaselineId:exact.id,legacyProfileUpdatedAt:exact.sourceProfileUpdatedAt}:{})};
    const document={aiIdentityId:identity.id,expectedBaseVersionId:null,content,contentSha256:await sha256Text(content),estimatedTokens:estimateFieldGuideTokens(content),sourceSnapshot};
    try {
      if(exact)await repository.resolveLegacyFieldGuideBaseline({...document,baselineId:exact.id});
      else await repository.createFieldGuideVersion({...document,activationSource:"initial_version"});
    } catch (error) {
      // Concurrent first sessions for the same Viewer can both observe no
      // active version. The native/Browser CAS selects exactly one winner.
      // Only a documented stale-base conflict may be reconciled: never turn
      // quota, validation, unavailable storage or a broken lock into success.
      // Tauri's invoke rejects with a String, whereas Browser may throw an Error.
      // Match the complete known CAS code only. In particular a rollback error
      // that mentions a stale base must never be treated as a successful race.
      const stale = error === "STALE_FIELD_GUIDE_BASE" ||
        (error instanceof Error && error.message === "STALE_FIELD_GUIDE_BASE");
      if (!stale) throw error;
      const published = await repository.getExistingFieldGuideBundle(identity.id);
      if (!published?.activeVersion) throw error;
      // The common verification below rehashes the winner's actual content.
      bundle = published;
    }
    // A settings-only bundle is not a published version. Always refresh after
    // a successful first append, even if a settings row existed beforehand.
    bundle = await repository.getExistingFieldGuideBundle(identity.id);
  }
  const active=bundle?.activeVersion;
  if(!bundle||!active||active.aiIdentityId!==identity.id||await sha256Text(active.content)!==active.contentSha256)throw Error("Field Guide could not be verified for this Viewer identity.");
  return {fieldGuideContractVersion:2,aiIdentityId:identity.id,versionId:active.id,versionNumber:active.versionNumber,content:active.content,contentSha256:active.contentSha256,estimatedTokens:active.estimatedTokens,estimatorVersion:active.estimatorVersion,capacityTokens:bundle.settings.capacityTokens,modelRoute:identity.modelRoute,capturedAt:now(),sourceKind:active.sourceSnapshot.sourceKind,...(profile.cleanStart?{baseVocabularyEnabled:false as const}:{}),...(active.lexiconId?{lexiconId:active.lexiconId}:{}),...(active.lexiconVersion?{lexiconVersion:active.lexiconVersion}:{})};
}

/** Explicit session locale, never derived from Field Guide. Historic renderer stays untouched. */
export async function singleViewerSystemPromptSnapshot(fieldGuide:SingleFieldGuideSessionSnapshot,sessionLanguage:InterfaceLanguage):Promise<SingleViewerSystemPromptSnapshot>{
  const content=buildEffectiveViewerPrompt(sessionLanguage,fieldGuide.content,fieldGuide.baseVocabularyEnabled!==false);
  return {id:`viewer_prompt_${fieldGuide.aiIdentityId}_${sessionLanguage}`,version:`${VIEWER_PROMPT_VERSION}:field-guide:${fieldGuide.versionId}`,content,contentSha256:await sha256Text(content),...(fieldGuide.baseVocabularyEnabled===false?{baseVocabularyEnabled:false as const}:{}),fieldGuide};
}
