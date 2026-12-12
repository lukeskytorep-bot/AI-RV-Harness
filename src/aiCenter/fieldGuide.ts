import { estimateFieldGuideTokens } from "./memoryValidation";
import { sha256Text } from "../application/sha256";
import type { ProviderConfig, ProviderModel } from "../providers/types";
import {
  buildEffectiveViewerPrompt,
  VIEWER_PROMPT_VERSION,
  factoryViewerFieldGuide,
} from "../resources/systemPrompts";
import type { AppRepository } from "../storage/repository";
import type { AiIdentity } from "./types";
import { requireExistingViewerIdentity } from "./viewerIdentitySelection";
import type { InterfaceLanguage, Profile, ViewerSystemPromptSnapshot } from "../types";
import { ensureViewerIdentityForRoute } from "./viewerIdentityRoute";
import type {
  FieldGuideBundle,
  FieldGuideCapacity,
  FieldGuideSessionSnapshot,
  FieldGuideVersion,
} from "./fieldGuideTypes";

export const FIELD_GUIDE_CAPACITIES = [512, 1024, 2048, 4096, 8192] as const;
export const FIELD_GUIDE_DEFAULT_CAPACITY: FieldGuideCapacity = 2048;
export const FIELD_GUIDE_ESTIMATOR_VERSION = "conservative-char-v1" as const;

async function ensureViewerIdentity(input: {
  repository: AppRepository;
  profileId: string;
  providerConfig: ProviderConfig;
  model: ProviderModel;
}) {
  return ensureViewerIdentityForRoute(input);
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
  const language = input.language;
  let bundle = await input.repository.getFieldGuideBundle(identity.id);
  const now = input.now ?? (() => new Date().toISOString());

  if (!bundle?.activeVersion) {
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
    bundle = await input.repository.getFieldGuideBundle(identity.id);
  }

  const active = bundle?.activeVersion;
  if (!bundle || !active) throw new Error("Field Guide could not be initialized for this Viewer identity.");
  return {
    ...fieldGuideSessionSnapshot(active, bundle, input.model.route, now(), language),
    ...(input.profile.cleanStart ? { baseVocabularyEnabled: false as const } : {}),
  };
}

export function fieldGuideSessionSnapshot(
  version: FieldGuideVersion,
  bundle: FieldGuideBundle,
  modelRoute: string,
  capturedAt: string,
  sessionLanguage: InterfaceLanguage,
): FieldGuideSessionSnapshot {
  return {
    aiIdentityId: version.aiIdentityId,
    language: sessionLanguage,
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
