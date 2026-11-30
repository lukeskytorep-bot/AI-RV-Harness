import type { DreamingRun, DreamingScope } from "../../dreaming/run";
import type { DreamingRunStore } from "../contracts/dreamingRepository";

export const DREAMING_RUN_PREFIX = "rvh.dev.dreaming_run:";
const DREAMING_WRITE_LOCK = "rvh.dev.dreaming_runs:write";

export function withBrowserDreamingWrites<T>(callback: () => T | Promise<T>, locks = globalThis.navigator?.locks): Promise<T> {
  if (!locks) return Promise.resolve().then(callback);
  return locks.request(DREAMING_WRITE_LOCK, { mode: "exclusive" }, async lock => {
    if (!lock) throw new Error("Dreaming storage lock unavailable.");
    return callback();
  });
}

function storageKey(id: string) {
  return `${DREAMING_RUN_PREFIX}${id}`;
}

/** One durable value per run; all writers acquire the same cross-tab lock. */
export class BrowserDreamingRunStore implements DreamingRunStore {
  constructor(
    private readonly storage: Pick<Storage, "getItem" | "setItem" | "length" | "key">,
    private readonly authorize: (run: DreamingRun, checkSources: boolean) => Promise<boolean>,
    private readonly locks: LockManager | undefined = globalThis.navigator?.locks,
  ) {}

  async listIds(scope: DreamingScope): Promise<string[]> {
    const matches: DreamingRun[] = [];
    for (let index = 0; index < this.storage.length; index++) {
      const key = this.storage.key(index);
      if (!key?.startsWith(DREAMING_RUN_PREFIX)) continue;
      const raw = this.storage.getItem(key);
      if (raw === null) continue;
      const run = JSON.parse(raw) as DreamingRun;
      if (run.scope.profileId === scope.profileId && run.scope.viewerId === scope.viewerId) matches.push(run);
    }
    return matches.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)).map(run => run.id);
  }

  async get(scope: DreamingScope, id: string): Promise<DreamingRun | null> {
    const data = this.storage.getItem(storageKey(id));
    if (data === null) return null;
    const run = JSON.parse(data) as DreamingRun;
    if (run.scope.profileId !== scope.profileId || run.scope.viewerId !== scope.viewerId) return null;
    return await this.authorize(run, false) ? run : null;
  }

  private exclusive(callback: () => Promise<boolean>): Promise<boolean> {
    if (!this.locks) throw new Error("Dreaming requires cross-tab storage locking.");
    return withBrowserDreamingWrites(callback, this.locks);
  }

  async insert(run: DreamingRun): Promise<boolean> {
    return this.exclusive(async () => {
      if (this.storage.getItem(storageKey(run.id)) !== null || !await this.authorize(run, true)) return false;
      this.storage.setItem(storageKey(run.id), JSON.stringify(run));
      return true;
    });
  }

  async replace(run: DreamingRun, expectedRevision: number): Promise<boolean> {
    return this.exclusive(async () => {
      const current = await this.get(run.scope, run.id);
      if (!current || current.revision !== expectedRevision || run.revision !== expectedRevision + 1
        || current.snapshotSha256 !== run.snapshotSha256) return false;
      this.storage.setItem(storageKey(run.id), JSON.stringify({ ...run, snapshot: current.snapshot, createdAt: current.createdAt }));
      return true;
    });
  }
}
