import type { AppRepository } from "../storage/repository";
import type { Profile } from "../types";
import type { AiIdentity } from "../aiCenter/types";
import { sha256Text } from "../application/sha256";
import { factoryViewerFieldGuide, isExactLegacyFactoryViewerEditable } from "../resources/systemPrompts";
import type { DreamingDocumentInput } from "./preparationContract";

// A frozen route/profile is only a preparation proof. The inserting writer must
// repeat authorization while holding its lifecycle/ownership fence.
function frozen<T>(value: T): T { return structuredClone(value); }
function matchingViewer(profile: Profile, identity: AiIdentity): void {
  if (profile.archivedAt || identity.profileId !== profile.id || identity.role !== "viewer" || identity.routeStatus !== "available")
    throw Error("Unavailable Viewer identity for Dreaming.");
  for (const value of [identity.provider, identity.providerConfigId, identity.credentialFingerprint, identity.modelId]) {
    if (typeof value !== "string" || !value) throw Error("Incomplete Viewer route for Dreaming.");
  }
}
function same<T>(left:T,right:T):boolean {return JSON.stringify(left)===JSON.stringify(right);}


/** Read-only preparation of the canonical contract-2 memory for a future
 * fenced Dreaming V1/V2 writer. Does not publish a version during Dry Run.
 * Does not touch history or independent Viewer Notes settlement. */
export async function readSingleDreamingMemory(input: {
  repository: AppRepository; profile: Profile; identity: AiIdentity; language: "pl" | "en";
}): Promise<{
  fieldGuideContractVersion: 2;
  fieldGuideVersionId: string | null;
  viewerNotesVersionId: string | null;
  preparation: {
    route: {provider: AiIdentity["provider"]; providerConfigId: string; credentialFingerprint: string; modelId: string; normalizedBaseUrl: string | null};
    memory: {fieldGuide: DreamingDocumentInput; viewerNotes: DreamingDocumentInput};
  };
}> {
  const {repository, language} = input;
  const profile=frozen(input.profile);
  const identity=frozen(input.identity);
  if (await repository.getFieldGuideStorageContractVersion?.() !== 2 || !repository.singleFieldGuide)
    throw Error("Single Dreaming needs a committed 053 and canonical repository.");
  matchingViewer(profile,identity);
  // The caller may have held a stale or mutable object. Do not trust it as the
  // authoritative profile/route for a new Dreaming snapshot.
  const readOwner=async()=>{
    const [profiles,identities]=await Promise.all([
      repository.listProfiles(),repository.listAiIdentities(profile.id),
    ]);
    const currentProfile=profiles.find(p=>p.id===profile.id);
    const currentIdentity=identities.find(i=>i.id===identity.id);
    if(!currentProfile||!currentIdentity||profiles.filter(p=>p.id===profile.id).length!==1||identities.filter(i=>i.id===identity.id).length!==1)
      throw Error("Dreaming Viewer ownership changed.");
    matchingViewer(currentProfile,currentIdentity);
    if(!same(currentProfile,profile)||!same(currentIdentity,identity))throw Error("Dreaming Viewer identity or profile changed.");
  };
  const readBaselines=async()=>{
    if (profile.cleanStart) return [];
    const rows=await repository.singleFieldGuide!.listFieldGuideLegacyBaselines(profile.id);
    return rows.filter(b=>b.resolutionStatus==="unresolved" && !isExactLegacyFactoryViewerEditable(b.originalContent));
  };
  await readOwner();
  const [guide, notes] = await Promise.all([
    repository.singleFieldGuide.getExistingFieldGuideBundle(identity.id),
    repository.getExistingViewerNoteBundle(identity.id),
  ]);
  if (!guide?.activeVersion && (await readBaselines()).length)
    throw Error("Unresolved custom legacy Field Guide requires explicit Viewer linking.");
  if (notes?.settings?.activeVersionId && !notes.activeVersion) throw Error("Missing active Viewer Notes version.");
  if (guide?.activeVersion && guide.activeVersion.aiIdentityId !== identity.id) throw Error("Foreign Field Guide version.");
  if (notes?.activeVersion && notes.activeVersion.aiIdentityId !== identity.id) throw Error("Foreign Viewer Notes version.");
  const fieldGuideContent = guide?.activeVersion?.content ?? (profile.cleanStart ? "" : factoryViewerFieldGuide(language));
  const notesContent = notes?.activeVersion?.content ?? "";
  const [guideHash, notesHash] = await Promise.all([sha256Text(fieldGuideContent), sha256Text(notesContent)]);
  if (guide?.activeVersion && guideHash !== guide.activeVersion.contentSha256) throw Error("Field Guide content hash mismatch.");
  if (notes?.activeVersion && notesHash !== notes.activeVersion.contentSha256) throw Error("Viewer Notes content hash mismatch.");
  // Refetch after SHA to detect a changed base. The owner/lease gate is still
  // required for actual publication and is not supplied by this read-only helper.
  const [guideNow, notesNow] = await Promise.all([
    repository.singleFieldGuide.getExistingFieldGuideBundle(identity.id),
    repository.getExistingViewerNoteBundle(identity.id),
  ]);
  if (!same(guideNow,guide) || !same(notesNow,notes)
    || await repository.getFieldGuideStorageContractVersion?.() !== 2)
    throw Error("Dreaming memory or storage contract changed during preparation.");
  // Recheck *all* eligibility inputs after hashing, not just content versions.
  // This includes custom legacy baseline appearing during the await, even when
  // both memory bundles remain byte-for-byte unchanged.
  await readOwner();
  if (!guideNow?.activeVersion && (await readBaselines()).length)
    throw Error("Unresolved custom legacy Field Guide requires explicit Viewer linking.");
  if (await repository.getFieldGuideStorageContractVersion?.() !== 2)
    throw Error("Dreaming storage contract changed during preparation.");
  return {
    fieldGuideContractVersion: 2,
    fieldGuideVersionId: guide?.activeVersion?.id ?? null,
    viewerNotesVersionId: notes?.activeVersion?.id ?? null,
    preparation: {
      route: {provider: identity.provider, providerConfigId: identity.providerConfigId,
        credentialFingerprint: identity.credentialFingerprint, modelId: identity.modelId,
        normalizedBaseUrl: identity.normalizedBaseUrl ?? null},
      memory: {
        fieldGuide: {versionId: guide?.activeVersion?.id ?? null, content: fieldGuideContent,
          sha256: guideHash, capacityTokens: guide?.settings.capacityTokens ?? 2048},
        viewerNotes: {versionId: notes?.activeVersion?.id ?? null, content: notesContent,
          sha256: notesHash, capacityTokens: notes?.settings.capacityTokens ?? 1024},
      },
    },
  };
}
