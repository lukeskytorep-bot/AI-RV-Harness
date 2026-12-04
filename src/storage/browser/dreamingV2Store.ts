import { sha256Text } from "../../application/sha256";
import { canonicalDreamingJson, hypothesisScope, type DreamingV2Run, type HypothesisScope } from "../../dreaming/v2StorageContract";
import type { DreamingGuideEvidence } from "../../dreaming/preparationContract";
import { replayHypothesisHistory, type DreamingV2SettlementRow, type DreamingV2Store } from "../dreamingV2";
import { BrowserAiCenterRepository } from "./aiCenterRepository";
import { BrowserFieldGuideRepository } from "./fieldGuideRepository";
import type { AtomicDreamingMemoryStorage } from "./dreamingMemoryStorage";
import { BrowserDreamingRunStore, withBrowserDreamingWrites } from "./dreamingRunStore";
import { dreamingHypothesisKey } from "./dreamingHypothesisKeys";

export class BrowserDreamingV2Store implements DreamingV2Store {
  constructor(
    private readonly atomic: AtomicDreamingMemoryStorage,
    private readonly runs: BrowserDreamingRunStore,
    private readonly scopeAvailable: (scope: HypothesisScope) => boolean,
    private readonly routeAvailable: (run: DreamingV2Run) => boolean,
    private readonly locks = globalThis.navigator?.locks,
  ) {}

  async authorize(scope: HypothesisScope) {
    return (scope.language === "pl" || scope.language === "en") && this.scopeAvailable(scope);
  }

  async get(scope: HypothesisScope, id: string) {
    const run = await this.runs.getV2(scope, id);
    return run?.snapshot.modelRoute === scope.modelRoute && run.snapshot.language === scope.language ? run : null;
  }

  async history(scope: HypothesisScope): Promise<DreamingV2SettlementRow[]> {
    const raw = this.atomic.storage.getItem(dreamingHypothesisKey(scope));
    if (raw === null) return [];
    const envelope = JSON.parse(raw) as { rows: DreamingV2SettlementRow[]; sha256: string };
    const { rows, sha256 } = envelope;
    if (!Array.isArray(rows) || canonicalDreamingJson(envelope) !== raw || await sha256Text(canonicalDreamingJson(rows)) !== sha256) {
      throw new Error("Invalid Browser Dreaming hypothesis history.");
    }
    return rows;
  }

  insert(run: DreamingV2Run, evidence?: DreamingGuideEvidence) {
    return this.runs.insert(run, evidence, async () => {
      const { catalog } = await replayHypothesisHistory(await this.history(hypothesisScope(run)));
      return canonicalDreamingJson(catalog) === canonicalDreamingJson(run.snapshot.hypotheses);
    });
  }

  replace(run: DreamingV2Run, previous: DreamingV2Run) {
    return this.runs.replaceV2(run, previous.revision, async () => {
      if (!this.routeAvailable(run)) return false;
      const rows = await this.history(hypothesisScope(run));
      const { catalog } = await replayHypothesisHistory(rows);
      const newGenerationAccess = run.ownerEpoch !== previous.ownerEpoch || run.attempts.length > previous.attempts.length;
      return !newGenerationAccess || (!rows.some(row => row.runId === run.id)
        && catalog.revision === run.snapshot.hypotheses.revision && catalog.sha256 === run.snapshot.hypotheses.sha256);
    });
  }

  async settle(run: DreamingV2Run, row: DreamingV2SettlementRow) {
    if (!this.locks) throw new Error("Dreaming requires cross-tab storage locking.");
    const scope = hypothesisScope(run);
    return withBrowserDreamingWrites(async () => {
      const current = await this.get(scope, run.id);
      if (!current || current.revision !== run.revision || current.snapshotSha256 !== run.snapshotSha256
        || current.phase !== "running" || current.owner !== run.owner || current.expiresAt <= Date.now()
        || !this.routeAvailable(current)) return false;
      const rows = await this.history(scope);
      if (rows.some(existing => existing.runId === run.id)) return false;
      await replayHypothesisHistory([...rows, row]);
      return this.atomic.transaction(async storage => {
        const guideRepository = new BrowserFieldGuideRepository({ storage });
        const [pl, en, notes] = await Promise.all([
          guideRepository.getExistingFieldGuideBundle(scope.viewerId, "pl"),
          guideRepository.getExistingFieldGuideBundle(scope.viewerId, "en"),
          new BrowserAiCenterRepository({ storage }).getExistingViewerNoteBundle(scope.viewerId),
        ]);
        const guide = run.snapshot.fieldGuideLanguage === "pl" ? pl : en;
        const { memory } = run.snapshot.preparation;
        if ((pl?.settings.activeVersionId ?? null) !== memory.guideBases.pl
          || (en?.settings.activeVersionId ?? null) !== memory.guideBases.en
          || (guide?.settings.capacityTokens ?? 2048) !== memory.fieldGuide.capacityTokens
          || (notes?.settings.capacityTokens ?? 1024) !== memory.viewerNotes.capacityTokens
          || (notes?.settings.activeVersionId ?? null) !== memory.viewerNotes.versionId
          || (guide?.activeVersion && (guide.activeVersion.contentSha256 !== memory.fieldGuide.sha256
            || guide.activeVersion.content !== memory.fieldGuide.content))
          || (notes?.activeVersion && (notes.activeVersion.contentSha256 !== memory.viewerNotes.sha256
            || notes.activeVersion.content !== memory.viewerNotes.content))
          || (memory.guideHashes && ((pl?.activeVersion?.contentSha256 ?? null) !== memory.guideHashes.pl
            || (en?.activeVersion?.contentSha256 ?? null) !== memory.guideHashes.en))) return false;
        rows.push(row);
        const sha256 = await sha256Text(canonicalDreamingJson(rows));
        if (current.expiresAt <= Date.now() || !this.routeAvailable(current)) return false;
        storage.setItem(dreamingHypothesisKey(scope), canonicalDreamingJson({ rows, sha256 }));
        return true;
      });
    }, this.locks);
  }
}
