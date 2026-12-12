import type { CreateFieldGuideVersionInput, FieldGuideActivationEvent, FieldGuideSettings, FieldGuideVersion } from "./fieldGuideTypes";

// Contract 2: locale is never part of a live document identity. Only the exact
// historical lookup may expose legacyLanguage / isArchived as provenance.
export type SingleGuideSettings = Omit<FieldGuideSettings, "language">;
export type SingleGuideVersion = Omit<FieldGuideVersion, "language"> & { legacyLanguage?: "pl" | "en"; isArchived: boolean };
export type SingleGuideActivation = Omit<FieldGuideActivationEvent, "language"> & { legacyLanguage?: "pl" | "en"; isArchived: boolean };
export type SingleGuideCreateInput = Omit<CreateFieldGuideVersionInput, "language" | "previousVersionId"> & { expectedBaseVersionId: string | null };
export interface SingleGuideBundle {
  identityId: string;
  settings: SingleGuideSettings;
  versions: Omit<SingleGuideVersion, "legacyLanguage" | "isArchived">[];
  activationEvents: Omit<SingleGuideActivation, "legacyLanguage" | "isArchived">[];
  activeVersion?: Omit<SingleGuideVersion, "legacyLanguage" | "isArchived">;
}

export type SingleGuideLiveVersion = Omit<SingleGuideVersion,"legacyLanguage"|"isArchived">;
export type SingleGuideResolveLegacyInput = Omit<SingleGuideCreateInput,"activationSource"|"legacyBaselineId"> & {baselineId:string};
