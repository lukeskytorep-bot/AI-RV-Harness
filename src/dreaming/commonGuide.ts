import type { FieldGuideBundle } from "../aiCenter/fieldGuideTypes";
import { sha256Text } from "../application/sha256";

export async function verifyDreamingGuide(bundle: FieldGuideBundle | null) {
  const active = bundle?.activeVersion;
  if ((bundle?.settings.activeVersionId ?? null) !== (active?.id ?? null)
    || (active && (active.aiIdentityId !== bundle?.identityId
      || await sha256Text(active.content) !== active.contentSha256))) {
    throw new Error("Dreaming Field Guide content hash mismatch.");
  }
}
