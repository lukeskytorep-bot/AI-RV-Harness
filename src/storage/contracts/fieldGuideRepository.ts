import type {
  CreateFieldGuideVersionInput,
  FieldGuideActivationEvent,
  FieldGuideBundle,
  FieldGuideCapacity,
  FieldGuideLegacyBaseline,
  FieldGuideVersion,
  ResolveLegacyFieldGuideBaselineInput,
} from "../../aiCenter/fieldGuideTypes";

/** Persistence contract for immutable Viewer Field Guide versions. Viewer Notes are intentionally separate. */
export interface FieldGuideRepository {
  getFieldGuideBundle(aiIdentityId: string): Promise<FieldGuideBundle | null>;
  /** Read-only bundle lookup. Never initializes settings or other Viewer Learning state. */
  getExistingFieldGuideBundle(aiIdentityId: string): Promise<FieldGuideBundle | null>;
  listFieldGuideVersions(aiIdentityId: string): Promise<FieldGuideVersion[]>;
  listFieldGuideActivationEvents(aiIdentityId: string): Promise<FieldGuideActivationEvent[]>;
  listFieldGuideLegacyBaselines(profileId: string): Promise<FieldGuideLegacyBaseline[]>;
  createFieldGuideVersion(input: CreateFieldGuideVersionInput): Promise<FieldGuideVersion>;
  resolveLegacyFieldGuideBaseline(input: ResolveLegacyFieldGuideBaselineInput): Promise<FieldGuideVersion>;
  setFieldGuideCapacity(aiIdentityId: string, capacityTokens: FieldGuideCapacity): Promise<void>;
  restoreFieldGuideVersion(aiIdentityId: string, versionId: string): Promise<FieldGuideVersion>;
}
