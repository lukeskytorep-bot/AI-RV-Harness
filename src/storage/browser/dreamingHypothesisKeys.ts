import type { HypothesisScope } from "../../dreaming/v2StorageContract";

export const DREAMING_HYPOTHESES_PREFIX = "rvh.dev.dreaming_hypotheses:";
export function dreamingHypothesisKey(scope: HypothesisScope): string {
  return DREAMING_HYPOTHESES_PREFIX + JSON.stringify([scope.profileId, scope.viewerId, scope.modelRoute, scope.language]);
}
