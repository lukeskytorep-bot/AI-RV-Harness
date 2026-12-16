
export const DREAMING_HYPOTHESES_PREFIX = "rvh.dev.dreaming_hypotheses:";
export function dreamingHypothesisKey(scope: { profileId: string; viewerId: string; modelRoute: string; language: string }): string {
  return DREAMING_HYPOTHESES_PREFIX + JSON.stringify([scope.profileId, scope.viewerId, scope.modelRoute, scope.language]);
}
