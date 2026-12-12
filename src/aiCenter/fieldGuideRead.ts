import type { AppRepository } from "../storage/repository";
import type { FieldGuideBundle, FieldGuideLanguage } from "./fieldGuideTypes";
import type { SingleGuideBundle } from "./singleFieldGuideTypes";

export async function activeSingleFieldGuideRepository(repository: AppRepository) {
  const format = await repository.getFieldGuideStorageContractVersion?.() ?? 1;
  if (format === 1) return null;
  const single = repository.singleFieldGuide;
  if (format !== 2 || !single) {
    throw new Error("Single Field Guide repository unavailable for the current storage format.");
  }
  return single;
}

export function projectFieldGuideForLocale(bundle: SingleGuideBundle | null, language: FieldGuideLanguage): FieldGuideBundle | null {
  if (!bundle) return null;
  return {
    identityId: bundle.identityId,
    language,
    settings: { ...bundle.settings, language },
    activeVersion: bundle.activeVersion ? { ...bundle.activeVersion, language } : undefined,
    versions: bundle.versions.map(version => ({ ...version, language })),
    activationEvents: bundle.activationEvents.map(event => ({ ...event, language })),
  };
}

export async function readActiveFieldGuide(repository: AppRepository, identityId: string, language: FieldGuideLanguage) {
  const single = await activeSingleFieldGuideRepository(repository);
  return single
    ? projectFieldGuideForLocale(await single.getExistingFieldGuideBundle(identityId), language)
    : repository.getExistingFieldGuideBundle(identityId, language);
}
