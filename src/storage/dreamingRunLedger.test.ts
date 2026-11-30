import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { DreamingAttemptKey, DreamingSnapshot } from "../dreaming/run";
import type { DreamingRunStore } from "./contracts/dreamingRepository";
import { BrowserDreamingRunStore } from "./browser/dreamingRunStore";
import { SqliteDreamingRunStore } from "./sqlite/dreamingRunStore";
import { DreamingRuns } from "./dreamingRuns";
import { operationForWriteQuery } from "./databaseWriteOperations";

const scope = { profileId: "p", viewerId: "v" };
const snapshot: DreamingSnapshot = {
  version: 1, language: "pl", modelRoute: "provider:m",
  sources: [{ sessionId: "s", eventId: "e", text: "original review" }],
  fieldGuideVersionId: "guide", viewerNotesVersionId: null,
};
const slot0 = { operation: "review", turn: 0, slot: 0 } as const;
const slot1 = { ...slot0, slot: 1 } as const;
const baseTime = Date.UTC(2026, 10, 30);

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

function attachSqlite(database: DatabaseSync) {
  function bind(values: unknown[]) {
    return Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value as SQLInputValue]));
  }

  return new SqliteDreamingRunStore({
    select: async <T>(query: string, values: unknown[]) => database.prepare(query).all(bind(values)) as T,
    write: async (query, values) => {
      expect(operationForWriteQuery(query)).toMatch(/^dreaming_(insert|update)_run$/);
      return { rowsAffected: Number(database.prepare(query).run(bind(values)).changes) };
    },
  });
}

function sqlite() {
  const directory = mkdtempSync(join(tmpdir(), "rvh-dreaming-"));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "app.sqlite");
  const source = new DatabaseSync(path);
  cleanup.push(() => source.close());
  const migrations = "src-tauri/migrations";
  const files = readdirSync(migrations).filter(file => file.endsWith(".sql")).sort();
  const ledger = files.find(file => file.startsWith("041_"))!;
  source.exec("PRAGMA foreign_keys=ON; BEGIN");
  for (const file of files.filter(file => file < ledger)) source.exec(readFileSync(join(migrations, file), "utf8"));
  source.exec("COMMIT");
  source.exec(`
    INSERT INTO profiles(id,display_name,created_at,updated_at) VALUES('p','Profile','t','t');
    INSERT INTO workspaces(id,profile_id,name,kind,created_at,updated_at,last_opened_at)
      VALUES('w','p','Workspace','rv','t','t','t');
    INSERT INTO ai_identities(id,profile_id,credential_fingerprint,credential_display,provider_config_id,provider,
      model_id,model_route,model_display_name,role,first_used_at,last_used_at,created_at,updated_at)
      VALUES('v','p','fp','hint','pc','custom_openai','m','provider:m','Model','viewer','t','t','t','t');
    INSERT INTO rv_sessions(id,workspace_id,profile_id,session_code,state,run_type,created_at,updated_at,completed_at)
      VALUES('s','w','p','S','AwaitingReveal','automatic','t','t',NULL);
    INSERT INTO session_events(id,session_id,sequence_number,event_type,role,content,created_at)
      VALUES('e','s',1,'POST_REVEAL_ASSISTANT','assistant','original review','t');
    INSERT INTO reveals(id,session_id,reveal_source,reveal_hash,accepted_at)
      VALUES('r','s','automatic_target','hash','t');
    UPDATE rv_sessions SET state='Completed', completed_at='t' WHERE id='s';
    INSERT INTO session_snapshots(id,session_id,snapshot_json,snapshot_hash,created_at)
      VALUES('f','s','{"sessionId":"s","profileId":"p","workspaceId":"w","sessionLanguage":"pl","modelRoute":"provider:m","viewerNotes":{"aiIdentityId":"v"}}','hash','t');
  `);
  source.exec(readFileSync(join(migrations, ledger), "utf8"));
  const reopen = () => {
    const db = new DatabaseSync(path);
    cleanup.push(() => db.close());
    return attachSqlite(db);
  };
  return { source, reopen, path };
}

