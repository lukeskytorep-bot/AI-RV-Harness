import { activeSingleFieldGuideRepository } from "./fieldGuideRead";
import { estimateFieldGuideTokens } from "./memoryValidation";
import { prepareSingleFieldGuideForViewer, SingleFieldGuideLinkRequiredError } from "./prepareSingleFieldGuide";
import { sha256Text } from "../application/sha256";
import type { ProviderConfig, ProviderModel } from "../providers/types";
import {
  buildEffectiveViewerPrompt,
  VIEWER_PROMPT_VERSION,
  factoryViewerFieldGuide,
  isExactLegacyFactoryViewerEditable,
  stripKnownLockedBaseVocabulary,
} from "../resources/systemPrompts";
import type { AppRepository } from "../storage/repository";
import type { AiIdentity } from "./types";
import { requireExistingViewerIdentity } from "./viewerIdentitySelection";
import type { InterfaceLanguage, Profile, ViewerSystemPromptSnapshot } from "../types";
import { ensureViewerIdentityForRoute } from "./viewerIdentityRoute";
import type {
  FieldGuideBundle,
  FieldGuideCapacity,
  FieldGuideLegacyBaseline,
  FieldGuideSessionSnapshot,
  FieldGuideVersion,
} from "./fieldGuideTypes";

export const FIELD_GUIDE_CAPACITIES = [512, 1024, 2048, 4096, 8192] as const;
export const FIELD_GUIDE_DEFAULT_CAPACITY: FieldGuideCapacity = 2048;
export const FIELD_GUIDE_ESTIMATOR_VERSION = "conservative-char-v1" as const;

export class FieldGuideLinkRequiredError extends Error {
  constructor(public readonly profileId: string, public readonly baselineIds: string[]) {
    super("A preserved legacy Viewer prompt requires explicit Field Guide identity and language linking in Viewer Learning before this Viewer can start a new session.");
    this.name = "FieldGuideLinkRequiredError";
  }
}

async function ensureViewerIdentity(input: {
  repository: AppRepository;
  profileId: string;
  providerConfig: ProviderConfig;
  model: ProviderModel;
}) {
  return ensureViewerIdentityForRoute(input);
}

function unresolvedCustomBaselines(baselines: FieldGuideLegacyBaseline[]): FieldGuideLegacyBaseline[] {
  return baselines.filter((item) => item.resolutionStatus === "unresolved" && !isExactLegacyFactoryViewerEditable(item.originalContent));
}

function exactFactoryBaselineForLanguage(baselines: FieldGuideLegacyBaseline[], language: InterfaceLanguage): FieldGuideLegacyBaseline | undefined {
  return baselines.find((item) => item.resolutionStatus === "unresolved" && isExactLegacyFactoryViewerEditable(item.originalContent) === language);
}

function identitySourceSnapshot(identity: AiIdentity) {
  return {
    aiIdentityId: identity.id,
    profileId: identity.profileId,
    credentialFingerprint: identity.credentialFingerprint,
    provider: identity.provider,
    ...(identity.normalizedBaseUrl ? { normalizedBaseUrl: identity.normalizedBaseUrl } : {}),
    modelId: identity.modelId,
    modelRoute: identity.modelRoute,
  };
}

function initialSourceSnapshot(profile: Profile, identity: AiIdentity, capturedAt: string) {
  return {
    schemaVersion: 1 as const,
    sourceKind: profile.cleanStart ? "clean-start" as const : "factory-baseline" as const,
    profileId: profile.id,
    capturedAt,
    identitySnapshot: identitySourceSnapshot(identity),
  };
}

function legacySourceSnapshot(profile: Profile, identity: AiIdentity, baseline: FieldGuideLegacyBaseline, capturedAt: string) {
  return {
    schemaVersion: 1 as const,
    sourceKind: "legacy-profile-baseline" as const,
    profileId: profile.id,
    capturedAt,
    identitySnapshot: identitySourceSnapshot(identity),
    legacyBaselineId: baseline.id,
    legacyProfileUpdatedAt: baseline.sourceProfileUpdatedAt,
  };
}

