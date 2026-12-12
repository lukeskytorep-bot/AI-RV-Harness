import type { AppRepository } from "../storage/repository";

/** Gate both Dry Run and Start: old settlement is language-pinned and must never
 * create a contract-1 run after the 053 cutover. Contract-2 run creation must
 * use the upcoming fenced writer, not the legacy DreamingRunStore. */
export async function assertLegacyDreamingCreationContract(repository: AppRepository): Promise<void> {
  const contract = await repository.getFieldGuideStorageContractVersion?.();
  if (contract === 2) throw new Error("DREAMING_053_FENCED_WRITER_REQUIRED");
  if (contract !== undefined && contract !== 1) throw new Error("Unknown Field Guide storage contract.");
}
