import { sha256Text } from "../application/sha256";
import { fieldPerceptionLexicon } from "../aiCenter/fieldLexicon";
import { executeDreamingMemory } from "../dreaming/memoryExecution";
import { executeDreamingReview } from "../dreaming/reviewExecution";
import { inspectDreamingRun } from "../dreaming/history";
import { dreamingExport } from "../exports/dreaming";
import type { DreamingPreparation } from "../dreaming/preparationContract";
import { resolveGenerationSettings } from "../providers/capabilities";
import { learningObjectOutputAllowance } from "../providers/operationResourceProfiles";
import type { ProviderChatAttempt } from "../providers/requestExecutor";
import { resolveProviderTimeoutPolicy } from "../providers/streamingPolicy";
import type { ModelCapabilities } from "../providers/types";
import type { AppRepository } from "./repository";
import { SqliteDreamingMemoryStore } from "./sqlite/dreamingMemoryStore";
import { BrowserDreamingMemoryStore } from "./browser/dreamingMemoryStore";
import { AtomicDreamingMemoryStorage } from "./browser/dreamingMemoryStorage";
import { BrowserFieldGuideRepository } from "./browser/fieldGuideRepository";
import { BrowserAiCenterRepository } from "./browser/aiCenterRepository";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DreamingAttemptKey, DreamingSnapshot } from "../dreaming/run";
import { BrowserDreamingRunStore } from "./browser/dreamingRunStore";
import { SqliteDreamingRunStore } from "./sqlite/dreamingRunStore";
import { DreamingRuns } from "./dreamingRuns";
import { DREAMING_SETTLEMENT_SQL, normalizeWriteSql, operationForWriteQuery } from "./databaseWriteOperations";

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
const persistedExecutionTimeoutMs = 15_000;

const migrationDirectory = "src-tauri/migrations";
const migrations = readdirSync(migrationDirectory).filter(file => file.endsWith(".sql")).sort()
  .map(file => ({ file, sql: readFileSync(join(migrationDirectory, file), "utf8") }));
const ledgerMigration = migrations.findIndex(({ file }) => file.startsWith("041_"));

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
  vi.unstubAllGlobals();
});

it("keeps the JavaScript settlement SQL and fixed native write operation equivalent", () => {
  const native = readFileSync("src-tauri/src/database.rs", "utf8")
    .match(/Self::DreamingSettleMemory => r#"([\s\S]*?)"#,/)?.[1];
  expect(native).toBeDefined();
  expect(normalizeWriteSql(native!)).toBe(normalizeWriteSql(DREAMING_SETTLEMENT_SQL));
  expect(operationForWriteQuery(DREAMING_SETTLEMENT_SQL)).toBe("dreaming_settle_memory");
});

it("keeps the SQLite progress update aligned with the named native write", () => {
  const native = readFileSync("src-tauri/src/database.rs", "utf8").match(/Self::DreamingUpdateRun => "([^"]+)",/)?.[1];
  const statement = readFileSync("src/storage/sqlite/dreamingRunStore.ts", "utf8").match(/"(UPDATE dreaming_runs SET revision[^"]+)"/)?.[1];
  expect(native).toBeDefined();
  expect(native).toBe(statement);
  expect(operationForWriteQuery(native!)).toBe("dreaming_update_run");
});


function sqliteIo(database: DatabaseSync) {
  function bind(values: unknown[]) {
    return Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value as SQLInputValue]));
  }

  return {
    select: async <T>(query: string, values: unknown[]) => database.prepare(query).all(bind(values)) as T,
    write: async (query: string, values: unknown[]) => {
      expect(operationForWriteQuery(query)).toMatch(/^dreaming_(?:(?:insert|update)_run|notebook_capacity|settle_memory)$/);
      return { rowsAffected: Number(database.prepare(query).run(bind(values)).changes) };
    },
  };
}

function attachSqlite(database: DatabaseSync) {
  return new SqliteDreamingRunStore(sqliteIo(database));
}

function sqlite(beforeSettlement?: (database: DatabaseSync) => void, beforeV2?: (database: DatabaseSync) => void) {
  const directory = mkdtempSync(join(tmpdir(), "rvh-dreaming-"));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "app.sqlite");
  const source = new DatabaseSync(path);
  cleanup.push(() => source.close());
  if (ledgerMigration < 0) throw new Error("Missing Dreaming ledger migration (041)");
  source.exec("PRAGMA foreign_keys=ON; BEGIN");
  for (const { sql } of migrations.slice(0, ledgerMigration)) source.exec(sql);
  source.exec("COMMIT");
  // Commit fixture data and the Dreaming migrations together to limit disk flushes on CI.
  source.exec("BEGIN");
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
  for (const { file, sql } of migrations.slice(ledgerMigration)) {
    if (file.startsWith("043_")) beforeSettlement?.(source);
    if (file.startsWith("045_")) beforeV2?.(source);
    source.exec(sql);
  }
  source.exec("COMMIT");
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
  let rejectWrite = false;
  let rejectAcknowledgement = false;
  const storage: Storage = {
    get length() { return values.size; },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (rejectWrite) throw new Error("Quota exceeded");
      values.set(key, value);
      if (rejectAcknowledgement) {
        rejectAcknowledgement = false;
        throw new Error("Acknowledgement lost");
      }
    },
    removeItem: key => { values.delete(key); },
    clear: () => { values.clear(); },
  };
  let allowed = true;
  return {
    reopen: () => new BrowserDreamingRunStore(storage, async () => true, locks, () => allowed),
    values, storage, locks,
    failWrite: (value: boolean) => { rejectWrite = value; },
    loseAcknowledgement: () => { rejectAcknowledgement = true; },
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
  }, 20_000);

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

