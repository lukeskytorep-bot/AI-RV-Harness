import type { FieldGuideCapacity, FieldGuideLegacyBaseline } from "../../aiCenter/fieldGuideTypes";
import type { SingleGuideBundle, SingleGuideVersion, SingleGuideLiveVersion, SingleGuideCreateInput, SingleGuideResolveLegacyInput } from "../../aiCenter/singleFieldGuideTypes";

/** Contract 2. One live memory per Viewer. Historical lookup is deliberately separate. */
export interface SingleFieldGuideRepository {
  getFieldGuideBundle(id:string):Promise<SingleGuideBundle|null>;
  getExistingFieldGuideBundle(id:string):Promise<SingleGuideBundle|null>;
  listFieldGuideVersions(id:string):Promise<SingleGuideLiveVersion[]>;
  listFieldGuideActivationEvents(id:string):Promise<SingleGuideBundle["activationEvents"]>;
  getHistoricalFieldGuideVersion(id:string,versionId:string):Promise<SingleGuideVersion|null>;
  listFieldGuideLegacyBaselines(profileId:string):Promise<FieldGuideLegacyBaseline[]>;
  createFieldGuideVersion(input:SingleGuideCreateInput):Promise<SingleGuideLiveVersion>;
  resolveLegacyFieldGuideBaseline(input:SingleGuideResolveLegacyInput):Promise<SingleGuideLiveVersion>;
  setFieldGuideCapacity(id:string,capacity:FieldGuideCapacity):Promise<void>;
  restoreFieldGuideVersion(id:string,versionId:string):Promise<SingleGuideLiveVersion>;
}
