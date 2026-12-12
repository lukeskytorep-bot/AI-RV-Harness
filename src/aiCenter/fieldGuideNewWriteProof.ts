/** Single-memory NEW writes only. Historical snapshots remain byte-for-byte unchanged.
 * Version 1 accepts the existing sourceSnapshot wire format, with strict runtime proof checks.
 * Keep in sync with field_guide_new_write_proof.sql and native candidate. */
export const SINGLE_GUIDE_WRITE_PROOF_VERSION = 1 as const;

export const SINGLE_GUIDE_SOURCE_KINDS = {
  initial_version: ["factory-baseline", "clean-start"],
  legacy_profile_baseline: ["legacy-profile-baseline"],
  human_restore: ["human-restore"],
  training_reflection: ["training-reflection"],
  dreaming: ["dreaming"],
} as const;

export interface SingleGuideProofInput {
  aiIdentityId: string;
  activationSource: string;
  sourceSnapshot: unknown;
  sourceTrainingRunId?: string;
  sourceSessionId?: string;
  restoredFromVersionId?: string;
  legacyBaselineId?: string;
  lexiconId?: string;
  lexiconVersion?: string;
}
const refs = ["sourceTrainingRunId", "sourceSessionId", "restoredFromVersionId", "legacyBaselineId", "lexiconId", "lexiconVersion"] as const;
const hashes = ["dreamingSnapshotSha256", "dreamingRequestSha256", "dreamingResponseSha256", "lexiconSha256", "fieldGuideUpdatePacketSha256"] as const;
const fail = (detail: string): never => { throw Error(`Invalid Field Guide write proof v1: ${detail}`); };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const nonempty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

/** Validate UTC calendar date, not just Date.parse (which normalizes invalid days). */
export function isFieldGuideWriteTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return false;
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return false;
  const normalized = value.includes(".") ? value.replace(/\.(\d{1,3})Z$/, (_, fraction: string) => `.${fraction.padEnd(3, "0")}Z`) : value.replace(/Z$/, ".000Z");
  return parsed.toISOString() === normalized;
}

export function validateSingleGuideWriteProof(input: SingleGuideProofInput, profileId: string): void {
  const source = input.sourceSnapshot;
  if (!object(source) || source.schemaVersion !== 1 || !nonempty(source.profileId) || source.profileId !== profileId || !isFieldGuideWriteTimestamp(source.capturedAt)) return fail("invalid sourceSnapshot schema, profile or capturedAt");
  if (!Object.hasOwn(SINGLE_GUIDE_SOURCE_KINDS, input.activationSource)) return fail("unknown activation source");
  const kinds: readonly string[] = SINGLE_GUIDE_SOURCE_KINDS[input.activationSource as keyof typeof SINGLE_GUIDE_SOURCE_KINDS];
  if (typeof source.sourceKind !== "string" || !kinds.includes(source.sourceKind)) return fail("activation/source kind mismatch");
  for (const field of refs) {
    if (input[field] !== undefined && !nonempty(input[field])) return fail(`invalid ${field}`);
    if (source[field] !== undefined && !nonempty(source[field])) return fail(`invalid sourceSnapshot.${field}`);
    // New writes must be consistent both ways. Nullable FK detachment is a historical concern.
    if (source[field] !== input[field]) return fail(`sourceSnapshot.${field} mismatch`);
  }
  if ((input.activationSource === "human_restore") !== (input.restoredFromVersionId !== undefined)) return fail("restore reference/source mismatch");
  if ((input.activationSource === "legacy_profile_baseline") !== (input.legacyBaselineId !== undefined)) return fail("legacy baseline reference/source mismatch");
  for (const field of hashes) {
    const value = source[field];
    if (value !== undefined && (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value))) return fail(`invalid sourceSnapshot.${field}`);
  }
  for (const field of ["dreamingRunId", "legacyProfileUpdatedAt"] as const) {
    if (source[field] !== undefined && !nonempty(source[field])) return fail(`invalid sourceSnapshot.${field}`);
  }
  for (const field of ["sourceSessionCode", "changeSummary"] as const) {
    if (source[field] !== undefined && typeof source[field] !== "string") return fail(`invalid sourceSnapshot.${field}`);
  }
  if (source.identitySnapshot !== undefined) {
    const identity = source.identitySnapshot;
    if (!object(identity) || identity.aiIdentityId !== input.aiIdentityId || identity.profileId !== profileId) return fail("identitySnapshot owner mismatch");
    for (const field of ["credentialFingerprint", "provider", "modelId", "modelRoute"] as const) {
      if (!nonempty(identity[field])) return fail(`invalid identitySnapshot.${field}`);
    }
    if (identity.normalizedBaseUrl !== undefined && !nonempty(identity.normalizedBaseUrl)) return fail("invalid identitySnapshot.normalizedBaseUrl");
  }
}
