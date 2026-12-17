import { emptyNotebook } from "../../dreaming/notebook";
import { BrowserFieldGuideRepository } from "./fieldGuideRepository";
import { BrowserAiCenterRepository } from "./aiCenterRepository";
import type { AtomicDreamingMemoryStorage } from "./dreamingMemoryStorage";
import { sha256Text } from "../../application/sha256";
import { assertDreamingAttemptTransition, type DreamingRun, type DreamingScope } from "../../dreaming/run";
import type { DreamingRunStore } from "../contracts/dreamingRepository";

export const notebookKey = (viewerId: string) => "rvh.dev.dreaming_notebook:" + viewerId;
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
    private readonly checkSources: (run: DreamingRun) => Promise<boolean>,
    private readonly locks: LockManager | undefined = globalThis.navigator?.locks,
    private readonly canExecute: (run: DreamingRun) => boolean,
    private readonly atomic?: AtomicDreamingMemoryStorage,
  ) {}

  async resizeNotebook(scope: DreamingScope, capacity: 512 | 1024, revision: number) {
    return this.exclusive(async () => {
      const profiles: { id: string; archivedAt?: string }[] = JSON.parse(this.storage.getItem("rvh.dev.profiles") ?? "[]");
      const identities: { id: string; role: string; profileId: string }[] = JSON.parse(this.storage.getItem("rvh.dev.ai_identities") ?? "[]");
      if (!profiles.some(p => p.id === scope.profileId && !p.archivedAt)
        || !identities.some(a => a.id === scope.viewerId && a.profileId === scope.profileId && a.role === "viewer")) return false;
      const key = notebookKey(scope.viewerId);
      const entry = JSON.parse(this.storage.getItem(key) ?? "null");
      if (entry && entry.profileId !== scope.profileId) return false;
      const current = entry?.document ?? emptyNotebook();
      if (current.revision !== revision) return false;
      this.storage.setItem(key, JSON.stringify({ profileId: scope.profileId, document: { ...current, capacity, revision: revision + 1 } }));
      return true;
    });
  }

  async notebook(scope: DreamingScope) {
    const entry = JSON.parse(this.storage.getItem(notebookKey(scope.viewerId)) ?? "null");
    return entry?.profileId === scope.profileId ? entry.document as import("../../dreaming/notebook").Notebook : null;
  }

  async listIds(scope: DreamingScope): Promise<string[]> {
    // Older development profiles share one atomic record with Viewer memory.
    if (this.atomic && this.locks) {
      await withBrowserDreamingWrites(() => {
        const obsolete: string[] = [];
        for (let i = 0; i < this.storage.length; i++) {
          const key = this.storage.key(i);
          if (!key) continue;
          if (key.startsWith("rvh.dev.dreaming_hypotheses:")) obsolete.push(key);
          if (!key.startsWith(DREAMING_RUN_PREFIX)) continue;
          const entry = JSON.parse(this.storage.getItem(key) ?? "null");
          if (entry?.snapshot?.version === 2 && key === dreamingRunStorageKey(entry.id)) obsolete.push(key);
        }
        this.atomic!.storage.removeDreamingKeys(obsolete);
      }, this.locks);
    }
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

  private async read<Run extends DreamingRun>(scope: DreamingScope, id: string, version: 1 | 2, storage: Pick<Storage, "getItem"> = this.storage) {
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

  async getForWrite(scope: DreamingScope, id: string): Promise<DreamingRun | null> {
    const stored = await this.read<DreamingRun>(scope, id, 1);
    return stored?.integrity ? stored.run : null;
  }

  private async save(run: DreamingRun, storage = this.storage): Promise<boolean> {
    const integrity = await sha256Text(JSON.stringify(run));
    if (!this.canExecute(run)) return false;
    storage.setItem(dreamingRunStorageKey(run.id), JSON.stringify({ ...run, integrity }));
    return true;
  }

  private exclusive(callback: () => Promise<boolean>): Promise<boolean> {
    if (!this.locks) throw new Error("Dreaming requires cross-tab storage locking.");
    return withBrowserDreamingWrites(callback, this.locks);
  }

  async insert(run: DreamingRun): Promise<boolean> {
    return this.exclusive(async () => {
      if (this.storage.getItem(dreamingRunStorageKey(run.id)) !== null || !await this.checkSources(run)) return false;
      const prepared = run.snapshot.preparation;
      if (!prepared) return this.save(run);
      if (!this.atomic) throw new Error("Dreaming preparation requires atomic browser memory.");
      return this.atomic.transaction(async storage => {
        const { viewerId } = run.scope;
        const guides = new BrowserFieldGuideRepository({ storage });
        const [activeGuide, notes] = await Promise.all([
          guides.getExistingFieldGuideBundle(viewerId),
          new BrowserAiCenterRepository({ storage }).getExistingViewerNoteBundle(viewerId),
        ]);
        const guideVersion = activeGuide?.activeVersion;
        const notesVersion = notes?.activeVersion;
        if ((activeGuide?.settings.activeVersionId ?? null) !== prepared.memory.fieldGuide.versionId
          || (guideVersion?.id ?? null) !== prepared.memory.fieldGuide.versionId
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
        return true;
      });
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
      if (current.notebookResult && JSON.stringify(current.notebookResult) !== JSON.stringify(run.notebookResult)) return false;
      const decision = run.notebookResult;
      if (!current.notebookResult && decision?.status === "saved") {
        if (!this.atomic || !current.snapshot.preparation?.notebook) return false;
        const previous = await this.notebook(run.scope);
        if ((previous?.revision ?? 0) !== current.snapshot.preparation.notebook.revision) return false;
        return this.atomic.transaction(async storage => {
          if (!await this.save({ ...run, snapshot: current.snapshot, createdAt: current.createdAt }, storage)) return false;
          storage.setItem(notebookKey(run.scope.viewerId), JSON.stringify({ profileId: run.scope.profileId, document: decision.document }));
          return true;
        });
      }
      return this.save({ ...run, snapshot: current.snapshot, createdAt: current.createdAt });
    });
  }
}
