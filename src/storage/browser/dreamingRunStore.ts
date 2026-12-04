import type { DreamingV2Run } from "../../dreaming/v2StorageContract";
import type { DreamingGuideEvidence } from "../../dreaming/preparationContract";
import { BrowserFieldGuideRepository } from "./fieldGuideRepository";
import { BrowserAiCenterRepository } from "./aiCenterRepository";
import type { AtomicDreamingMemoryStorage } from "./dreamingMemoryStorage";
import { sha256Text } from "../../application/sha256";
import { assertDreamingAttemptTransition, type DreamingRun, type DreamingScope } from "../../dreaming/run";
import type { DreamingRunStore } from "../contracts/dreamingRepository";

export const DREAMING_GUIDE_PREFIX = "rvh.dev.field_guide_dreaming_language:";
export const DREAMING_RUN_PREFIX = "rvh.dev.dreaming_run:";
const DREAMING_WRITE_LOCK = "rvh.dev.dreaming_runs:write";

export function withBrowserDreamingWrites<T>(callback: () => T | Promise<T>, locks = globalThis.navigator?.locks): Promise<T> {
  if (!locks) return Promise.resolve().then(callback);
  return locks.request(DREAMING_WRITE_LOCK, { mode: "exclusive" }, async lock => {
    if (!lock) throw new Error("Dreaming storage lock unavailable.");
    return callback();
  });
}

export function dreamingRunStorageKey(id: string) {
  return `${DREAMING_RUN_PREFIX}${id}`;
}

/** One durable value per run; all writers acquire the same cross-tab lock. */
export class BrowserDreamingRunStore implements DreamingRunStore {
  constructor(
    private readonly storage: Pick<Storage, "getItem" | "setItem" | "length" | "key">,
    private readonly checkSources: (run: DreamingRun | DreamingV2Run) => Promise<boolean>,
    private readonly locks: LockManager | undefined = globalThis.navigator?.locks,
    private readonly canExecute: (run: DreamingRun | DreamingV2Run) => boolean,
    private readonly atomic?: AtomicDreamingMemoryStorage,
  ) {}

  async commonGuideLanguage(scope: DreamingScope): Promise<"pl" | "en" | null> {
    const value = this.storage.getItem(DREAMING_GUIDE_PREFIX + scope.viewerId);
    if (!value) return null;
    const saved = JSON.parse(value);
    return saved.profileId === scope.profileId && (saved.language === "pl" || saved.language === "en") ? saved.language : null;
  }

