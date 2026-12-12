import { sha256Text } from "../application/sha256";
import type { AppRepository, SingleDreamingLegacySummary } from "../storage/repository";
import { assertDreamingSnapshot, type DreamingSnapshot } from "./run";
import { assertDreamingReviewPlan, type DreamingReviewRun } from "./review";
import type { FieldGuideBundle, FieldGuideLanguage } from "../aiCenter/fieldGuideTypes";
import { assertDreamingV2Snapshot, type DreamingV2Snapshot } from "./v2StorageContract";

export async function openLegacyDreaming053Resume(repository: AppRepository, summary: SingleDreamingLegacySummary) {
  const writer = repository.singleDreaming053;
  const guideRepository = repository.singleFieldGuide;
  if (!writer || !guideRepository) throw new Error("Historical Dreaming Resume requires the native 053 repository.");
  const { scope } = summary;
  const { store, run } = await writer.openLegacyResume(scope, summary.id, summary.revision);
  const snapshot = run.snapshot as unknown as DreamingReviewRun["snapshot"];
  if (run.snapshotSha256 !== summary.snapshotSha256 || snapshot.version !== summary.version
    || snapshot.language !== summary.language || snapshot.modelRoute !== summary.modelRoute) {
    throw new Error("Historical Dreaming record changed. Reopen its history.");
  }
  if (summary.version === 2) {
    const v2 = run.snapshot as unknown as DreamingV2Snapshot;
    await assertDreamingV2Snapshot(v2);
    if (v2.preparation.resources.executionProtocol !== 1) {
      throw new Error("Historical Dreaming V2 requires a fresh Dry Run.");
    }
  } else {
    assertDreamingSnapshot(run.snapshot as unknown as DreamingSnapshot);
  }
  const { memory } = assertDreamingReviewPlan({ snapshot });
  const selectedLanguage = snapshot.fieldGuideLanguage ?? snapshot.language;
  const counterpartLanguage: FieldGuideLanguage = selectedLanguage === "pl" ? "en" : "pl";
  const counterpartId = memory.guideBases[counterpartLanguage];
  const counterpartHash = memory.guideHashes?.[counterpartLanguage];
  const selectedHash = memory.guideHashes?.[selectedLanguage];
  const invalid = () => new Error("Historical Dreaming memory proof changed. Run a fresh Dry Run.");
  if ((selectedLanguage !== "pl" && selectedLanguage !== "en")
    || memory.guideBases[selectedLanguage] !== snapshot.fieldGuideVersionId
    || memory.fieldGuide.versionId !== snapshot.fieldGuideVersionId
    || memory.viewerNotes.versionId !== snapshot.viewerNotesVersionId
    || selectedHash !== (snapshot.fieldGuideVersionId === null ? null : memory.fieldGuide.sha256)
    || (counterpartId === null ? counterpartHash !== null : typeof counterpartId !== "string" || typeof counterpartHash !== "string")
    || await sha256Text(memory.fieldGuide.content) !== memory.fieldGuide.sha256
    || await sha256Text(memory.viewerNotes.content) !== memory.viewerNotes.sha256) throw invalid();

  const [other, selected, activeGuide, notes, guideSettlement, notesSettlement] = await Promise.all([
    counterpartId === null ? null : guideRepository.getHistoricalFieldGuideVersion(scope.viewerId, counterpartId),
    snapshot.fieldGuideVersionId === null ? null : guideRepository.getHistoricalFieldGuideVersion(scope.viewerId, snapshot.fieldGuideVersionId),
    guideRepository.getExistingFieldGuideBundle(scope.viewerId),
    repository.getExistingViewerNoteBundle(scope.viewerId),
    store.memorySettlement(scope, run.id, "field_guide"),
    store.memorySettlement(scope, run.id, "viewer_notes"),
  ]);
  if (counterpartId !== null && (!other || other.id !== counterpartId || other.aiIdentityId !== scope.viewerId
    || !other.isArchived || other.legacyLanguage !== counterpartLanguage
    || other.contentSha256 !== counterpartHash || await sha256Text(other.content) !== counterpartHash)) throw invalid();
  if (snapshot.fieldGuideVersionId !== null && (!selected || selected.id !== snapshot.fieldGuideVersionId
    || selected.aiIdentityId !== scope.viewerId || selected.isArchived || selected.legacyLanguage !== selectedLanguage
    || selected.content !== memory.fieldGuide.content || selected.contentSha256 !== selectedHash)) throw invalid();

  if (guideSettlement?.status === "conflict") throw invalid();
  const expectedGuide = guideSettlement ? guideSettlement.versionId : snapshot.fieldGuideVersionId;
  const active = activeGuide?.activeVersion;
  if ((active?.id ?? null) !== expectedGuide || (activeGuide?.settings.activeVersionId ?? null) !== expectedGuide
    || (activeGuide?.settings.capacityTokens ?? 2048) !== memory.fieldGuide.capacityTokens
    || (active && await sha256Text(active.content) !== active.contentSha256)) throw invalid();
  if (notesSettlement?.status === "conflict" || (!notesSettlement
    && ((notes?.settings.capacityTokens ?? 1024) !== memory.viewerNotes.capacityTokens
      || (notes?.settings.activeVersionId ?? null) !== memory.viewerNotes.versionId
      || (notes?.activeVersion?.id ?? null) !== memory.viewerNotes.versionId
      || (notes?.activeVersion && (notes.activeVersion.content !== memory.viewerNotes.content
        || notes.activeVersion.contentSha256 !== memory.viewerNotes.sha256))))) throw invalid();

  const counterpart: FieldGuideBundle | null = other ? {
    identityId: scope.viewerId,
    language: counterpartLanguage,
    settings: { aiIdentityId: scope.viewerId, language: counterpartLanguage,
      activeVersionId: other.id, capacityTokens: other.capacityTokensAtCreation, updatedAt: other.createdAt },
    activeVersion: { ...other, language: counterpartLanguage },
    versions: [{ ...other, language: counterpartLanguage }],
    activationEvents: [],
  } : null;
  return { run, compatibility: { store, scope, counterpartLanguage, counterpart } };
}
