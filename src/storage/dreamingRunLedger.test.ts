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
const contractSha256 = "a".repeat(64);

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
  for (const file of files.filter(file => file >= ledger)) source.exec(readFileSync(join(migrations, file), "utf8"));
  const reopen = () => {
    const db = new DatabaseSync(path);
    cleanup.push(() => db.close());
    return attachSqlite(db);
  };
  return { source, reopen, path };
}

function browser() {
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
  let allowed = true;
  return {
    reopen: () => new BrowserDreamingRunStore(storage, async () => true, locks, () => allowed),
    values,
    disable: () => { allowed = false; },
  };
}

describe.each([["SQLite", sqlite], ["Browser store with serialized Web Locks", browser]] as const)("%s Dreaming ledger", (_name, setup) => {
  it("reopens a reservation after STOP and fences the old writer", async () => {
    const { reopen } = setup();
    const first = new DreamingRuns(reopen(), () => baseTime);
    await first.create(scope, "run", snapshot);
    const lease = await first.claim(scope, "run", "a");
    await first.reserve(scope, "run", lease, slot0, contractSha256);
    await first.stop(scope, "run", lease);

    const second = new DreamingRuns(reopen(), () => baseTime);
    const resumed = await second.claim(scope, "run", "b");
    expect(resumed.epoch).toBeGreaterThan(lease.epoch);
    await expect(second.reserve(scope, "run", resumed, slot1, contractSha256)).rejects.toThrow("uncertain");
    await expect(first.recordResponse(scope, "run", lease, slot0, { text: "late", contractSha256 })).rejects.toThrow("lease");
    await second.resolveUnknown(scope, "run", resumed, slot0, "Confirmed prior attempt did not finish.");
    await second.reserve(scope, "run", resumed, slot1, contractSha256);
    await second.recordResponse(scope, "run", resumed, slot1, { text: "new", contractSha256 });
    await second.validateResponse(scope, "run", resumed, slot1, { kind: "accepted" });
    await second.stop(scope, "run", resumed);

    const third = new DreamingRuns(reopen(), () => baseTime);
    expect((await third.get(scope, "run"))?.attempts.map(attempt => attempt.outcome)).toEqual([
      { kind: "resolved_unknown", decision: { reason: "Confirmed prior attempt did not finish.", epoch: resumed.epoch, at: new Date(baseTime).toISOString(), prior: "reserved" } },
      { kind: "response_received", receipt: { text: "new", contractSha256 }, validation: { kind: "accepted" } },
    ]);
    await third.cancel(scope, "run");
    await expect(third.claim(scope, "run", "c")).rejects.toThrow("unavailable");
    expect(await third.get({ ...scope, profileId: "elsewhere" }, "run")).toBeNull();
    expect((await third.list(scope)).map(run => run.id)).toEqual(["run"]);
    expect(await third.list({ ...scope, viewerId: "elsewhere" })).toEqual([]);
  });

  it("reopens the exact response before validation and consumes only the remaining repair slot", async () => {
    const { reopen } = setup();
    const first = new DreamingRuns(reopen(), () => baseTime);
    await first.create(scope, "run", snapshot);
    const lease = await first.claim(scope, "run", "a");
    const receipt = { text: "full invalid JSON", contractSha256: "a".repeat(64), responseId: "provider-id", outputTokens: 23 };
    await first.reserve(scope, "run", lease, slot0, receipt.contractSha256);
    await expect(first.recordResponse(scope, "run", lease, slot0, { ...receipt, contractSha256: "b".repeat(64) }))
      .rejects.toThrow("does not match");
    await first.recordResponse(scope, "run", lease, slot0, receipt);
    await first.stop(scope, "run", lease);

    const second = new DreamingRuns(reopen(), () => baseTime);
    const resumed = await second.claim(scope, "run", "b");
    expect((await second.get(scope, "run"))?.attempts[0].outcome).toEqual({ kind: "response_received", receipt });
    await expect(second.reserve(scope, "run", resumed, slot1, contractSha256)).rejects.toThrow("uncertain");
    await second.validateResponse(scope, "run", resumed, slot0, { kind: "rejected", reason: "invalid_json" });
    await second.reserve(scope, "run", resumed, slot1, receipt.contractSha256);
    await second.recordResponse(scope, "run", resumed, slot1, { ...receipt, text: "oversized repaired proposal" });
    await second.validateResponse(scope, "run", resumed, slot1, { kind: "rejected", reason: "capacity" });
    await expect(second.validateResponse(scope, "run", resumed, slot0, { kind: "accepted" })).rejects.toThrow("awaits validation");
    await expect(second.reserve(scope, "run", resumed, slot1, contractSha256)).rejects.toThrow("out of order");
    expect((await second.get(scope, "run"))?.attempts[0].outcome).toEqual({
      kind: "response_received", receipt, validation: { kind: "rejected", reason: "invalid_json" },
    });
  });

  it("recovers a committed receipt after losing the write acknowledgement", async () => {
    const { reopen } = setup();
    const store = reopen();
    const original = new DreamingRuns(store, () => baseTime);
    await original.create(scope, "run", snapshot);
    const lease = await original.claim(scope, "run", "a");
    await original.reserve(scope, "run", lease, slot0, contractSha256);
    const interrupted = new DreamingRuns({
      get: store.get.bind(store), listIds: store.listIds.bind(store), insert: store.insert.bind(store),
      replace: async (run, revision) => {
        expect(await store.replace(run, revision)).toBe(true);
        throw new Error("Acknowledgement lost");
      },
    }, () => baseTime);
    await expect(interrupted.recordResponse(scope, "run", lease, slot0, { text: "result", contractSha256 }))
      .rejects.toThrow("Acknowledgement lost");

    const resumed = new DreamingRuns(reopen(), () => baseTime + 31_000);
    const nextLease = await resumed.claim(scope, "run", "b");
    await expect(resumed.reserve(scope, "run", nextLease, slot0, contractSha256)).rejects.toThrow("uncertain");
    await resumed.validateResponse(scope, "run", nextLease, slot0, { kind: "accepted" });
    expect((await resumed.get(scope, "run"))?.attempts).toHaveLength(1);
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
    await expect(a.reserve(scope, "run", granted[0].value, slot0, contractSha256)).rejects.toThrow("lease");
    const fresh = await b.claim(scope, "run", "c");
    await b.reserve(scope, "run", fresh, slot0, contractSha256);
    await b.recordResponse(scope, "run", fresh, slot0, { text: "result", contractSha256 });
    await b.validateResponse(scope, "run", fresh, slot0, { kind: "accepted" });
    await expect(b.reserve(scope, "run", fresh, slot1, contractSha256)).rejects.toThrow("out of order");
    const invalid: DreamingAttemptKey = { ...slot0, turn: 4 };
    await expect(b.reserve(scope, "run", fresh, invalid, contractSha256)).rejects.toThrow("allowance");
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
  await runs.reserve(scope, "run", lease, slot0, contractSha256);
  const restoredPath = `${path}.backup`;
  await backup(source, restoredPath);
  const restored = new DatabaseSync(restoredPath);
  cleanup.push(() => restored.close());
  const recovered = new DreamingRuns(attachSqlite(restored), () => baseTime + 31_000);
  const recoveredLease = await recovered.claim(scope, "run", "restored");
  expect((await recovered.get(scope, "run"))?.snapshot).toEqual(snapshot);
  await expect(recovered.reserve(scope, "run", recoveredLease, slot1, contractSha256)).rejects.toThrow("uncertain");
});

it.each([
  "UPDATE ai_identities SET model_route='different' WHERE id='v'",
  "UPDATE ai_identities SET role='judge' WHERE id='v'",
  "UPDATE profiles SET archived_at='now' WHERE id='p'",
  "INSERT INTO profiles(id,display_name,created_at,updated_at) VALUES('other','Other','t','t'); UPDATE ai_identities SET profile_id='other' WHERE id='v'",
])("preserves scoped SQLite history while denying stale execution: %s", async (change) => {
  const { source, reopen } = sqlite();
  const runs = new DreamingRuns(reopen(), () => baseTime);
  await runs.create(scope, "run", snapshot);
  const lease = await runs.claim(scope, "run", "a");
  source.exec(change);
  expect(await runs.get(scope, "run")).toMatchObject({ id: "run" });
  await expect(runs.renew(scope, "run", lease)).rejects.toThrow();
  await expect(runs.reserve(scope, "run", lease, slot0, contractSha256)).rejects.toThrow();
  expect((await runs.get(scope, "run"))?.attempts).toEqual([]);
});

it("protects persisted SQLite reservations and final outcomes from replacement", async () => {
  const { source, reopen } = sqlite();
  const runs = new DreamingRuns(reopen(), () => baseTime);
  await runs.create(scope, "run", snapshot);
  const lease = await runs.claim(scope, "run", "a");
  await runs.reserve(scope, "run", lease, slot0, contractSha256);
  expect(() => source.exec("UPDATE dreaming_runs SET revision = revision + 1, progress_json = json_set(progress_json, '$.attempts', json('[]'))"))
    .toThrow("append-only");
  await runs.recordResponse(scope, "run", lease, slot0, { text: "original", contractSha256 });
  await runs.validateResponse(scope, "run", lease, slot0, { kind: "accepted" });
  expect(() => source.exec("UPDATE dreaming_runs SET revision = revision + 1, progress_json = json_set(progress_json, '$.attempts[0].outcome.receipt.text', 'replacement')"))
    .toThrow("cannot be replaced");
});

it("retains Browser history when execution is no longer authorized and rejects corrupted reservations", async () => {
  const { reopen, disable, values } = browser();
  const runs = new DreamingRuns(reopen(), () => baseTime);
  await runs.create(scope, "run", snapshot);
  const lease = await runs.claim(scope, "run", "a");
  await runs.reserve(scope, "run", lease, slot0, contractSha256);
  disable();
  expect(await runs.get(scope, "run")).toMatchObject({ id: "run" });
  await expect(runs.renew(scope, "run", lease)).rejects.toThrow();
  const [key, raw] = [...values][0];
  values.set(key, JSON.stringify({ ...JSON.parse(raw), attempts: [] }));
  await expect(runs.get(scope, "run")).rejects.toThrow("integrity");
});

it.each([
  { slot: 1, outcome: { kind: "failed", reason: "output_limit" } },
  { slot: 0, outcome: { kind: "finished", text: "" } },
  { slot: 0, outcome: { kind: "failed", reason: "invented" } },
])("rejects malformed or incomplete historical attempts", async (malformed) => {
  const { reopen, values } = browser();
  const runs = new DreamingRuns(reopen(), () => baseTime);
  await runs.create(scope, "run", snapshot);
  const [key, raw] = [...values][0];
  const { integrity: _integrity, ...legacy } = JSON.parse(raw);
  values.set(key, JSON.stringify({
    ...legacy, ownerEpoch: 1, attempts: [{ ...slot0, ownerEpoch: 1, ...malformed }],
  }));
  await expect(runs.get(scope, "run")).rejects.toThrow();
});
