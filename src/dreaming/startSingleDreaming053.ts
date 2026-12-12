import type { AppRepository } from "../storage/repository";
import type { Profile } from "../types";
import type { AiIdentity } from "../aiCenter/types";
import { requireExistingViewerIdentity } from "../aiCenter/viewerIdentitySelection";
import { streamingTransportMode } from "../providers/capacityPreflight";
import type { ModelCapabilities } from "../providers/types";
import type { SingleDreamingRecord } from "../storage/repository";
import { readSingleDreamingMemory } from "./singleDreamingMemory";

type FrozenRoute = {
  provider: AiIdentity["provider"];
  providerConfigId: string;
  credentialId: string;
  credentialFingerprint: string;
  normalizedBaseUrl: string | null;
  modelId: string;
  capabilities: ModelCapabilities;
  streamingMode: "streaming" | "non_streaming";
  customOutputTokenField: string | null;
};

function same(left: unknown, right: unknown): boolean { return JSON.stringify(left) === JSON.stringify(right); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Dreaming preparation route is missing.");
  return value as Record<string, unknown>;
}

async function currentFrozenRoute(repository: AppRepository, profileId: string, identityId: string, modelRoute: unknown): Promise<FrozenRoute> {
  if (typeof modelRoute !== "string" || !modelRoute) throw Error("Dreaming model route is missing.");
  const [configs, models] = await Promise.all([repository.listProviderConfigs(), repository.listProviderModels()]);
  const identities = await repository.listAiIdentities(profileId);
  const identity = identities.find(item => item.id === identityId);
  if (!identity || identities.filter(item => item.id === identityId).length !== 1) throw Error("Dreaming Viewer identity changed.");
  const config = configs.find(item => item.id === identity.providerConfigId);
  const model = models.find(item => item.providerConfigId === identity.providerConfigId
    && item.modelId === identity.modelId && item.route === modelRoute);
  if (!config || !model) throw Error("Dreaming provider route changed after preparation.");
  const verified = await requireExistingViewerIdentity({repository, profileId, identityId, providerConfig: config, model});
  return {
    provider: config.provider,
    providerConfigId: config.id,
    credentialId: config.credentialId,
    credentialFingerprint: verified.credentialFingerprint,
    normalizedBaseUrl: verified.normalizedBaseUrl ?? null,
    modelId: model.modelId,
    capabilities: structuredClone(model.capabilities),
    streamingMode: streamingTransportMode(config, model.modelId),
    customOutputTokenField: config.customOutputTokenField ?? null,
  };
}

/** FG-4 final Start boundary for a preflight-validated V1/V2 candidate.
 * The complete provider route is frozen only after revalidating its credential,
 * model capabilities and transport under workflow ownership. The native insert
 * still repeats the identity binding in the SQLite transaction. */
export async function startSingleDreaming053(input:{
  repository:AppRepository;profile:Profile;identity:AiIdentity;language:"pl"|"en";
  runId:string;candidate:Record<string,unknown>;
}):Promise<SingleDreamingRecord>{
  const {repository,language,runId}=input;
  const profile=structuredClone(input.profile);
  const identity=structuredClone(input.identity);
  if (!runId) throw Error("Missing Dreaming run identity.");
  const candidate=structuredClone(input.candidate);
  if (candidate.version!==1 && candidate.version!==2 || candidate.language!==language
      || candidate.fieldGuideLanguage!==undefined || candidate.fieldGuideContractVersion!==undefined && candidate.fieldGuideContractVersion!==2)
    throw Error("Dreaming draft uses a mismatched or legacy memory contract.");
  if (!Array.isArray(candidate.sources) || candidate.sources.length===0)
    throw Error("Dreaming draft requires authorized post-Reveal sources.");
  return repository.withWorkflowOwnership({profileId:profile.id,entity:{kind:"profile",id:profile.id,profileId:profile.id}},async owned=>{
    const writer=owned.singleDreaming053;
    if (!writer) throw Error("Native 053 Dreaming writer unavailable.");
    const preparation=candidate.preparation as Record<string,unknown>|undefined;
    if (!preparation || typeof preparation!=="object") throw Error("Dreaming preparation is missing.");
    const suppliedRoute=object(preparation.route);

    // Canonical memory proof and complete provider route are both refreshed
    // inside ownership. The provider route includes fields that are intentionally
    // absent from readSingleDreamingMemory's minimal identity binding.
    const [proof, verifiedRoute] = await Promise.all([
      readSingleDreamingMemory({repository:owned,profile,identity,language}),
      currentFrozenRoute(owned, profile.id, identity.id, candidate.modelRoute),
    ]);
    const core=proof.preparation.route as Record<string,unknown>;
    for (const key of ["provider","providerConfigId","credentialFingerprint","modelId","normalizedBaseUrl"] as const) {
      if ((verifiedRoute[key] ?? null)!==(core[key] ?? null)) throw Error("Dreaming Viewer route changed during Start.");
    }
    if (!same(suppliedRoute, verifiedRoute)) throw Error("Dreaming frozen provider route is stale.");
    if (preparation.memory!==undefined && !same(preparation.memory,proof.preparation.memory))
      throw Error("Dreaming frozen memory is stale.");
    if (candidate.fieldGuideVersionId!==undefined && candidate.fieldGuideVersionId!==proof.fieldGuideVersionId
      || candidate.viewerNotesVersionId!==undefined && candidate.viewerNotesVersionId!==proof.viewerNotesVersionId)
      throw Error("Dreaming frozen memory versions are stale.");

    // Repeat the full provider-route read after the asynchronous memory proof.
    // A settings/model change between validation and insert therefore cannot be
    // silently baked into the immutable snapshot. Dispatch repeats this check.
    const finalRoute=await currentFrozenRoute(owned, profile.id, identity.id, candidate.modelRoute);
    if (!same(finalRoute,verifiedRoute)) throw Error("Dreaming provider route changed during Start.");
    const snapshot={...candidate,fieldGuideContractVersion:2,
      fieldGuideVersionId:proof.fieldGuideVersionId,viewerNotesVersionId:proof.viewerNotesVersionId,
      preparation:{...preparation,route:finalRoute,memory:proof.preparation.memory}};
    return writer.insert({profileId:profile.id,viewerId:identity.id},runId,snapshot);
  });
}
