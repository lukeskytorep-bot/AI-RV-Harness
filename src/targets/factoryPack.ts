import type { TargetRecord } from "./types";

export const LEGACY_FACTORY_TARGET_PACK_ID = "factory-training-targets-84";
export const FACTORY_TARGET_PACK_ID = "factory-training-targets-94";

// A matching ID prefix alone does not establish factory provenance.
export function isBundledFactoryTarget(target: TargetRecord): boolean {
  return target.collection === "training"
    && target.sourceMetadata.origin === "bundled_factory_training_pack"
    && [LEGACY_FACTORY_TARGET_PACK_ID, FACTORY_TARGET_PACK_ID].includes(String(target.sourceMetadata.packId));
}