it("accepts a user-closed Revealed session without completed_at and keeps its original state", async () => {
  const { source, reopen } = sqlite();
  source.exec("UPDATE rv_sessions SET state='Revealed',completed_at=NULL WHERE id='s'; INSERT INTO session_events(id,session_id,sequence_number,event_type,role,created_at) VALUES('stop','s',2,'RV_USER_FINISHED','controller','t')");
  const runs = new DreamingRuns(reopen(), () => baseTime);
  await runs.create(scope, "closed", snapshot);
  expect(source.prepare("SELECT state, completed_at FROM rv_sessions WHERE id='s'").get()).toMatchObject({state:"Revealed",completed_at:null});
  await expect(runs.create(scope, "forged", { ...snapshot, sources: [{ ...snapshot.sources[0], text: "forged" }] })).rejects.toThrow("source mismatch");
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

const guideAttempt = { operation: "field_guide", turn: 0, slot: 0 } as const;
const notesAttempt = { operation: "viewer_notes", turn: 0, slot: 0 } as const;
const settlementSnapshot = { ...snapshot, fieldGuideVersionId: null };
const updateGuide = JSON.stringify({ decision: "UPDATE", fieldGuide: "New guide", changeSummary: "learned" });
const keepGuide = JSON.stringify({ decision: "NO_CHANGE", changeSummary: "keep guide" });
const updateNotes = JSON.stringify({ decision: "UPDATE", notes: "New notes", changeSummary: "learned" });

async function accepted(runs: DreamingRuns, id: string, lease: Awaited<ReturnType<DreamingRuns["claim"]>>,
  key: typeof guideAttempt | typeof notesAttempt, text: string) {
  await runs.reserve(scope, id, lease, key, contractSha256);
  await runs.recordResponse(scope, id, lease, key, { text, contractSha256 });
  await runs.validateResponse(scope, id, lease, key, { kind: "accepted" });
}

function sqliteMemory() {
  const { source, path } = sqlite();
  const open = () => {
    const db = new DatabaseSync(path);
    cleanup.push(() => db.close());
    const io = sqliteIo(db);
    return new DreamingRuns(new SqliteDreamingRunStore(io), Date.now, new SqliteDreamingMemoryStore(io));
  };
  return { source, open, insertGuide: async (content: string, hash: string, language = "pl") => {
    const id = `${language}-training-guide`;
    source.prepare("INSERT OR IGNORE INTO field_guide_settings (ai_identity_id, updated_at) VALUES ('v', 't')").run();
    source.prepare(`INSERT INTO field_guide_versions (id, ai_identity_id, language, version_number, content, content_sha256,
      estimated_tokens, estimator_version, capacity_tokens_at_creation, source_snapshot_json, created_at, previous_version_id)
      VALUES (?, 'v', ?, (SELECT COALESCE(MAX(version_number), 0) + 1 FROM field_guide_versions WHERE ai_identity_id = 'v'),
        ?, ?, 1, 'conservative-char-v1', 2048, '{}', 't',
        (SELECT active_version_id FROM field_guide_settings WHERE ai_identity_id = 'v'))`).run(id, language, content, hash);
    source.prepare("UPDATE field_guide_settings SET active_version_id = ? WHERE ai_identity_id = 'v'").run(id);
    return id;
  }, increaseNotesCapacity: async () => {
    source.exec("INSERT INTO ai_note_settings (ai_identity_id, capacity_tokens, updated_at) VALUES ('v', 2048, 't') ON CONFLICT(ai_identity_id) DO UPDATE SET capacity_tokens = 2048");
  } };
}

function browserMemory() {
  const fixture = browser();
  vi.stubGlobal("navigator", { locks: fixture.locks });
  fixture.storage.setItem("rvh.dev.profiles", JSON.stringify([{ id: "p" }]));
  fixture.storage.setItem("rvh.dev.ai_identities", JSON.stringify([{ id: "v", profileId: "p", role: "viewer" }]));
  const atomic = new AtomicDreamingMemoryStorage(fixture.storage);
  const open = () => {
    const store = new BrowserDreamingRunStore(atomic.storage, async () => true, fixture.locks, () => true, atomic);
    return new DreamingRuns(store, Date.now, new BrowserDreamingMemoryStore(atomic, store, () => true));
  };
  return {
    ...fixture, open,
    insertGuide: async (content: string, hash: string, language: "pl" | "en" = "pl") => (await new BrowserFieldGuideRepository({ storage: atomic.storage })
      .createFieldGuideVersion({ aiIdentityId: "v", language, content, contentSha256: hash, estimatedTokens: 1,
        activationSource: "initial_version", sourceSnapshot: { schemaVersion: 1, sourceKind: "factory-baseline", profileId: "p", capturedAt: "t" } })).id,
    increaseNotesCapacity: async () => {
      const repository = new BrowserAiCenterRepository({ storage: atomic.storage });
      await repository.getViewerNoteBundle("v");
      await repository.setViewerNoteCapacity("v", 2048);
    },
    fieldGuide: new BrowserFieldGuideRepository({ storage: atomic.storage }),
    notes: new BrowserAiCenterRepository({ storage: atomic.storage }),
  };
}

async function preparedSnapshot(): Promise<DreamingSnapshot> {
  const sha256 = await sha256Text("");
  return {
    ...settlementSnapshot,
    sources: [{ ...snapshot.sources[0], sha256: await sha256Text(snapshot.sources[0].text) }],
    preparation: {
      version: 1,
      route: { modelId: "m", provider: "custom_openai", providerConfigId: "pc", credentialFingerprint: "fp" },
      memory: {
        fieldGuide: { versionId: null, content: "", sha256, capacityTokens: 2048 },
        viewerNotes: { versionId: null, content: "", sha256, capacityTokens: 1024 },
      },
      lexicon: { content: "", sha256 },
    } as DreamingPreparation,
  };
}

describe.each([["SQLite", sqliteMemory], ["Browser", browserMemory]] as const)("%s Dreaming memory", (_name, setup) => {
  it("persists capacity and rejects stale or cross-profile writes", async () => {
    const fixture = setup();
    expect(await fixture.open().resizeNotebook(scope, 1024, 0)).toEqual({ capacity: 1024, revision: 1, content: "" });
    await expect(fixture.open().resizeNotebook(scope, 512, 0)).rejects.toThrow();
    await expect(fixture.open().resizeNotebook({ ...scope, profileId: "other" }, 512, 1)).rejects.toThrow();
    expect(await fixture.open().resizeNotebook(scope, 512, 1)).toEqual({ capacity: 512, revision: 2, content: "" });
  });

  it.each(["mixed", "third", "exhaust", "resize", "repair", "keep", "partial", "guide conflict", "notes conflict", "notes preflight conflict"] as const)("reopens execution with %s", async scenario => {
    const fixture = setup();
    let changeDuringPreflight = false;
    const modelRoute = "provider:m";
    const provider = "custom_openai";
    const capabilities: ModelCapabilities = {
      source: "provider", contextTokens: 200_000, maxOutputTokens: 60_000, inputModalities: ["text"],
      outputModalities: ["text"], supportsVision: false, supportsStreaming: false,
      reasoning: { supported: false, efforts: [], confidence: "unknown" }, temperature: { supported: false, confidence: "unknown" },
      supportedParameters: ["max_tokens"], capturedAt: "t",
    };
    const config = { id: "pc", provider, credentialId: "credential", credentialFingerprint: "fp", enabled: true };
    const model = { provider, providerConfigId: config.id, modelId: "m", route: modelRoute, capabilities };
    const identity = { id: "v", profileId: "p", role: "viewer", routeStatus: "available", provider, providerConfigId: "pc",
      credentialFingerprint: "fp", modelId: "m", modelRoute };
    const prepared = await preparedSnapshot();
    const repository = (store: DreamingRuns) => ({
      dreaming: store,
      listProfiles: async () => [{ id: "p" }],
      listProviderConfigs: async () => {
        if (changeDuringPreflight) {
          changeDuringPreflight = false;
          await fixture.increaseNotesCapacity();
        }
        return [config];
      },
      listProviderModels: async () => [model],
      listAiIdentities: async () => [identity],
      listFieldGuideVersions: async (id: string) => {
        if ("fieldGuide" in fixture) return fixture.fieldGuide.listFieldGuideVersions(id);
        return fixture.source.prepare(`SELECT id, content, content_sha256, source_snapshot_json
          FROM field_guide_versions WHERE ai_identity_id = ?`).all(id).map(row => ({
          id: row.id, content: row.content, contentSha256: row.content_sha256,
          sourceSnapshot: JSON.parse(String(row.source_snapshot_json)),
        }));
      },
    } as unknown as AppRepository);
    const operations = ["review", "field_guide", "viewer_notes"] as const;
    const budgets = operations.flatMap(operation => ([0, 1] as const).map(slot => {
      const maxOutputTokens = operation === "review" ? (slot === 0 ? 32768 : 49152)
        : learningObjectOutputAllowance(operation === "field_guide" ? 2048 : 1024, slot, "training_reveal");
      return { operation, slot, requestedOutputTokens: maxOutputTokens, effectiveOutputTokens: maxOutputTokens,
        inputTokens: 50_000, requiredContext: 150_000, verified: true, settings: resolveGenerationSettings(capabilities, { maxOutputTokens }),
        timeout: resolveProviderTimeoutPolicy("analytical", 120_000) };
    }));
    prepared.preparation = {
      ...prepared.preparation!,
      route: { ...prepared.preparation!.route, credentialId: config.credentialId, normalizedBaseUrl: null,
        capabilities, streamingMode: "non_streaming", customOutputTokenField: null },
      lexicon: { ...fieldPerceptionLexicon("pl"), mode: "concepts" },
      resources: { reviewProtocol: 1, lexiconIndexVersion: 1, timeoutMs: 120_000, fullSessionRead: false,
        maxReviewTurns: 4, maxDispatches: 12, maxReviewResultTokens: 2048, slotsPerOperation: 2,
        sourceBatches: [["s"]], controllerInstruction: "Review → Field Guide → Viewer Notes", budgets },
    };
    const store = fixture.open();
    const mixed = scenario === "mixed";
    const compression = mixed || scenario === "third" || scenario === "exhaust";
    const withBook = compression || scenario === "resize" || scenario === "repair" || scenario === "keep";
    if (withBook) {
      prepared.preparation.lexicon.mode = "full";
      prepared.preparation.notebook = { revision: 0, content: "", capacity: 512 };
      Object.assign(prepared.preparation.resources, { promptVersion: 2, maxDispatches: 13 });
    }
    if (scenario === "resize") prepared.preparation.notebook = await store.resizeNotebook(scope, 1024, 0);
    if (compression) Object.assign(prepared.preparation.resources, { maxDispatches: 15, finalCompression: true });
    if (mixed) prepared.preparation.resources.shortSources = true;
    const runId = "execution";
    await store.create(scope, runId, prepared);
    const oversize = "High and low contours. ".repeat(310);
    const guide = "Exact learned Field Guide.\n";
    const response = (content: string) => ({
      content, finishReason: "stop", usage: {},
      responseEvidence: { version: 1 as const, transportOutcome: "response_finished" as const, boundary: "body_read" as const },
    });
    const update = (fieldGuide: string) => response("```json\n" + JSON.stringify({
      decision: "UPDATE", fieldGuide, changeSummary: "Hypothesis grounded in the review.", sourceIds: [mixed ? "S01" : "s"],
    }) + "\n```");
    if (withBook) {
      if (scenario === "repair") await store.create(scope, "stale", prepared);
      if (compression) {
        const notes = (text: string) => {
          const json = JSON.stringify({ decision: "UPDATE", notes: text, changeSummary: "retain", sourceIds: [mixed ? "S99" : "s"] });
          return response(mixed ? json.slice(0, -1) + "\\n}" : json);
        };
        const attempt = vi.fn<ProviderChatAttempt>()
          .mockResolvedValueOnce(response(JSON.stringify({ version: 1, action: "DONE", summary: "shared-review", sourceIds: [mixed ? "S01" : "s"], hypotheses: "personal-book" })))
          .mockResolvedValueOnce(update(oversize)).mockResolvedValueOnce(update(oversize + "second-FG"))
          .mockResolvedValueOnce(response(JSON.stringify({ fieldGuide: scenario !== "exhaust" ? guide : oversize })))
          .mockResolvedValueOnce(notes(oversize)).mockResolvedValueOnce(notes(oversize + "second-VN"))
          .mockResolvedValueOnce(response(mixed ? JSON.stringify({ decision: "UPDATE", notes: "Keep concrete details.", changeSummary: "retain", sourceIds: ["S01"] }).slice(0, -1) : scenario !== "exhaust" ? JSON.stringify({ notes: "Keep concrete details." }) : "{"));
        const input = { repository: repository(store), scope, runId, attempt };
        await executeDreamingReview(input);
        const controller = new AbortController();
        await expect(executeDreamingMemory({ ...input, signal: controller.signal, onMemoryProgress: () => {
          if (attempt.mock.calls.length === 4) controller.abort();
        } })).rejects.toThrow();
        const resumed = { ...input, repository: repository(fixture.open()) };
        expect((await executeDreamingMemory(resumed)).state).toBe(scenario !== "exhaust" ? "complete" : "failed");
        expect(attempt).toHaveBeenCalledTimes(7);
        const saved = (await fixture.open().get(scope, runId))!;
        expect(saved.attempts.map(a => a.slot)).toEqual([0, 0, 1, 2, 0, 1, 2]);
        for (const index of [3, 6]) {
          const payload = JSON.stringify(attempt.mock.calls[index][0].messages);
          expect(payload).toContain(index === 3 ? "second-FG" : "second-VN");
          expect(payload).not.toContain("shared-review");
          expect(payload).not.toContain("personal-book");
          expect(payload).not.toContain(prepared.preparation!.lexicon.content.slice(0, 60));
          if (mixed && index === 6) {
            expect(payload).toContain("S99");
            expect(payload).toContain("S01");
            expect(payload).toContain("1024");
            expect(payload).toContain("sourceIds");
            expect(JSON.stringify(attempt.mock.calls[5][0].messages)).toContain("S99");
          } else expect(payload).not.toContain("sourceIds");
        }
        expect((await executeDreamingMemory(resumed)).state).toBe(scenario !== "exhaust" ? "complete" : "failed");
        expect(attempt).toHaveBeenCalledTimes(7);
        return;
      }
      if (scenario === "resize") {
        const content = "x".repeat(2373);
        const attempt = vi.fn<ProviderChatAttempt>().mockResolvedValueOnce(response(JSON.stringify({
          version: 1, action: "DONE", summary: "shared", sourceIds: ["s"], hypotheses: content,
        })));
        await executeDreamingReview({ repository: repository(store), scope, runId, attempt });
        expect(attempt).toHaveBeenCalledTimes(1);
        const saved = await fixture.open().notebook(scope);
        expect(saved).toMatchObject({ content, capacity: 1024, revision: 2 });
        await store.resizeNotebook(scope, 512, 2);
        expect(await fixture.open().notebook(scope)).toEqual({ ...saved, capacity: 512, revision: 3 });
        expect((await store.get(scope, runId))?.notebookResult?.document).toEqual(saved);
        return;
      }
      const proposed = "private-note ".repeat(800);
      const corrected = " .  🪶\n ";
      const attempt = vi.fn<ProviderChatAttempt>()
        .mockResolvedValueOnce(response(JSON.stringify({ version: 1, action: "DONE", summary: "shared", sourceIds: ["s"], hypotheses: proposed })))
        .mockResolvedValueOnce(response(JSON.stringify({ hypotheses: scenario === "repair" ? corrected : proposed })))
        .mockResolvedValueOnce(update(guide))
        .mockResolvedValueOnce(response(JSON.stringify({ decision: "UPDATE", notes: "Follow the contours of the target.", changeSummary: "Preserve contours", sourceIds: ["s"] })));
      const input = { repository: repository(store), scope, runId, attempt };
      const controller = new AbortController();
      await expect(executeDreamingReview({ ...input, signal: controller.signal, onProgress: progress => {
        if (progress.unvalidated?.operation === "hypotheses_repair") controller.abort();
      } })).rejects.toThrow();
      expect(attempt).toHaveBeenCalledTimes(2);
      const resumed = { ...input, repository: repository(fixture.open()) };
      expect((await executeDreamingReview(resumed)).state).toBe("done");
      expect(attempt).toHaveBeenCalledTimes(2);
      const request = JSON.stringify(attempt.mock.calls[1][0].messages);
      expect(request).toContain("private-note");
      expect(request).not.toContain("shared");
      expect(request).not.toContain("512");
      expect(request).toContain("350");
      const content = scenario === "repair" ? corrected : "";
      expect((await fixture.open().notebook(scope)).content).toBe(content);
      if (scenario === "repair") {
        const late = vi.fn<ProviderChatAttempt>().mockResolvedValueOnce(response(JSON.stringify({
          version: 1, action: "DONE", summary: "late", sourceIds: ["s"], hypotheses: "overwrite",
        })));
        expect((await executeDreamingReview({ ...resumed, runId: "stale", attempt: late })).state).toBe("done");
        expect((await fixture.open().get(scope, "stale"))?.notebookResult?.status).toBe("conflict");
        const savedBook = await fixture.open().notebook(scope);
        expect(savedBook.content).toBe(corrected);
        await fixture.open().resizeNotebook(scope, 1024, savedBook.revision);
        await fixture.open().resizeNotebook(scope, 512, savedBook.revision + 1);
        expect(await fixture.open().notebook(scope)).toEqual({ ...savedBook, revision: savedBook.revision + 2 });
      }
      expect((await executeDreamingMemory(resumed)).state).toBe("complete");
      expect(attempt).toHaveBeenCalledTimes(4);
      for (const [call] of attempt.mock.calls.slice(2)) {
        const payload = JSON.stringify(call.messages);
        expect(payload).not.toContain("private-note");
        expect(payload).not.toContain("🪶");
        expect(payload).toContain("shared");
      }
      const exported = JSON.parse((await dreamingExport(resumed)).content);
      expect(exported.notebook).toMatchObject({ correctionCalls: 1, result: {
        status: scenario === "repair" ? "saved" : "repair_failed", document: { content },
      } });
      return;
    }
    const attempt = vi.fn<ProviderChatAttempt>()
      .mockResolvedValueOnce(response(JSON.stringify({ version: 1, action: "DONE", summary: "Review hypothesis", sourceIds: ["s"] })))
      .mockResolvedValueOnce(update(oversize))
      .mockResolvedValueOnce(update(guide))
      .mockResolvedValueOnce(response("{"))
      .mockResolvedValueOnce(response("{"));
    const input = { repository: repository(store), scope, runId, attempt };
    await expect(executeDreamingMemory(input)).rejects.toThrow("accepted review");
    expect(attempt).not.toHaveBeenCalled();
    expect((await executeDreamingReview(input)).state).toBe("done");
    const checkConflict = async (stage: "field_guide" | "viewer_notes", changes: unknown[], calls: number) => {
      const result = await executeDreamingMemory(input);
      expect(result).toMatchObject({ state: "conflict", stage, conflict: { stage, changes } });
      expect(attempt).toHaveBeenCalledTimes(calls);
      const storeAfterRestart = fixture.open();
      const run = (await storeAfterRestart.get(scope, runId))!;
      expect(run.attempts).toHaveLength(calls);
      const resumed = { ...input, repository: repository(storeAfterRestart) };
      expect(await inspectDreamingRun(resumed, run)).toMatchObject({ state: "conflict", canCancel: true });
      expect(await executeDreamingMemory(resumed)).toEqual(result);
      expect(attempt).toHaveBeenCalledTimes(calls);
      await expect(storeAfterRestart.claim(scope, runId, "another-window")).rejects.toThrow("unavailable");
      const exported = JSON.parse((await dreamingExport(resumed)).content);
      expect(exported.memory).toEqual(result);
      expect(exported.snapshot.preparation.route).not.toHaveProperty("credentialId");
      expect(exported.snapshot.preparation.route).not.toHaveProperty("credentialFingerprint");
      expect(exported.snapshot.preparation.route).not.toHaveProperty("providerConfigId");
      expect(exported).not.toHaveProperty("owner");
      await storeAfterRestart.cancel(scope, runId, run.revision);
      expect(await fixture.open().get(scope, runId)).toMatchObject({ phase: "cancelled", memoryConflict: result.conflict });
      return result;
    };
    if (scenario === "guide conflict") {
      const text = "Guide changed by Training.";
      const observed = await fixture.insertGuide(text, await sha256Text(text), "en");
      const result = await checkConflict("field_guide", [{ field: "guideId", expected: null, observed }], 1);
      expect(result.results).toEqual({});
      expect(await store.getMemorySettlement(scope, runId, "field_guide")).toBeNull();
      return;
    }
    const controller = new AbortController();
    await expect(executeDreamingMemory({
      ...input, signal: controller.signal, onMemoryProgress: progress => {
        if (progress.stage === "viewer_notes") controller.abort();
      },
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(attempt).toHaveBeenCalledTimes(3);
    const settledGuide = await store.getMemorySettlement(scope, runId, "field_guide");
    if (scenario === "notes conflict") {
      const text = "Guide replaced after settlement.";
      const observed = await fixture.insertGuide(text, await sha256Text(text), "en");
      const result = await checkConflict("viewer_notes", [{ field: "guideId", expected: settledGuide!.versionId, observed }], 3);
      expect(result.results.field_guide).toEqual(settledGuide);
      expect(await store.getMemorySettlement(scope, runId, "viewer_notes")).toBeNull();
      return;
    }
    if (scenario === "notes preflight conflict") {
      changeDuringPreflight = true;
      const result = await checkConflict("viewer_notes", [{ field: "notesCapacity", expected: 1024, observed: 2048 }], 3);
      expect(result.results.field_guide).toEqual(settledGuide);
      return;
    }
    const reopened = repository(fixture.open());
    const result = await executeDreamingMemory({ ...input, repository: reopened });
    expect(result).toMatchObject({ state: "partial", results: {
      field_guide: { status: "updated" }, viewer_notes: { status: "preserved", versionId: null },
    } });
    expect(attempt.mock.calls.map(([request]) => request.settings.effective.maxOutputTokens))
      .toEqual([32768, ...budgets.slice(2).map(budget => budget.requestedOutputTokens)]);
    const prompt = (call: number) => attempt.mock.calls[call][0].messages[1].content;
    expect(prompt(2)).toContain(oversize);
    expect(prompt(2)).toContain("1843");
    const notesData = JSON.parse(prompt(3).split("INPUT DATA (JSON):\n")[1]);
    expect(notesData.settledFieldGuide).toMatchObject({
      content: guide, sha256: await sha256Text(guide), versionId: result.results.field_guide?.versionId,
    });
    const noDispatch = vi.fn<ProviderChatAttempt>();
    await expect(executeDreamingMemory({ ...input, repository: reopened, attempt: noDispatch })).resolves.toEqual(result);
    expect(noDispatch).not.toHaveBeenCalled();
  }, persistedExecutionTimeoutMs);

  it("rejects stale memory and reopens the exact saved snapshot", async () => {
    const { open } = setup();
    const runs = open();
    const snapshot = await preparedSnapshot();
    const stale = structuredClone(snapshot);
    stale.preparation!.memory.fieldGuide.capacityTokens = 4096;
    await expect(runs.create(scope, "stale", stale)).rejects.toThrow();
    expect(await open().get(scope, "stale")).toBeNull();
    await runs.create(scope, "prepared", snapshot);
    expect(await open().get(scope, "prepared")).toMatchObject({ phase: "paused", attempts: [], snapshot });
  });

  it.each([false, true])("checks actual Guide text at insert (different hash: %s)", async differentHash => {
    const { open, insertGuide } = setup();
    const actualText = "text at commit";
    const preflightText = "text inspected by operator";
    const preflightHash = await sha256Text(preflightText);
    const actualHash = await sha256Text(actualText);
    const versionId = await insertGuide(actualText, differentHash ? actualHash : preflightHash, "en");
    const snapshot = await preparedSnapshot();
    snapshot.fieldGuideVersionId = versionId;
    Object.assign(snapshot.preparation!.memory.fieldGuide, { versionId, content: preflightText, sha256: preflightHash });
    await expect(open().create(scope, "stale", snapshot))
      .rejects.toThrow();
    expect(await open().get(scope, "stale")).toBeNull();
    if (differentHash) {
      Object.assign(snapshot.preparation!.memory.fieldGuide, { content: actualText, sha256: actualHash });
      expect((await open().create(scope, "fresh", snapshot)).id).toBe("fresh");
    }
  });

  it("records a conflict when capacity changes after the prepared run was saved", async () => {
    const { open, increaseNotesCapacity } = setup();
    const runs = open();
    await runs.create(scope, "prepared", await preparedSnapshot());
    const lease = await runs.claim(scope, "prepared", "owner");
    await accepted(runs, "prepared", lease, guideAttempt, updateGuide);
    await runs.settleMemory(scope, "prepared", lease, "field_guide");
    await accepted(runs, "prepared", lease, notesAttempt, updateNotes);
    await increaseNotesCapacity();
    expect(await runs.settleMemory(scope, "prepared", lease, "viewer_notes")).toEqual({ status: "conflict", versionId: null });
    expect((await open().get(scope, "prepared"))?.attempts.map(item => item.slot)).toEqual([0, 0]);
  });

  it("publishes each stage once, preserves exact dependency and replays its committed result", async () => {
    const { open } = setup();
    const runs = open();
    await runs.create(scope, "memory", settlementSnapshot);
    const lease = await runs.claim(scope, "memory", "owner");
    await accepted(runs, "memory", lease, guideAttempt, updateGuide);
    const [guide, replayed] = await Promise.all([
      runs.settleMemory(scope, "memory", lease, "field_guide"),
      open().settleMemory(scope, "memory", lease, "field_guide"),
    ]);
    expect(guide).toEqual({ status: "updated", versionId: expect.any(String) });
    expect(replayed).toEqual(guide);
    await accepted(runs, "memory", lease, notesAttempt, "```\n" + updateNotes + "\n```");
    const notes = await runs.settleMemory(scope, "memory", lease, "viewer_notes");
    expect(notes).toEqual({ status: "updated", versionId: expect.any(String) });
    expect(await open().settleMemory(scope, "memory", lease, "viewer_notes")).toEqual(notes);
  });

  it("settles byte-identical proposals against the expected bases without replacing either version", async () => {
    const { open } = setup();
    const runs = open();
    await runs.create(scope, "original", settlementSnapshot);
    const first = await runs.claim(scope, "original", "owner");
    await accepted(runs, "original", first, guideAttempt, updateGuide);
    const guide = await runs.settleMemory(scope, "original", first, "field_guide");
    await accepted(runs, "original", first, notesAttempt, updateNotes);
    const notes = await runs.settleMemory(scope, "original", first, "viewer_notes");
    const based = { ...settlementSnapshot, fieldGuideVersionId: guide.versionId, viewerNotesVersionId: notes.versionId };
    await runs.create(scope, "repeat", based);
    const second = await runs.claim(scope, "repeat", "owner");
    await accepted(runs, "repeat", second, guideAttempt, updateGuide);
    expect(await runs.settleMemory(scope, "repeat", second, "field_guide"))
      .toEqual({ status: "no_change", versionId: guide.versionId });
    await accepted(runs, "repeat", second, notesAttempt, updateNotes);
    const noChange = { status: "no_change", versionId: notes.versionId };
    expect(await runs.settleMemory(scope, "repeat", second, "viewer_notes")).toEqual(noChange);
    expect(await open().settleMemory(scope, "repeat", second, "viewer_notes")).toEqual(noChange);

    await runs.create(scope, "change", based);
    const third = await runs.claim(scope, "change", "owner");
    await accepted(runs, "change", third, guideAttempt, updateGuide.replace("New guide", "New guide "));
    expect(await runs.settleMemory(scope, "change", third, "field_guide"))
      .toMatchObject({ status: "updated", versionId: expect.not.stringMatching(guide.versionId!) });

    await runs.create(scope, "stale", based);
    const stale = await runs.claim(scope, "stale", "owner");
    await accepted(runs, "stale", stale, guideAttempt, updateGuide.replace("New guide", "New guide "));
    expect(await runs.settleMemory(scope, "stale", stale, "field_guide")).toEqual({ status: "conflict", versionId: null });
  }, persistedExecutionTimeoutMs);

  it("preserves the base after confirmed exhaustion and allows an explicit next stage", async () => {
    const { open } = setup();
    const runs = open();
    await runs.create(scope, "memory", settlementSnapshot);
    const lease = await runs.claim(scope, "memory", "owner");
    await runs.reserve(scope, "memory", lease, guideAttempt, contractSha256);
    await runs.record(scope, "memory", lease, guideAttempt, { kind: "failed", reason: "output_limit" });
    await expect(runs.settleMemory(scope, "memory", lease, "field_guide", "preserve_exhausted"))
      .rejects.toThrow("exhausted");
    const repair = { ...guideAttempt, slot: 1 } as const;
    await runs.reserve(scope, "memory", lease, repair, contractSha256);
    await runs.recordResponse(scope, "memory", lease, repair, { text: "invalid final guide", contractSha256 });
    await runs.validateResponse(scope, "memory", lease, repair, { kind: "rejected", reason: "capacity" });
    expect(await runs.settleMemory(scope, "memory", lease, "field_guide", "preserve_exhausted"))
      .toEqual({ status: "preserved", versionId: null });
    await accepted(runs, "memory", lease, notesAttempt, JSON.stringify({ decision: "NO_CHANGE", notes: null, changeSummary: "keep notes" }));
    expect(await runs.settleMemory(scope, "memory", lease, "viewer_notes"))
      .toEqual({ status: "no_change", versionId: null });
  });

});

it("backs up both settled documents with their Dreaming provenance and deletes source-linked evidence after restore", async () => {
  const { source, path } = sqlite();
  const io = sqliteIo(source);
  const runs = new DreamingRuns(new SqliteDreamingRunStore(io), Date.now, new SqliteDreamingMemoryStore(io));
  const created = await runs.create(scope, "prepared", await preparedSnapshot());
  const lease = await runs.claim(scope, "prepared", "owner");
  await accepted(runs, "prepared", lease, guideAttempt, updateGuide);
  const guide = await runs.settleMemory(scope, "prepared", lease, "field_guide");
  await accepted(runs, "prepared", lease, notesAttempt, updateNotes);
  const notes = await runs.settleMemory(scope, "prepared", lease, "viewer_notes");
  const restoredPath = `${path}.memory-backup`;
  await backup(source, restoredPath);
  const restored = new DatabaseSync(restoredPath);
  cleanup.push(() => restored.close());
  const restoredIo = sqliteIo(restored);
  const reopened = new DreamingRuns(new SqliteDreamingRunStore(restoredIo), Date.now, new SqliteDreamingMemoryStore(restoredIo));
  for (const [stage, table, result] of [
    ["field_guide", "field_guide_versions", guide],
    ["viewer_notes", "ai_note_versions", notes],
  ] as const) {
    expect(await reopened.getMemorySettlement(scope, "prepared", stage)).toEqual(result);
    const row = restored.prepare(`SELECT source_snapshot_json FROM ${table} WHERE id = ?`).get(result.versionId!);
    expect(JSON.parse(String(row?.source_snapshot_json))).toMatchObject({
      sourceKind: "dreaming", dreamingRunId: "prepared", dreamingSnapshotSha256: created.snapshotSha256,
      dreamingRequestSha256: contractSha256, dreamingResponseSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  }
  restored.exec("DELETE FROM session_events WHERE id='e'");
  expect(await reopened.get(scope, "prepared")).toBeNull();
  expect(await reopened.getMemorySettlement(scope, "prepared", "field_guide")).toBeNull();
  expect(await reopened.getMemorySettlement(scope, "prepared", "viewer_notes")).toBeNull();
  expect(restored.prepare("SELECT content FROM field_guide_versions").get()?.content).toBe("New guide");
  expect(restored.prepare("SELECT content FROM ai_note_versions").get()?.content).toBe("New notes");
});

it("rolls back SQLite version, activation and checkpoint on write failure", async () => {
  const { source, open } = sqliteMemory();
  const runs = open();
  await runs.create(scope, "memory", settlementSnapshot);
  const lease = await runs.claim(scope, "memory", "owner");
  await accepted(runs, "memory", lease, guideAttempt, updateGuide);
  const revision = (await runs.get(scope, "memory"))?.revision;
  source.exec("CREATE TRIGGER test_activation_failure BEFORE INSERT ON field_guide_activation_events BEGIN SELECT RAISE(ABORT, 'activation failed'); END");
  await expect(runs.settleMemory(scope, "memory", lease, "field_guide")).rejects.toThrow("activation failed");
  expect(await open().getMemorySettlement(scope, "memory", "field_guide")).toBeNull();
  expect((await open().get(scope, "memory"))?.revision).toBe(revision);
  expect(source.prepare("SELECT id FROM field_guide_versions").all()).toEqual([]);
  expect(source.prepare("SELECT active_version_id FROM field_guide_settings").all()).toEqual([]);
  source.exec("DROP TRIGGER test_activation_failure");
  const result = await runs.settleMemory(scope, "memory", lease, "field_guide");
  expect(source.prepare("SELECT id, language, content FROM field_guide_versions").all())
    .toEqual([{ id: result.versionId, language: "pl", content: "New guide" }]);
  source.exec("DELETE FROM session_events WHERE id='e'");
  expect(await open().getMemorySettlement(scope, "memory", "field_guide")).toBeNull();
  expect(source.prepare("SELECT id FROM field_guide_versions").all()).toHaveLength(1);
});

it.each([
  ["field_guide", undefined], ["field_guide", "invalid"],
  ["viewer_notes", undefined], ["viewer_notes", "invalid"],
] as const)("rejects Browser %s settlement with stored checksum %s", async (stage, integrity) => {
  const { open, storage, fieldGuide, notes } = browserMemory();
  const runs = open();
  await runs.create(scope, "memory", settlementSnapshot);
  const lease = await runs.claim(scope, "memory", "owner");
  await accepted(runs, "memory", lease, guideAttempt, updateGuide);
  if (stage === "viewer_notes") {
    await runs.settleMemory(scope, "memory", lease, "field_guide");
    await accepted(runs, "memory", lease, notesAttempt, updateNotes);
  }
  const key = "rvh.dev.atomic_memory.v1";
  const runKey = "rvh.dev.dreaming_run:memory";
  const envelope = JSON.parse(storage.getItem(key)!);
  const row = { ...JSON.parse(envelope[runKey]), integrity };
  envelope[runKey] = JSON.stringify(row);
  const before = JSON.stringify(envelope);
  storage.setItem(key, before);
  if (integrity === undefined) expect(await open().get(scope, "memory")).not.toBeNull();
  await expect(open().settleMemory(scope, "memory", lease, stage)).rejects.toThrow();
  expect(storage.getItem(key)).toBe(before);
  expect((await fieldGuide.getExistingFieldGuideBundle("v"))?.versions.length ?? 0)
    .toBe(stage === "viewer_notes" ? 1 : 0);
  expect(await notes.listViewerNoteVersions("v")).toEqual([]);
});

it("keeps Browser memory unchanged on failed commit and recovers after lost acknowledgement", async () => {
  const { open, failWrite, loseAcknowledgement, fieldGuide } = browserMemory();
  const runs = open();
  await runs.create(scope, "memory", settlementSnapshot);
  const lease = await runs.claim(scope, "memory", "owner");
  await accepted(runs, "memory", lease, guideAttempt, updateGuide);
  failWrite(true);
  await expect(runs.settleMemory(scope, "memory", lease, "field_guide")).rejects.toThrow("Quota exceeded");
  expect(await open().getMemorySettlement(scope, "memory", "field_guide")).toBeNull();
  expect(await fieldGuide.getExistingFieldGuideBundle("v")).toBeNull();
  failWrite(false);
  loseAcknowledgement();
  const result = await runs.settleMemory(scope, "memory", lease, "field_guide");
  const bundle = await fieldGuide.getExistingFieldGuideBundle("v");
  expect(bundle?.settings.activeVersionId).toBe(result.versionId);
  expect(bundle?.versions).toHaveLength(1);
  expect(bundle?.activationEvents).toHaveLength(1);
});

it("records SQLite conflict for stale NO_CHANGE and does not permit Notes", async () => {
  const { source, open } = sqliteMemory();
  const runs = open();
  await runs.create(scope, "memory", settlementSnapshot);
  const lease = await runs.claim(scope, "memory", "owner");
  await accepted(runs, "memory", lease, guideAttempt, keepGuide);
  source.exec(`
    INSERT INTO field_guide_settings (ai_identity_id, updated_at) VALUES ('v', 't');
    INSERT INTO field_guide_versions (id, ai_identity_id, language, version_number, content, content_sha256,
      estimated_tokens, estimator_version, capacity_tokens_at_creation, source_snapshot_json, created_at)
      VALUES ('training', 'v', 'en', 1, 'Training guide', 'hash', 20, 'conservative-char-v1', 2048, '{}', 't');
    UPDATE field_guide_settings SET active_version_id = 'training';
  `);
  expect(await runs.settleMemory(scope, "memory", lease, "field_guide")).toEqual({ status: "conflict", versionId: null });
  await expect(accepted(runs, "memory", lease, notesAttempt, updateNotes)).rejects.toThrow("settled Field Guide");
  expect(source.prepare("SELECT active_version_id FROM field_guide_settings").get()).toEqual({ active_version_id: "training" });
});

it("records Browser Notes conflict when the exact settled Guide has been superseded", async () => {
  const { open, fieldGuide, notes } = browserMemory();
  const runs = open();
  await runs.create(scope, "memory", settlementSnapshot);
  const lease = await runs.claim(scope, "memory", "owner");
  await accepted(runs, "memory", lease, guideAttempt, updateGuide);
  const original = await runs.settleMemory(scope, "memory", lease, "field_guide");
  await accepted(runs, "memory", lease, notesAttempt, updateNotes);
  const restored = await fieldGuide.restoreFieldGuideVersion("v", original.versionId!);
  expect(await runs.settleMemory(scope, "memory", lease, "viewer_notes")).toEqual({ status: "conflict", versionId: null });
  expect(await notes.listViewerNoteVersions("v")).toEqual([]);
  expect((await fieldGuide.getExistingFieldGuideBundle("v"))?.settings.activeVersionId).toBe(restored.id);
  expect(await runs.getMemorySettlement(scope, "memory", "field_guide")).toEqual(original);
});

it("migrates existing Field Guide activations without changing their IDs, lineage or delete guard", () => {
  const { source } = sqlite(db => db.exec(`
    INSERT INTO field_guide_settings (ai_identity_id, updated_at) VALUES ('v', 't');
    INSERT INTO field_guide_versions (id, ai_identity_id, language, version_number, content, content_sha256,
      estimated_tokens, estimator_version, capacity_tokens_at_creation, source_snapshot_json, created_at)
      VALUES ('old-guide', 'v', 'en', 1, 'Old guide', 'hash', 20, 'conservative-char-v1', 2048, '{}', 't');
    INSERT INTO field_guide_activation_events
      (id, ai_identity_id, language, to_version_id, activation_source, created_at)
      VALUES ('old-activation', 'v', 'en', 'old-guide', 'training_reflection', 't');
    UPDATE field_guide_settings SET active_version_id = 'old-guide';
  `));
  expect(source.prepare("SELECT id, to_version_id, activation_source FROM field_guide_activation_events").all()).toEqual([
    { id: "old-activation", to_version_id: "old-guide", activation_source: "training_reflection" },
  ]);
  expect(source.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(() => source.exec("DELETE FROM field_guide_activation_events")).toThrow("append-only");
});

it("upgrades 044 without rewriting a paused V1 snapshot or progress", async () => {
  const raw = JSON.stringify(snapshot);
  const hash = await sha256Text(raw);
  const progress = JSON.stringify({ phase: "paused", owner: null, ownerEpoch: 0, expiresAt: 0, attempts: [] });
  const { source, reopen } = sqlite(undefined, database => {
    database.prepare("INSERT INTO dreaming_runs VALUES ('v1','p','v',0,?,?,'t',?)").run(raw, hash, progress);
  });
  const row = source.prepare("SELECT snapshot_json, snapshot_sha256, progress_json FROM dreaming_runs WHERE id = 'v1'").get();
  expect(row).toEqual({ snapshot_json: raw, snapshot_sha256: hash, progress_json: progress });
  const legacy = new DreamingRuns(reopen(), () => baseTime);
  const lease = await legacy.claim(scope, "v1", "test");
  const invalid = JSON.stringify({ owner: "test", ownerEpoch: lease.epoch, expiresAt: baseTime + 1,
    phase: "running", attempts: [{ operation: "reflection", turn: 0, slot: 0, contractSha256, ownerEpoch: lease.epoch, outcome: null }] });
  expect(() => source.prepare("UPDATE dreaming_runs SET revision = revision + 1, progress_json = ? WHERE id = 'v1'").run(invalid))
    .toThrow("Unsupported Dreaming V1 reservation");
  await legacy.reserve(scope, "v1", lease, slot0, contractSha256);
});

it("retires browser V2 runs and catalogues without touching Viewer documents or V1", async () => {
  const fixture = browser();
  const atomic = new AtomicDreamingMemoryStorage(fixture.storage);
  const runs = new BrowserDreamingRunStore(atomic.storage, async () => true, fixture.locks, () => true, atomic);
  const key = "rvh.dev.dreaming_run:";
  const catalog = 'rvh.dev.dreaming_hypotheses:["p","v","provider:m","pl"]';
  const standard = JSON.stringify({ id: "one", scope, snapshot });
  fixture.storage.setItem(key + "one", standard);
  atomic.storage.setItem(key + "two", JSON.stringify({ id: "two", scope, snapshot: { ...snapshot, version: 2 } }));
  atomic.storage.setItem(catalog, "old");
  atomic.storage.setItem("rvh.dev.ai_note_versions", "saved");
  for (let pass = 0; pass < 2; pass++) {
    expect(await runs.listIds(scope)).toEqual(["one"]);
    expect(atomic.storage.getItem(key + "one")).toBe(standard);
    expect(atomic.storage.getItem(key + "two")).toBeNull();
    expect(atomic.storage.getItem(catalog)).toBeNull();
    expect(atomic.storage.getItem("rvh.dev.ai_note_versions")).toBe("saved");
  }
});

it("rejects new V2 reservations after the retirement migration", () => {
  const { source } = sqlite();
  expect(() => source.prepare("INSERT INTO dreaming_runs VALUES ('v2','p','v',0,?,?,'t',?)")
    .run(JSON.stringify({ ...snapshot, version: 2 }), contractSha256, '{"attempts":[]}')).toThrow("Invalid Dreaming run format");
  expect(source.prepare("SELECT name FROM sqlite_master WHERE name GLOB 'dreaming_v2_*' OR name GLOB 'dreaming_hypothesis_*'").all()).toEqual([]);
  expect(source.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
});