function browser(): { reopen: () => DreamingRunStore } {
  const values = new Map<string, string>();
  let queue = Promise.resolve();
  const locks = {
    request<T>(_name: string, _options: LockOptions, operation: (lock: object) => Promise<T>) {
      const result = queue.then(() => operation({}));
      queue = result.then(() => undefined, () => undefined);
      return result;
    },
  } as unknown as LockManager;
  const storage = {
    get length() { return values.size; },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  return { reopen: () => new BrowserDreamingRunStore(storage, async () => true, locks) };
}

describe.each([["SQLite", sqlite], ["Browser store with serialized Web Locks", browser]] as const)("%s Dreaming ledger", (_name, setup) => {
  it("reopens a reservation after STOP and fences the old writer", async () => {
    const { reopen } = setup();
    const first = new DreamingRuns(reopen(), () => baseTime);
    await first.create(scope, "run", snapshot);
    const lease = await first.claim(scope, "run", "a");
    await first.reserve(scope, "run", lease, slot0);
    await first.stop(scope, "run", lease);

    const second = new DreamingRuns(reopen(), () => baseTime);
    const resumed = await second.claim(scope, "run", "b");
    expect(resumed.epoch).toBeGreaterThan(lease.epoch);
    await expect(second.reserve(scope, "run", resumed, slot1)).rejects.toThrow("uncertain");
    await expect(first.record(scope, "run", lease, slot0, { kind: "finished", text: "late" })).rejects.toThrow("lease");
    await second.resolveUnknown(scope, "run", resumed, slot0);
    await second.reserve(scope, "run", resumed, slot1);
    await second.record(scope, "run", resumed, slot1, { kind: "finished", text: "new" });
    await second.stop(scope, "run", resumed);

    const third = new DreamingRuns(reopen(), () => baseTime);
    expect((await third.get(scope, "run"))?.attempts.map(attempt => attempt.outcome)).toEqual([
      { kind: "resolved_unknown" }, { kind: "finished", text: "new" },
    ]);
    await third.cancel(scope, "run");
    await expect(third.claim(scope, "run", "c")).rejects.toThrow("unavailable");
    expect(await third.get({ ...scope, profileId: "elsewhere" }, "run")).toBeNull();
    expect((await third.list(scope)).map(run => run.id)).toEqual(["run"]);
    expect(await third.list({ ...scope, viewerId: "elsewhere" })).toEqual([]);
  });

  it("allows one competing lease claim and refuses timed-out writers", async () => {
    const { reopen } = setup();
    let now = baseTime;
    const a = new DreamingRuns(reopen(), () => now), b = new DreamingRuns(reopen(), () => now);
    await a.create(scope, "run", snapshot);
    const claims = await Promise.allSettled([a.claim(scope, "run", "a"), b.claim(scope, "run", "b")]);
    const granted = claims.filter(result => result.status === "fulfilled");
    expect(granted).toHaveLength(1);
    now += 30_001;
    await expect(a.reserve(scope, "run", granted[0].value, slot0)).rejects.toThrow("lease");
    const fresh = await b.claim(scope, "run", "c");
    await b.reserve(scope, "run", fresh, slot0);
    await b.record(scope, "run", fresh, slot0, { kind: "finished", text: "result" });
    await expect(b.reserve(scope, "run", fresh, slot1)).rejects.toThrow("out of order");
    const invalid: DreamingAttemptKey = { ...slot0, turn: 4 };
    await expect(b.reserve(scope, "run", fresh, invalid)).rejects.toThrow("allowance");
  });
});

it("validates source text, protects the frozen snapshot and removes copies on source deletion", async () => {
  const { source, reopen } = sqlite();
  const runs = new DreamingRuns(reopen(), () => baseTime);
  await expect(runs.create(scope, "bad", { ...snapshot, sources: [{ ...snapshot.sources[0], text: "forged" }] }))
    .rejects.toThrow("source mismatch");
  await runs.create(scope, "valid", snapshot);
  expect(() => source.exec("UPDATE dreaming_runs SET snapshot_json = '{}', revision = revision + 1")).toThrow("immutable");
  source.exec("DELETE FROM session_events WHERE id='e'");
  expect(await runs.get(scope, "valid")).toBeNull();
  expect(source.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});

it("restores a SQLite backup with its pending attempt and original evidence", async () => {
  const { source, reopen, path } = sqlite();
  const runs = new DreamingRuns(reopen(), () => baseTime);
  await runs.create(scope, "run", snapshot);
  const lease = await runs.claim(scope, "run", "original");
  await runs.reserve(scope, "run", lease, slot0);
  const restoredPath = `${path}.backup`;
  await backup(source, restoredPath);
  const restored = new DatabaseSync(restoredPath);
  cleanup.push(() => restored.close());
  const recovered = new DreamingRuns(attachSqlite(restored), () => baseTime + 31_000);
  const recoveredLease = await recovered.claim(scope, "run", "restored");
  expect((await recovered.get(scope, "run"))?.snapshot).toEqual(snapshot);
  await expect(recovered.reserve(scope, "run", recoveredLease, slot1)).rejects.toThrow("uncertain");
});