  async listIds(scope: DreamingScope): Promise<string[]> {
    const matches: DreamingRun[] = [];
    for (let index = 0; index < this.storage.length; index++) {
      const key = this.storage.key(index);
      if (!key?.startsWith(DREAMING_RUN_PREFIX)) continue;
      const raw = this.storage.getItem(key);
      if (raw === null) continue;
      const run = JSON.parse(raw) as DreamingRun;
      if (run.snapshot.version === 1 && run.scope.profileId === scope.profileId && run.scope.viewerId === scope.viewerId) matches.push(run);
    }
    return matches.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)).map(run => run.id);
  }

  private async read<Run extends DreamingRun | DreamingV2Run>(scope: DreamingScope, id: string, version: 1 | 2, storage: Pick<Storage, "getItem"> = this.storage) {
    const data = storage.getItem(dreamingRunStorageKey(id));
    if (data === null) return null;
    const { integrity, ...run } = JSON.parse(data) as Run & { integrity?: string };
    if (run.snapshot.version !== version || run.scope.profileId !== scope.profileId || run.scope.viewerId !== scope.viewerId) return null;
    if (run.id !== id || (integrity !== undefined && await sha256Text(JSON.stringify(run)) !== integrity)) {
      throw new Error("Dreaming run integrity check failed.");
    }
    return { run, integrity };
  }

  async get(scope: DreamingScope, id: string): Promise<DreamingRun | null> {
    return (await this.read<DreamingRun>(scope, id, 1))?.run ?? null;
  }

  async getV2(scope: DreamingScope, id: string, storage?: Pick<Storage, "getItem">): Promise<DreamingV2Run | null> {
    const stored = await this.read<DreamingV2Run>(scope, id, 2, storage);
    if (stored && !stored.integrity) throw new Error("Missing Dreaming V2 run integrity.");
    return stored?.run ?? null;
  }

  async getForWrite(scope: DreamingScope, id: string): Promise<DreamingRun | null> {
    const stored = await this.read<DreamingRun>(scope, id, 1);
    return stored?.integrity ? stored.run : null;
  }

  private async save(run: DreamingRun | DreamingV2Run, storage = this.storage): Promise<boolean> {
    const integrity = await sha256Text(JSON.stringify(run));
    if (!this.canExecute(run)) return false;
    storage.setItem(dreamingRunStorageKey(run.id), JSON.stringify({ ...run, integrity }));
    return true;
  }

  private exclusive(callback: () => Promise<boolean>): Promise<boolean> {
    if (!this.locks) throw new Error("Dreaming requires cross-tab storage locking.");
    return withBrowserDreamingWrites(callback, this.locks);
  }

  async insert(run: DreamingRun | DreamingV2Run, evidence?: DreamingGuideEvidence, checkCatalog?: () => Promise<boolean>): Promise<boolean> {
    return this.exclusive(async () => {
      if (this.storage.getItem(dreamingRunStorageKey(run.id)) !== null || !await this.checkSources(run) || (checkCatalog && !await checkCatalog())) return false;
      const prepared = run.snapshot.preparation;
      if (!prepared) return this.save(run);
      if (!this.atomic) throw new Error("Dreaming preparation requires atomic browser memory.");
      const language = run.snapshot.fieldGuideLanguage!;
      return this.atomic.transaction(async storage => {
        const pinned = await this.commonGuideLanguage(run.scope);
        if (pinned && pinned !== language) throw new Error("The shared Field Guide changed. Refresh Dry Run.");
        const { viewerId, profileId } = run.scope;
        const guides = new BrowserFieldGuideRepository({ storage });
        const [pl, en, notes] = await Promise.all([
          guides.getExistingFieldGuideBundle(viewerId, "pl"),
          guides.getExistingFieldGuideBundle(viewerId, "en"),
          new BrowserAiCenterRepository({ storage }).getExistingViewerNoteBundle(viewerId),
        ]);
        const activeGuide = language === "pl" ? pl : en;
        const guideVersion = activeGuide?.activeVersion;
        const notesVersion = notes?.activeVersion;
        if (prepared.memory.guideHashes) {
          const pair = { pl: pl?.activeVersion, en: en?.activeVersion };
          for (const language of ["pl", "en"] as const) {
            if (!evidence || (pair[language]?.contentSha256 ?? null) !== prepared.memory.guideHashes[language]
              || pair[language]?.content !== evidence[language]?.content) {
              throw new Error("Dreaming Field Guide pair changed. Refresh Dry Run.");
            }
          }
        }
        if ((pl?.settings.activeVersionId ?? null) !== prepared.memory.guideBases.pl
          || (en?.settings.activeVersionId ?? null) !== prepared.memory.guideBases.en
          || (activeGuide?.settings.capacityTokens ?? 2048) !== prepared.memory.fieldGuide.capacityTokens
          || (notes?.settings.activeVersionId ?? null) !== prepared.memory.viewerNotes.versionId
          || (notes?.settings.capacityTokens ?? 1024) !== prepared.memory.viewerNotes.capacityTokens
          || (guideVersion && (guideVersion.contentSha256 !== prepared.memory.fieldGuide.sha256
            || guideVersion.content !== prepared.memory.fieldGuide.content))
          || (notesVersion && (notesVersion.contentSha256 !== prepared.memory.viewerNotes.sha256
            || notesVersion.content !== prepared.memory.viewerNotes.content))) {
          throw new Error("Dreaming memory changed. Refresh Dry Run.");
        }
        if (!await this.save(run, storage)) return false;
        if (!pinned) storage.setItem(DREAMING_GUIDE_PREFIX + viewerId, JSON.stringify({ profileId, language }));
        return true;
      });
    });
  }

  /** Called by V2 settlement inside the same locked atomic transaction as its history write. */
  checkpointV2(run: DreamingV2Run, sha256: string, storage: Storage): Promise<boolean> {
    return this.save({ ...run, settlementSha256: sha256 }, storage);
  }

  async replaceV2(run: DreamingV2Run, expectedRevision: number, canWrite: () => Promise<boolean>): Promise<boolean> {
    return this.exclusive(async () => {
      const current = await this.getV2(run.scope, run.id);
      if (!current || current.revision !== expectedRevision || run.revision !== expectedRevision + 1
        || current.snapshotSha256 !== run.snapshotSha256 || !await canWrite()) return false;
      assertDreamingAttemptTransition(current.attempts, run.attempts);
      return this.save({ ...run, snapshot: current.snapshot, createdAt: current.createdAt,
        settlementSha256: current.settlementSha256 });
    });
  }

  async replace(run: DreamingRun, expectedRevision: number): Promise<boolean> {
    return this.exclusive(async () => {
      const current = await this.getForWrite(run.scope, run.id);
      if (!current) return false;
      if (current.revision !== expectedRevision || run.revision !== expectedRevision + 1
        || current.snapshotSha256 !== run.snapshotSha256
        || (current.memoryConflict && (JSON.stringify(current.memoryConflict) !== JSON.stringify(run.memoryConflict)
          || current.attempts.length !== run.attempts.length))
        || JSON.stringify(current.memorySettlements) !== JSON.stringify(run.memorySettlements)) return false;
      assertDreamingAttemptTransition(current.attempts, run.attempts);
      return this.save({ ...run, snapshot: current.snapshot, createdAt: current.createdAt });
    });
  }
}
