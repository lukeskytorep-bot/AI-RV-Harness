import { sha256Text } from "../../application/sha256";
import { assertDreamingAttemptTransition, type DreamingRun, type DreamingScope } from "../../dreaming/run";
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

  private async read(scope: DreamingScope, id: string) {
    const data = this.storage.getItem(dreamingRunStorageKey(id));
    if (data === null) return null;
    const { integrity, ...run } = JSON.parse(data) as DreamingRun & { integrity?: string };
    if (run.scope.profileId !== scope.profileId || run.scope.viewerId !== scope.viewerId) return null;
    if (run.id !== id || (integrity !== undefined && await sha256Text(JSON.stringify(run)) !== integrity)) {
      throw new Error("Dreaming run integrity check failed.");
    }
    return { run, integrity };
  }

  async get(scope: DreamingScope, id: string): Promise<DreamingRun | null> {
    return (await this.read(scope, id))?.run ?? null;
  }

  private async save(run: DreamingRun): Promise<boolean> {
    const integrity = await sha256Text(JSON.stringify(run));
    if (!this.canExecute(run)) return false;
    this.storage.setItem(dreamingRunStorageKey(run.id), JSON.stringify({ ...run, integrity }));
    return true;
  }

  private exclusive(callback: () => Promise<boolean>): Promise<boolean> {
    if (!this.locks) throw new Error("Dreaming requires cross-tab storage locking.");
    return withBrowserDreamingWrites(callback, this.locks);
  }

  async insert(run: DreamingRun): Promise<boolean> {
    return this.exclusive(async () => {
      if (this.storage.getItem(dreamingRunStorageKey(run.id)) !== null || !await this.checkSources(run)) return false;
      return this.save(run);
    });
  }

  async replace(run: DreamingRun, expectedRevision: number): Promise<boolean> {
    return this.exclusive(async () => {
      const stored = await this.read(run.scope, run.id);
      if (!stored?.integrity) return false;
      const current = stored.run;
      if (current.revision !== expectedRevision || run.revision !== expectedRevision + 1
        || current.snapshotSha256 !== run.snapshotSha256) return false;
      assertDreamingAttemptTransition(current.attempts, run.attempts);
      return this.save({ ...run, snapshot: current.snapshot, createdAt: current.createdAt });
    });
  }
}