export async function prepareFieldGuideForSession(input: {
  repository: AppRepository;
  profile: Profile;
  providerConfig: ProviderConfig;
  model: ProviderModel;
  language: InterfaceLanguage;
  now?: () => string;
  aiIdentityId?: string;
}): Promise<FieldGuideSessionSnapshot> {
  const identity = input.aiIdentityId
    ? await requireExistingViewerIdentity({ repository: input.repository, profileId: input.profile.id, identityId: input.aiIdentityId, providerConfig: input.providerConfig, model: input.model })
    : await ensureViewerIdentity({
      repository: input.repository,
      profileId: input.profile.id,
      providerConfig: input.providerConfig,
      model: input.model,
    });
  // Contract 2 is selected by the actual storage format, not by the
  // presence of the optional sidecar (which also exists on a 052 repository).
  // The returned language is solely the session renderer locale; the
  // canonical Field Guide content/version remains independent of locale.
  const contractVersion = await input.repository.getFieldGuideStorageContractVersion?.() ?? 1;
  if (contractVersion === 2) {
    if (!input.repository.singleFieldGuide) throw Error("Single Field Guide repository unavailable for format 2.");
    try {
      const single = await prepareSingleFieldGuideForViewer({
        repository: input.repository.singleFieldGuide, identity,
        profile: input.profile, language: input.language, now: input.now,
      });
      // Compatibility for RV, Conversation and Training session snapshots.
      // The contract marker identifies a single memory, and `language` here
      // is exclusively the locale used to render the existing system prompt.
      return { ...single, language: input.language };
    } catch (error) {
      if (error instanceof SingleFieldGuideLinkRequiredError) {
        throw new FieldGuideLinkRequiredError(error.profileId, error.baselineIds);
      }
      throw error;
    }
  }
  if (contractVersion !== 1) throw Error("Unknown Field Guide storage contract.");
  const language = await input.repository.dreaming?.commonGuideLanguage({ profileId: input.profile.id, viewerId: identity.id })
    ?? input.language;
  let bundle = await input.repository.getFieldGuideBundle(identity.id, language);
  const now = input.now ?? (() => new Date().toISOString());

  if (!bundle?.activeVersion) {
    const baselines = input.profile.cleanStart ? [] : await input.repository.listFieldGuideLegacyBaselines(input.profile.id);
    const blocking = unresolvedCustomBaselines(baselines);
    if (blocking.length) throw new FieldGuideLinkRequiredError(input.profile.id, blocking.map((item) => item.id));

    const exactFactory = exactFactoryBaselineForLanguage(baselines, language);
    if (exactFactory) {
      const content = stripKnownLockedBaseVocabulary(exactFactory.originalContent, language);
      await input.repository.resolveLegacyFieldGuideBaseline({
        baselineId: exactFactory.id,
        aiIdentityId: identity.id,
        language,
        content,
        contentSha256: await sha256Text(content),
        estimatedTokens: estimateFieldGuideTokens(content),
        sourceSnapshot: legacySourceSnapshot(input.profile, identity, exactFactory, now()),
      });
    } else {
      const content = input.profile.cleanStart ? "" : factoryViewerFieldGuide(language);
      await input.repository.createFieldGuideVersion({
        aiIdentityId: identity.id,
        language,
        content,
        contentSha256: await sha256Text(content),
        estimatedTokens: estimateFieldGuideTokens(content),
        sourceSnapshot: initialSourceSnapshot(input.profile, identity, now()),
        activationSource: "initial_version",
      });
    }
    bundle = await input.repository.getFieldGuideBundle(identity.id, language);
  }

  const active = bundle?.activeVersion;
  if (!bundle || !active) throw new Error("Field Guide could not be initialized for this Viewer identity and language.");
  return {
    ...fieldGuideSessionSnapshot(active, bundle, input.model.route, now()),
    ...(language !== input.language ? {
      sharedGuideBinding: { version: 1 as const, sessionLanguage: input.language, documentLanguage: language },
    } : {}),
    ...(input.profile.cleanStart ? { baseVocabularyEnabled: false as const } : {}),
  };
}

export async function resolveLegacyFieldGuideBaselineForViewer(input: {
  repository: AppRepository;
  baseline: FieldGuideLegacyBaseline;
  identityId: string;
  language: InterfaceLanguage;
  profile: Profile;
  now?: () => string;
}): Promise<FieldGuideVersion> {
  const now = input.now ?? (() => new Date().toISOString());
  const content = stripKnownLockedBaseVocabulary(input.baseline.originalContent);
  const identity = (await input.repository.listAiIdentities(input.profile.id)).find((item) => item.id === input.identityId && item.role === "viewer");
  if (!identity) throw new Error("Viewer identity is not available for this Profile.");
  const document = {
    baselineId: input.baseline.id,
    aiIdentityId: input.identityId,
    content,
    contentSha256: await sha256Text(content),
    estimatedTokens: estimateFieldGuideTokens(content),
    sourceSnapshot: legacySourceSnapshot(input.profile, identity, input.baseline, now()),
  };
  const single = await activeSingleFieldGuideRepository(input.repository);
  if (single) {
    const version = await single.resolveLegacyFieldGuideBaseline({ ...document, expectedBaseVersionId: null });
    return { ...version, language: input.language };
  }
  return input.repository.resolveLegacyFieldGuideBaseline({ ...document, language: input.language });
}

export function fieldGuideSessionSnapshot(
  version: FieldGuideVersion,
  bundle: FieldGuideBundle,
  modelRoute: string,
  capturedAt: string,
): FieldGuideSessionSnapshot {
  return {
    aiIdentityId: version.aiIdentityId,
    language: version.language,
    versionId: version.id,
    versionNumber: version.versionNumber,
    content: version.content,
    contentSha256: version.contentSha256,
    estimatedTokens: version.estimatedTokens,
    estimatorVersion: FIELD_GUIDE_ESTIMATOR_VERSION,
    capacityTokens: bundle.settings.capacityTokens,
    modelRoute,
    capturedAt,
    sourceKind: version.sourceSnapshot.sourceKind,
    ...(version.lexiconId ? { lexiconId: version.lexiconId } : {}),
    ...(version.lexiconVersion ? { lexiconVersion: version.lexiconVersion } : {}),
  };
}

export async function viewerSystemPromptSnapshotFromFieldGuide(
  fieldGuide: FieldGuideSessionSnapshot,
  sessionLanguage: InterfaceLanguage = fieldGuide.language,
): Promise<ViewerSystemPromptSnapshot> {
  const content = buildEffectiveViewerPrompt(sessionLanguage, fieldGuide.content, fieldGuide.baseVocabularyEnabled !== false);
  return {
    id: `viewer_prompt_${fieldGuide.aiIdentityId}_${sessionLanguage}`,
    version: `${VIEWER_PROMPT_VERSION}:field-guide:${fieldGuide.versionId}`,
    content,
    contentSha256: await sha256Text(content),
    ...(fieldGuide.baseVocabularyEnabled === false ? { baseVocabularyEnabled: false as const } : {}),
    fieldGuide,
  };
}

export { estimateFieldGuideTokens } from "./memoryValidation";
