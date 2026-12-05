import { activateBrowserDreamingDocument } from "./dreamingMemoryStore";
import { ownV2MemoryHistory, type DreamingV2MemoryResult, type DreamingV2MemoryWrite } from "../dreamingV2Memory";
import { matchesDreamingEvidenceHistory } from "../../dreaming/v2EvidenceHistory";
import { sha256Text } from "../../application/sha256";
import { canonicalDreamingJson, hypothesisScope, isDreamingHash, type DreamingV2Run, type HypothesisScope } from "../../dreaming/v2StorageContract";
import type { DreamingGuideEvidence } from "../../dreaming/preparationContract";
import { replayHypothesisHistory, type DreamingV2SettlementRow, type DreamingV2Store } from "../dreamingV2";
import { BrowserAiCenterRepository } from "./aiCenterRepository";
import { BrowserFieldGuideRepository } from "./fieldGuideRepository";
import type { AtomicDreamingMemoryStorage } from "./dreamingMemoryStorage";
import { BrowserDreamingRunStore, DREAMING_RUN_PREFIX, withBrowserDreamingWrites, dreamingRunStorageKey } from "./dreamingRunStore";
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

  async listIds(scope: HypothesisScope) {
    const matches: DreamingV2Run[] = [];
    for (const [key, raw] of this.atomic.snapshot()) {
      if (!key.startsWith(DREAMING_RUN_PREFIX)) continue;
      const run = JSON.parse(raw) as DreamingV2Run;
      if (run.snapshot.version === 2 && run.scope.profileId === scope.profileId
        && run.scope.viewerId === scope.viewerId && run.snapshot.modelRoute === scope.modelRoute
        && run.snapshot.language === scope.language) matches.push(run);
    }
    return matches.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)).map(run => run.id);
  }

  async get(scope: HypothesisScope, id: string) {
    const run = await this.runs.getV2(scope, id);
    return run?.snapshot.modelRoute === scope.modelRoute && run.snapshot.language === scope.language ? run : null;
  }

  async history(scope: HypothesisScope): Promise<DreamingV2SettlementRow[]> {
    const snapshot = this.atomic.snapshot();
    const raw = snapshot.get(dreamingHypothesisKey(scope));
    const rows = raw === undefined ? [] : await this.decodeRows(raw);
    const { revisions } = await replayHypothesisHistory(rows);
    const checkpoints = new Map(rows.map(row => [canonicalDreamingJson([row.runId, row.stage ?? null]), row.sha256]));
    const storage = { getItem: (key: string) => snapshot.get(key) ?? null };
    for (const [key, value] of snapshot) {
      if (!key.startsWith(DREAMING_RUN_PREFIX)) continue;
      const candidate = JSON.parse(value) as DreamingV2Run;
      if (candidate.snapshot.version !== 2 || candidate.snapshot.language !== scope.language
        || candidate.snapshot.modelRoute !== scope.modelRoute) continue;
      const run = await this.runs.getV2(scope, key.slice(DREAMING_RUN_PREFIX.length), storage);
      if (!run) continue;
      const frozen = run.snapshot.hypotheses;
      const analysisKey = canonicalDreamingJson([run.id, null]);
      if (revisions.get(frozen.revision) !== frozen.sha256
        || run.settlementSha256 !== checkpoints.get(analysisKey)
        || (run.settlementSha256 !== undefined && !isDreamingHash(run.settlementSha256))) {
        throw new Error("Incomplete Dreaming V2 hypothesis history.");
      }
      checkpoints.delete(analysisKey);
      for (const stage of ["field_guide", "viewer_notes"] as const) {
        const key = canonicalDreamingJson([run.id, stage]);
        if ((run.memoryV2?.[stage]?.journalSha256 ?? undefined) !== checkpoints.get(key)) throw new Error("Incomplete Dreaming promotion history.");
        checkpoints.delete(key);
      }
    }
    if (checkpoints.size !== 0) throw new Error("Incomplete Dreaming V2 hypothesis history.");
    return rows;
  }

  private async decodeRows(raw: string): Promise<DreamingV2SettlementRow[]> {
    const envelope = JSON.parse(raw) as { rows: DreamingV2SettlementRow[]; sha256: string };
    const { rows, sha256 } = envelope;
    if (!Array.isArray(rows) || canonicalDreamingJson(envelope) !== raw || await sha256Text(canonicalDreamingJson(rows)) !== sha256) {
      throw new Error("Invalid Browser Dreaming hypothesis history.");
    }
    return rows;
  }

  insert(run: DreamingV2Run, evidence?: DreamingGuideEvidence) {
    return this.runs.insert(run, evidence, async () => {
      const rows = await this.history(hypothesisScope(run));
      const { catalog } = await replayHypothesisHistory(rows);
      return matchesDreamingEvidenceHistory(run.snapshot.hypothesisEvidence, rows)
        && canonicalDreamingJson(catalog) === canonicalDreamingJson(run.snapshot.hypotheses);
    });
  }

  replace(run: DreamingV2Run, previous: DreamingV2Run) {
    return this.runs.replaceV2(run, previous.revision, async () => {
      if (!this.routeAvailable(run)) return false;
      const rows = await this.history(hypothesisScope(run));
      const { catalog } = await replayHypothesisHistory(rows);
      const reserving = run.attempts.length > previous.attempts.length;
      const settled = rows.some(row => row.runId === run.id && !row.stage);
      if (settled && run.snapshot.preparation.resources.consolidationProtocol === 1) {
        const stage = run.attempts.at(-1)?.operation;
        return !reserving || ((stage === "field_guide" || stage === "viewer_notes") && ownV2MemoryHistory(run, rows)
          && !run.memoryV2?.[stage] && await this.memoryMatches(run, this.atomic.storage, true));
      }
      if (reserving && run.snapshot.preparation.resources.preparationProtocol === 1
        && !await this.memoryMatches(run, this.atomic.storage)) return false;
      const newGenerationAccess = run.ownerEpoch !== previous.ownerEpoch || reserving;
      return !newGenerationAccess || (matchesDreamingEvidenceHistory(run.snapshot.hypothesisEvidence, rows)
        && !settled && catalog.revision === run.snapshot.hypotheses.revision && catalog.sha256 === run.snapshot.hypotheses.sha256);
    });
  }

  private async memoryMatches(run: DreamingV2Run, storage: Storage, afterGuide = false) {
    const scope = hypothesisScope(run);
    const guideRepository = new BrowserFieldGuideRepository({ storage });
    const [pl, en, notes] = await Promise.all([
      guideRepository.getExistingFieldGuideBundle(scope.viewerId, "pl"),
      guideRepository.getExistingFieldGuideBundle(scope.viewerId, "en"),
      new BrowserAiCenterRepository({ storage }).getExistingViewerNoteBundle(scope.viewerId),
    ]);
    const guide = run.snapshot.fieldGuideLanguage === "pl" ? pl : en;
    const { memory } = run.snapshot.preparation;
    const result = afterGuide ? run.memoryV2?.field_guide : undefined;
    const guideId = result ? result.versionId : memory.fieldGuide.versionId;
    const guideHash = result?.documentSha256 ?? memory.fieldGuide.sha256;
    const languages = [["pl", pl], ["en", en]] as const;
    return languages.every(([language, bundle]) => language === run.snapshot.fieldGuideLanguage
      ? (bundle?.settings.activeVersionId ?? null) === guideId
        && (bundle?.activeVersion?.contentSha256 ?? guideHash) === guideHash
        && (!guideId || !!bundle?.activeVersion)
      : (bundle?.settings.activeVersionId ?? null) === memory.guideBases[language]
        && (!memory.guideHashes || (bundle?.activeVersion?.contentSha256 ?? null) === memory.guideHashes[language]))
      && (guide?.settings.capacityTokens ?? 2048) === memory.fieldGuide.capacityTokens
      && (notes?.settings.capacityTokens ?? 1024) === memory.viewerNotes.capacityTokens
      && (notes?.settings.activeVersionId ?? null) === memory.viewerNotes.versionId
      && (!memory.viewerNotes.versionId || !!notes?.activeVersion)
      && (!notes?.activeVersion || (notes.activeVersion.contentSha256 === memory.viewerNotes.sha256
        && notes.activeVersion.content === memory.viewerNotes.content))
      && (!guide?.activeVersion || (result
        ? await sha256Text(guide.activeVersion.content) === guideHash : guide.activeVersion.content === memory.fieldGuide.content));
  }

  async settleMemory(run: DreamingV2Run, write: DreamingV2MemoryWrite): Promise<DreamingV2MemoryResult> {
    if (!this.locks) throw new Error("Dreaming requires cross-tab storage locking.");
    const scope = hypothesisScope(run);
    return withBrowserDreamingWrites(async () => {
      const current = await this.get(scope, run.id);
      if (!current || current.revision !== run.revision || current.phase !== "running" || current.owner !== run.owner
        || current.ownerEpoch !== run.ownerEpoch || current.expiresAt <= Date.now() || !this.routeAvailable(current)) {
        throw new Error("Dreaming document settlement lost execution scope.");
      }
      const rows = await this.history(scope);
      return this.atomic.transaction(async storage => {
        const guide = write.stage === "field_guide";
        const baseId = guide ? write.expectedGuideId : write.expectedNotesId;
        const baseHash = guide ? write.expectedGuideHash : write.expectedNotesHash;
        const stale = write.mode === "conflict" || !ownV2MemoryHistory(run, rows)
          || !await this.memoryMatches(run, storage, true);
        let result: DreamingV2MemoryResult = { status: stale ? "conflict" : write.mode === "skip" ? "skipped"
          : write.mode === "preserve_exhausted" ? "preserved" : "no_change", versionId: stale ? null : baseId,
          documentSha256: baseHash, journalSha256: null, promotedKeys: [], blockedPromotionKeys: write.blockedPromotionKeys };
        if (!stale && write.mode === "apply" && write.content !== null && write.contentSha256 !== baseHash) {
          const versionId = await activateBrowserDreamingDocument(storage, run,
            { ...write, contractSha256: write.contractSha256! }, write.content, write.contentSha256!);
          result = { status: "updated", versionId, documentSha256: write.contentSha256!,
            journalSha256: write.journal?.sha256 ?? null, promotedKeys: write.promotions.map(item => item.key),
            blockedPromotionKeys: write.blockedPromotionKeys };
          if (write.journal) {
            rows.push(write.journal);
            await replayHypothesisHistory(rows);
            storage.setItem(dreamingHypothesisKey(scope), canonicalDreamingJson({ rows, sha256: await sha256Text(canonicalDreamingJson(rows)) }));
          }
        }
        const next = { ...current, revision: current.revision + 1, memoryV2: { ...current.memoryV2, [write.stage]: result } };
        if (current.expiresAt <= Date.now() || !this.routeAvailable(current)) throw new Error("Dreaming document settlement lost execution scope.");
        const integrity = await sha256Text(JSON.stringify(next));
        storage.setItem(dreamingRunStorageKey(run.id), JSON.stringify({ ...next, integrity }));
        return result;
      });
    }, this.locks);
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
      if (!matchesDreamingEvidenceHistory(run.snapshot.hypothesisEvidence, rows) || rows.some(existing => existing.runId === run.id)) return false;
      await replayHypothesisHistory([...rows, row]);
      return this.atomic.transaction(async storage => {
        if (!await this.memoryMatches(run, storage)) return false;
        rows.push(row);
        const sha256 = await sha256Text(canonicalDreamingJson(rows));
        if (current.expiresAt <= Date.now() || !this.routeAvailable(current)
          || !await this.runs.checkpointV2(current, row.sha256, storage)) return false;
        storage.setItem(dreamingHypothesisKey(scope), canonicalDreamingJson({ rows, sha256 }));
        return true;
      });
    }, this.locks);
  }
}
