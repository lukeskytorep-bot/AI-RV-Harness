import { ProviderCallError } from "../providers/providerError";
import { DreamingCancellation } from "../dreaming/v2Diagnostic";
import { projectDreamingEvidence } from "../dreaming/v2EvidenceHistory";
import { buildDreamingV2Messages } from "../dreaming/v2Messages";
import { buildDreamingFragmentMap } from "../dreaming/v2Fragments";
import { dreamingHypothesisKey } from "./browser/dreamingHypothesisKeys";
import type { DreamingV2SettlementRow } from "./dreamingV2";
import { assertDreamingV2Ledger, canonicalDreamingJson, makeHypothesisCatalog, readCanonicalDreamingJson, type DreamingV2Attempt, type DreamingV2Snapshot, type HypothesisRevision, type HypothesisEvidence } from "../dreaming/v2StorageContract";
import { DreamingV2Repository } from "./dreamingV2";
import { SqliteDreamingV2Store } from "./sqlite/dreamingV2Store";
import { BrowserDreamingV2Store } from "./browser/dreamingV2Store";
import { sha256Text } from "../application/sha256";
import { fieldPerceptionLexicon } from "../aiCenter/fieldLexicon";
import { executeDreamingMemory } from "../dreaming/memoryExecution";
import { executeDreamingReview } from "../dreaming/reviewExecution";
import { executeDreamingV2, executeDreamingV2Analysis } from "../dreaming/v2Execution";
import { dreamingV2Output, dreamingV2PathId, dreamingV2Paths, forecastDreamingV2Messages } from "../dreaming/v2Messages";
import { inspectDreamingRun } from "../dreaming/history";
import { dreamingExport, dreamingV2Export } from "../exports/dreaming";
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
import type { DreamingRunStore } from "./contracts/dreamingRepository";
import { BrowserDreamingRunStore } from "./browser/dreamingRunStore";
import { SqliteDreamingRunStore } from "./sqlite/dreamingRunStore";
import { DreamingRuns } from "./dreamingRuns";
import { DREAMING_SETTLEMENT_SQL, DREAMING_V2_MEMORY_SQL, DREAMING_V2_UPDATE_SQL, DREAMING_V2_SETTLE_SQL, normalizeWriteSql, operationForWriteQuery } from "./databaseWriteOperations";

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
const sqliteV2ReplayTimeoutMs = 30_000;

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

it("keeps the V2 document settlement SQL identical across IPC", () => {
  const native = readFileSync("src-tauri/src/database.rs", "utf8")
    .match(/Self::DreamingV2SettleMemory => r#"([\s\S]*?)"#,/)?.[1];
  expect(native).toBe(DREAMING_V2_MEMORY_SQL);
  expect(operationForWriteQuery(DREAMING_V2_MEMORY_SQL)).toBe("dreaming_v2_settle_memory");
});

function sqliteIo(database: DatabaseSync) {
  function bind(values: unknown[]) {
    return Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value as SQLInputValue]));
  }

  return {
    select: async <T>(query: string, values: unknown[]) => database.prepare(query).all(bind(values)) as T,
    write: async (query: string, values: unknown[]) => {
      expect(operationForWriteQuery(query)).toMatch(/^dreaming_(?:(?:insert|update)_run|settle_memory|v2_update_run|v2_settle(?:_memory)?)$/);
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
  it.each(["partial", "guide conflict", "notes conflict", "notes preflight conflict"] as const)("reopens execution with %s", async scenario => {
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
    const runId = "execution";
    await store.create(scope, runId, prepared);
    const oversize = "High and low contours. ".repeat(310);
    const guide = "Exact learned Field Guide.\n";
    const response = (content: string) => ({
      content, finishReason: "stop", usage: {},
      responseEvidence: { version: 1 as const, transportOutcome: "response_finished" as const, boundary: "body_read" as const },
    });
    const update = (fieldGuide: string) => response("```json\n" + JSON.stringify({
      decision: "UPDATE", fieldGuide, changeSummary: "Hypothesis grounded in the review.", sourceIds: ["s"],
    }) + "\n```");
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

it("shares canonical Dreaming V2 bytes with Rust and rejects ambiguous input", () => {
  const raw = String.raw`{"2":"ż","10":"quote\"","\ud800\udc00":"ok","\ue000":-0}`;
  const expected = readFileSync("tests/fixtures/dreaming-v2-canonical.json", "utf8").trimEnd();
  expect(canonicalDreamingJson(JSON.parse(raw))).toBe(expected);
  expect(canonicalDreamingJson(readCanonicalDreamingJson(expected))).toBe(expected);
  expect(() => readCanonicalDreamingJson('{"10":1,"10":2}')).toThrow("Noncanonical");
  expect(() => canonicalDreamingJson("\ud800")).toThrow("surrogate");
  expect(canonicalDreamingJson({ safe: Number.MAX_SAFE_INTEGER, fraction: 0.125 })).toBe('{"fraction":0.125,"safe":9007199254740991}');
});

const v2Scope = { ...scope, modelRoute: snapshot.modelRoute, language: "pl" } as const;

async function v2Snapshot(): Promise<DreamingV2Snapshot> {
  const { preparation, ...base } = await preparedSnapshot();
  return {
    ...base, version: 2, hypotheses: await makeHypothesisCatalog(0, [], []),
    preparation: {
      ...preparation!, version: 2, reflectionProtocol: 2, reconsiderationProtocol: 2,
      resources: { reviewProtocol: 1, maxDispatches: 16, maxReviewTurns: 4, maxReviewResultTokens: 2048,
        sourceBatches: [["s"]], fullSessionRead: false, slotsPerOperation: 2, budgets: [], controllerInstruction: "Fixture" },
    },
  };
}

function sqliteV2({ skipDiskSync = false } = {}) {
  const fixture = sqlite();
  // These replay tests reopen committed data in the same process. They do not simulate power loss.
  // Keep the file-backed database, transactions and rollback journal without flushing every commit to disk.
  if (skipDiskSync) fixture.source.exec("PRAGMA synchronous=OFF");
  fixture.source.exec(`
    INSERT INTO ai_identities(id,profile_id,credential_fingerprint,credential_display,provider_config_id,provider,
      model_id,model_route,model_display_name,role,first_used_at,last_used_at,created_at,updated_at)
      VALUES('other-viewer','p','other-fp','hint','other-pc','custom_openai','m','provider:m','Model','viewer','t','t','t','t');
  `);
  const open = (database?: DatabaseSync) => {
    const db = database ?? new DatabaseSync(fixture.path);
    if (!database) {
      cleanup.push(() => db.close());
      if (skipDiskSync) db.exec("PRAGMA synchronous=OFF");
    }
    return new DreamingV2Repository(new SqliteDreamingV2Store(sqliteIo(db)));
  };
  return { ...fixture, open };
}

function browserV2() {
  const fixture = browser();
  const open = () => {
    const atomic = new AtomicDreamingMemoryStorage(fixture.storage);
    const runs = new BrowserDreamingRunStore(atomic.storage, async () => true, fixture.locks, () => true, atomic);
    return new DreamingV2Repository(new BrowserDreamingV2Store(atomic, runs,
      requested => requested.profileId === scope.profileId && [scope.viewerId, "other-viewer"].includes(requested.viewerId)
        && requested.modelRoute === v2Scope.modelRoute, () => true, fixture.locks));
  };
  return { ...fixture, open };
}

const hypothesis: HypothesisRevision = {
  id: "h1", revision: 1, title: "Possible pattern", statement: "Test a recurring feature.",
  scopeOfClaim: "This profile and route.", nextCheck: "Independent sessions.", reason: "Initial observation.",
  lifecycle: "open", assessment: "new",
};

async function stageV2(runs: DreamingV2Repository, id: string, revisions: HypothesisRevision[],
  sources?: DreamingV2Snapshot["sources"], assessments?: HypothesisEvidence[]) {
  const { catalog } = await runs.history(v2Scope);
  const frozen = { ...await v2Snapshot(), hypotheses: catalog, ...(sources ? { sources } : {}) };
  await runs.create(v2Scope, id, frozen);
  const lease = await runs.claim(v2Scope, id, "test-owner");
  const evidence = assessments ?? revisions.map(item => ({
    hypothesisId: item.id, sessionId: "s", eventId: "e", sourceSha256: frozen.sources[0].sha256!,
    stance: "ambiguous" as const, reason: "Needs confirmation",
  }));
  const planSha256 = await sha256Text(canonicalDreamingJson({ evidence, revisions }));
  const write = async (update: (attempts: DreamingV2Attempt[]) => void) => {
    const current = (await runs.get(v2Scope, id))!;
    update(current.attempts);
    await runs.saveAttempts(v2Scope, id, lease, current.revision, current.attempts);
  };
  for (const operation of ["review", "reflection", "reconsideration"] as const) {
    await write(attempts => attempts.push({ operation, turn: 0, slot: 0, ownerEpoch: lease.epoch, contractSha256, outcome: null }));
    if (operation === "reflection") {
      const current = (await runs.get(v2Scope, id))!;
      await expect(runs.saveAttempts(v2Scope, id, lease, current.revision,
        [...current.attempts, { ...current.attempts.at(-1)!, slot: 1 }])).rejects.toThrow();
      await write(attempts => { attempts.at(-1)!.outcome = { kind: "failed", reason: "output_limit" }; });
      await write(attempts => attempts.push({ operation, turn: 0, slot: 1, ownerEpoch: lease.epoch, contractSha256, outcome: null }));
    }
    const text = `raw ${operation} 🧪\n`;
    const rawSha256 = await sha256Text(text);
    await write(attempts => { attempts.at(-1)!.outcome = { kind: "response_received", receipt: { text, contractSha256, rawSha256 } }; });
    await write(attempts => {
      const outcome = attempts.at(-1)!.outcome;
      if (outcome?.kind !== "response_received") throw new Error("Missing test receipt");
      outcome.validation = { kind: "accepted", acceptedSha256: planSha256 };
    });
  }
  return { lease, plan: { planSha256, receiptSha256: await sha256Text("raw reconsideration 🧪\n"), revisions, evidence },
    current: (await runs.get(v2Scope, id))! };
}

function emulateSqlite049(database: DatabaseSync) {
  const old = migrations.find(item => item.file.startsWith("046_"))!.sql;
  const historyView = old.slice(old.indexOf("CREATE VIEW"), old.indexOf("CREATE TRIGGER"));
  database.exec(`
    DROP VIEW dreaming_v2_incomplete_history;
    DROP TRIGGER dreaming_v2_document_history_before_settlement;
    DROP VIEW dreaming_v2_incomplete_documents;
    DROP TRIGGER dreaming_v2_document_checkpoint_record;
    DROP TABLE dreaming_v2_document_checkpoints;
    ${historyView}
  `);
}

async function checkLostDocumentSettlement(fixture: ReturnType<typeof sqliteV2>, runId: string,
  stage: "field_guide" | "viewer_notes", status: string) {
  const damagedPath = `${fixture.path}.${stage}.damaged`;
  await backup(fixture.source, damagedPath);
  const damaged = new DatabaseSync(damagedPath);
  cleanup.push(() => damaged.close());
  const read = damaged.prepare("SELECT status, version_id FROM dreaming_memory_settlements WHERE run_id = ? AND stage = ?");
  const removed = read.get(runId, stage);
  expect(removed?.status).toBe(status);
  expect(() => damaged.prepare("DELETE FROM dreaming_v2_document_checkpoints WHERE run_id = ? AND stage = ?")
    .run(runId, stage)).toThrow("requires a run purge");
  const guard = "dreaming_memory_settlement_independent_delete";
  const guardSql = damaged.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(guard)?.sql;
  if (typeof guardSql !== "string") throw new Error("Missing document settlement protection.");
  const deleteSettlement = damaged.prepare("DELETE FROM dreaming_memory_settlements WHERE run_id = ? AND stage = ?");
  expect(() => deleteSettlement.run(runId, stage)).toThrow("cannot be deleted independently");
  damaged.exec(`DROP TRIGGER ${guard}`);
  deleteSettlement.run(runId, stage);
  damaged.exec(guardSql);
  if (removed?.version_id) {
    const versions = stage === "field_guide" ? "field_guide_versions" : "ai_note_versions";
    expect(damaged.prepare(`SELECT id FROM ${versions} WHERE id = ?`).get(removed.version_id)?.id).toBe(removed.version_id);
  }
  expect(damaged.prepare("SELECT run_id FROM dreaming_v2_incomplete_history WHERE run_id = ?").get(runId)?.run_id).toBe(runId);
  if (stage === "field_guide" && status === "updated") {
    emulateSqlite049(damaged);
    expect(damaged.prepare("SELECT run_id FROM dreaming_v2_incomplete_history WHERE run_id = ?").get(runId)).toBeUndefined();
    expect((await fixture.open(damaged).history(v2Scope)).catalog.active).toHaveLength(2);
    // The activated version is enough to detect a missing pre-050 settlement on upgrade.
    damaged.exec(migrations.find(item => item.file.startsWith("050_"))!.sql);
    expect(damaged.prepare("SELECT run_id FROM dreaming_v2_incomplete_history WHERE run_id = ?").get(runId)?.run_id).toBe(runId);
  }

  const reopened = fixture.open(damaged);
  await expect(reopened.get(v2Scope, runId)).rejects.toThrow("Incomplete Dreaming V2 hypothesis history");
  await expect(reopened.create(v2Scope, "damaged-start", await v2Snapshot())).rejects.toThrow("Incomplete Dreaming V2 hypothesis history");
  expect((await reopened.history({ ...v2Scope, language: "en" })).rows).toEqual([]);
}

describe.each([["SQLite", sqliteV2], ["Browser", browserV2]] as const)("%s Dreaming V2 storage", (backend, setup) => {
  it("approves an uncertain reservation once, fences active and stale writers, and preserves the ledger on Cancel", async () => {
    const { open } = setup();
    const id = "operator-resolution";
    const store = open();
    await store.create(v2Scope, id, await v2Snapshot());
    const lease = await store.claim(v2Scope, id, "reservation");
    const claimed = (await store.get(v2Scope, id))!;
    const attempt = { ...slot0, ownerEpoch: lease.epoch, contractSha256, outcome: null };
    await store.saveAttempts(v2Scope, id, lease, claimed.revision, [attempt]);
    const running = (await open().get(v2Scope, id))!;
    await expect(open().approveUnknown(v2Scope, id, running.revision, "Checked provider")).rejects.toThrow();
    await expect(open().cancel(v2Scope, id, running.revision)).rejects.toThrow();
    await store.updateLease(v2Scope, id, lease, "stop");
    const stopped = (await open().get(v2Scope, id))!;
    await expect(open().approveUnknown(v2Scope, id, running.revision, "Stale window")).rejects.toThrow();
    await open().approveUnknown(v2Scope, id, stopped.revision, "Checked provider");
    const approved = (await open().get(v2Scope, id))!;
    expect(approved.phase).toBe("paused");
    expect(approved.attempts).toEqual([{ ...attempt, outcome: { kind: "resolved_unknown", decision: {
      prior: "reserved", reason: "Checked provider", at: expect.any(String), epoch: approved.ownerEpoch,
    } } }]);
    await expect(open().approveUnknown(v2Scope, id, approved.revision, "Duplicate")).rejects.toThrow();
    const retryLease = await open().claim(v2Scope, id, "retry");
    const retry = (await open().get(v2Scope, id))!;
    await open().saveAttempts(v2Scope, id, retryLease, retry.revision, [...retry.attempts,
      { ...attempt, slot: 1, ownerEpoch: retryLease.epoch }]);
    await store.updateLease(v2Scope, id, retryLease, "stop");
    const exhausted = (await open().get(v2Scope, id))!;
    await expect(open().approveUnknown(v2Scope, id, exhausted.revision, "Third call")).rejects.toThrow();
    await open().cancel(v2Scope, id, exhausted.revision);
    expect(await open().get(v2Scope, id)).toMatchObject({ phase: "cancelled", attempts: exhausted.attempts });
    await expect(open().claim(v2Scope, id, "after-cancel")).rejects.toThrow();
  }, persistedExecutionTimeoutMs);

  it("rejects export when another run settles in the same scope during inspection", async () => {
    const { open } = setup();
    const id = "exported";
    const store = open();
    await store.create(v2Scope, id, await v2Snapshot());
    const staged = await stageV2(store, "concurrent", [hypothesis]);
    const exporter = open();
    const read = exporter.get.bind(exporter);
    const run = (await read(v2Scope, id))!;
    const repository = { dreamingV2: exporter } as unknown as AppRepository;
    const input = { repository, scope: v2Scope, runId: id };
    await expect(dreamingV2Export(input)).resolves.toMatchObject({ fileName: "dreaming-v2-exported.json" });
    vi.spyOn(exporter, "get").mockImplementationOnce(async (scope, runId) => {
      const result = await read(scope, runId);
      await open().settle(v2Scope, "concurrent", staged.lease, staged.current.revision, staged.plan);
      return result;
    });
    await expect(dreamingV2Export(input)).rejects.toThrow("Dreaming progress changed during export");
    expect(await read(v2Scope, id)).toMatchObject({ revision: run.revision, snapshotSha256: run.snapshotSha256 });
    expect((await open().history(v2Scope)).catalog.active).toEqual([hypothesis]);
  }, persistedExecutionTimeoutMs);

  it("exports the failed attempt's known usage after reopening", async () => {
    const { open } = setup();
    const id = "failed-usage";
    const store = open();
    await store.create(v2Scope, id, await v2Snapshot());
    const lease = await store.claim(v2Scope, id, "usage");
    const claimed = (await store.get(v2Scope, id))!;
    const attempt: DreamingV2Attempt = { ...slot0, ownerEpoch: lease.epoch, contractSha256, outcome: null };
    await store.saveAttempts(v2Scope, id, lease, claimed.revision, [attempt]);
    const reserved = (await store.get(v2Scope, id))!;
    const outcome: DreamingV2Attempt["outcome"] = {
      kind: "failed", reason: "output_limit", evidence: {
        version: 1, transportOutcome: "response_finished", boundary: "body_read", finishReason: "length",
        usage: { outputTokens: 32768, costUsd: 0 },
      },
    };
    await store.saveAttempts(v2Scope, id, lease, reserved.revision, [{ ...attempt, outcome }]);
    await store.updateLease(v2Scope, id, lease, "stop");
    const repository = { dreamingV2: open() } as unknown as AppRepository;
    const exported = JSON.parse((await dreamingV2Export({ repository, scope: v2Scope, runId: id })).content);
    expect(exported.attempts).toEqual([{ ...attempt, outcome }]);
    expect(exported.attempts[0].outcome.evidence.usage).not.toHaveProperty("inputTokens");
  }, persistedExecutionTimeoutMs);

  it("projects repeat assessments, earlier claims and a historical counterexample from independent runs", async () => {
    const fixture = backend === "SQLite" ? sqliteV2({ skipDiskSync: true }) : browserV2();
    const { open } = fixture;
    const make = async (sessionId: string, eventId: string, text: string) => ({ sessionId, eventId, text, sha256: await sha256Text(text) });
    const main = await make("s1", "e1", "main version 1");
    const companion = await make("s1", "e2", "same session, second event");
    const old = await make("s2", "old-event", "full earlier counterexample transcript");
    const changed = await make("s1", "e1", "main version 2");
    const fresh = await make("s3", "new-event", "new material");
    if ("source" in fixture) {
      const db = fixture.source;
      for (const id of ["s1", "s2", "s3"]) {
        db.prepare("INSERT INTO rv_sessions(id,workspace_id,profile_id,session_code,state,run_type,created_at,updated_at) VALUES(?,'w','p',?,'AwaitingReveal','automatic','t','t')").run(id, id);
        db.prepare("INSERT INTO reveals(id,session_id,reveal_source,reveal_hash,accepted_at) VALUES(?,?,'automatic_target','hash','t')").run("reveal-" + id, id);
        db.prepare("UPDATE rv_sessions SET state='Completed', completed_at='t' WHERE id=?").run(id);
        db.prepare("INSERT INTO session_snapshots(id,session_id,snapshot_json,snapshot_hash,created_at) VALUES(?,?,?,'hash','t')")
          .run("snapshot-" + id, id, JSON.stringify({ sessionId: id, profileId: "p", workspaceId: "w", sessionLanguage: "pl",
            modelRoute: "provider:m", viewerNotes: { aiIdentityId: "v" } }));
      }
      for (const [index, source] of [main, companion, old, fresh].entries()) {
        db.prepare("INSERT INTO session_events(id,session_id,sequence_number,event_type,role,content,created_at) VALUES(?,?,?,'POST_REVEAL_ASSISTANT','assistant',?,'t')")
          .run(source.eventId, source.sessionId, index + 1, source.text);
      }
    }
    const evidence = (source: typeof main, stance: HypothesisEvidence["stance"], reason: string): HypothesisEvidence => ({
      hypothesisId: hypothesis.id, sessionId: source.sessionId, eventId: source.eventId, sourceSha256: source.sha256, stance, reason,
    });
    const record = async (revision: number, sources: typeof main[], assessments: HypothesisEvidence[], statement = hypothesis.statement) => {
      const repository = open();
      const id = `history-${revision}`;
      const staged = await stageV2(repository, id, [{ ...hypothesis, revision, statement }], sources, assessments);
      await repository.settle(v2Scope, id, staged.lease, staged.current.revision, staged.plan);
    };
    await record(1, [main, companion, old], [evidence(main, "support", "Matching form"), evidence(companion, "contradict", "Different position"),
      evidence(old, "contradict", "The earlier form did not recur")]);
    for (const revision of [2, 3]) await record(revision, [main], [evidence(main, "support", "Same event reassessed")]);

    const current = [changed, fresh];
    const verify = async () => {
      const { rows, catalog } = await open().history(v2Scope);
      return { catalog, context: projectDreamingEvidence(catalog, rows, current) };
    };
    const repeated = await verify();
    expect(repeated.context.entries[0]).toMatchObject({
      currentClaim: { sessions: 2, support: 0, contradict: 1, mixed: 1, ambiguous: 0 },
      firstAssessmentSources: 1, changedSources: 1, previouslyAssessedSources: 0,
    });
    if ("source" in fixture) fixture.source.prepare("UPDATE session_events SET content=? WHERE id=?").run(changed.text, changed.eventId);
    await record(4, [changed], [evidence(changed, "ambiguous", "Revision needs checking")], "A narrower claim.");
    const { catalog, context } = await verify();
    const snapshot = { ...await v2Snapshot(), sources: current, hypotheses: catalog, hypothesisEvidence: context };
    expect(context.entries[0]).toMatchObject({
      currentClaim: { sessions: 1, ambiguous: 1 }, previousClaims: { sessions: 2, contradict: 1, mixed: 1 },
      historicalCounterexample: { revision: 1, reason: "The earlier form did not recur" },
      previouslyAssessedSources: 1,
    });
    const repository = open();
    const prepared = await repository.create(v2Scope, "next", snapshot);
    const frozen = (await open().get(v2Scope, "next"))!.snapshot;
    expect(frozen.hypothesisEvidence).toEqual(context);
    const review = { state: "done" as const, turn: 0, batch: 0, slot: 0 as const, summaries: [], reads: [], suppliedSessions: new Set<string>() };
    for (const language of ["pl", "en"] as const) {
      for (const operation of ["reflection", "reconsideration"] as const) {
        const payload = buildDreamingV2Messages({ ...frozen, language }, operation, 0, { review })[2].content;
        expect(payload).toContain("The earlier form did not recur");
        expect(payload).not.toContain("full earlier counterexample transcript");
        expect(payload).not.toContain("old-event");
      }
    }

    // A competing no-change settlement leaves the catalog hash unchanged.
    const empty = await stageV2(repository, "no-change", []);
    await repository.settle(v2Scope, "no-change", empty.lease, empty.current.revision, empty.plan);
    expect((await repository.history(v2Scope)).catalog.sha256).toBe(catalog.sha256);
    await expect(repository.claim(v2Scope, "next", "late")).rejects.toThrow("catalog changed");
    await expect(repository.create(v2Scope, "stale", snapshot)).rejects.toThrow();
    if ("source" in fixture) {
      const nativeWrite = new SqliteDreamingV2Store(sqliteIo(fixture.source));
      await expect(nativeWrite.insert({ ...prepared, id: "stale-direct" })).rejects.toThrow("evidence history changed");
    }
    expect((await repository.history({ ...v2Scope, language: "en" })).rows).toEqual([]);
  }, backend === "SQLite" ? sqliteV2ReplayTimeoutMs : persistedExecutionTimeoutMs);

  it.each(["fix6 lost","fix6 restart","fix6 15","fix6 30","fix6 60","fix6 120","fix6 reasoning","fix6 timeout","fix6 499","fix6 write","fix6 race","fix6 second","fix6 renewal","fix6 stop","fix6 loop","loop through all phases","analysis", "consolidation", "no changes", "conflict", "blocked dependency", "rollback", "repair promotion", "unknown through all phases"] as const)("reopens normalized V2 checkpoints through %s", async mode => {
    const fixture = backend === "SQLite" ? sqliteV2({ skipDiskSync: true }) : browserV2();
    const { open } = fixture;
    const analysisOnly = mode === "analysis";
    const needsPromotion = !analysisOnly && mode !== "no changes";
    const store = open();
    const frozen = await v2Snapshot();
    const capabilities: ModelCapabilities = {
      source: "provider", contextTokens: 512_000, maxOutputTokens: 65_536, inputModalities: ["text"],
      outputModalities: ["text"], supportsVision: false, supportsStreaming: false,
      reasoning: { supported: false, efforts: [], confidence: "unknown" }, temperature: { supported: false, confidence: "unknown" },
      supportedParameters: ["max_tokens"], capturedAt: "t",
    };
    const config = { id: "pc", provider: "custom_openai", credentialId: "credential", credentialFingerprint: "fp", enabled: true };
    const model = { provider: config.provider, providerConfigId: config.id, modelId: "m", route: v2Scope.modelRoute, capabilities };
    const identity = { id: "v", profileId: "p", role: "viewer", routeStatus: "available", provider: config.provider, providerConfigId: "pc",
      credentialFingerprint: "fp", modelId: "m", modelRoute: v2Scope.modelRoute };
    const repository = (store: DreamingV2Repository) => ({
      dreamingV2: store, listProfiles: async () => [{ id: "p" }], listProviderConfigs: async () => [config],
      listProviderModels: async () => [model], listAiIdentities: async () => [identity],
      getExistingFieldGuideBundle: async () => {
        if (analysisOnly) return null;
        if ("source" in fixture) {
          const activeVersion = fixture.source.prepare(
            "SELECT v.id, v.content, v.content_sha256 AS contentSha256 FROM field_guide_settings s JOIN field_guide_versions v ON v.id = s.active_version_id WHERE s.ai_identity_id = 'v'",
          ).get();
          return activeVersion ? { settings: { activeVersionId: activeVersion.id, capacityTokens: 2048 }, activeVersion } : null;
        }
        const atomic = new AtomicDreamingMemoryStorage(fixture.storage);
        return new BrowserFieldGuideRepository({ storage: atomic.storage }).getExistingFieldGuideBundle("v");
      },
      getExistingViewerNoteBundle: async () => null,
    } as unknown as AppRepository);
    Object.assign(frozen.preparation.route, { credentialId: config.credentialId, normalizedBaseUrl: null,
      capabilities, streamingMode: "non_streaming", customOutputTokenField: null });
    frozen.preparation.lexicon = { ...fieldPerceptionLexicon("pl"), mode: "full" };
    Object.assign(frozen.preparation.resources, { preparationProtocol: 1, executionProtocol: 1, lexiconIndexVersion: 1, timeoutMs: 120_000 });
    if (!analysisOnly) frozen.preparation.resources.consolidationProtocol = 1;
    if (needsPromotion) {
      const text = "Independent experience";
      frozen.sources.push({ sessionId: "s2", eventId: "e2", text, sha256: await sha256Text(text) });
      frozen.preparation.resources.sourceBatches = [["s", "s2"]];
      if ("source" in fixture) fixture.source.exec(`
        INSERT INTO rv_sessions(id,workspace_id,profile_id,session_code,state,run_type,created_at,updated_at,completed_at)
          VALUES('s2','w','p','S2','AwaitingReveal','automatic','t','t',NULL);
        INSERT INTO session_events(id,session_id,sequence_number,event_type,role,content,created_at)
          VALUES('e2','s2',1,'POST_REVEAL_ASSISTANT','assistant','Independent experience','t');
        INSERT INTO reveals(id,session_id,reveal_source,reveal_hash,accepted_at)
          VALUES('r2','s2','automatic_target','hash','t');
        UPDATE rv_sessions SET state='Completed', completed_at='t' WHERE id='s2';
        INSERT INTO session_snapshots(id,session_id,snapshot_json,snapshot_hash,created_at)
          VALUES('f2','s2','{"sessionId":"s2","profileId":"p","workspaceId":"w","sessionLanguage":"pl","modelRoute":"provider:m","viewerNotes":{"aiIdentityId":"v"}}','hash','t');
      `);
      else fixture.storage.setItem("rvh.dev.ai_identities", JSON.stringify([{ id: "v", profileId: "p", role: "viewer" }]));
    }
    frozen.preparation.resources.budgets = dreamingV2Paths(frozen).flatMap(path => ([0, 1] as const).map(slot => {
      const requestedOutputTokens = dreamingV2Output(frozen, path.operation, slot);
      const measured = forecastDreamingV2Messages(frozen, path, slot);
      return {
        operation: path.operation, slot, phasePath: dreamingV2PathId(path), requestedOutputTokens, effectiveOutputTokens: requestedOutputTokens,
        inputTokens: measured.inputTokens, requestBytes: measured.requestBytes, replayUnits: measured.replayUnits,
        requiredContext: measured.inputTokens + requestedOutputTokens + 1024, verified: true,
        settings: resolveGenerationSettings(capabilities, { maxOutputTokens: requestedOutputTokens }),
        timeout: resolveProviderTimeoutPolicy("analytical", 120_000),
      };
    }));
    const runId = "v2-execution";
    await store.create(v2Scope, runId, frozen);
    if (mode.startsWith("fix6")) {
      vi.useFakeTimers({toFake:["setInterval","clearInterval","performance",...(mode === "fix6 lost" ? ["Date" as const] : [])]});
      const store = open();
      const controller = new AbortController();
      const cancelled = vi.fn();
      const update = store.updateLease.bind(store);
      const save = store.saveAttempts.bind(store);
      const duration = mode === "fix6 reasoning" ? 120 : mode === "fix6 499" ? 0 : Number(mode.split(" ")[1]);
      let renewals = 0;
      let pending: Promise<unknown> = Promise.resolve();
      vi.spyOn(store, "saveAttempts").mockImplementation(async (...args) => {
        if (mode === "fix6 restart" && args[4].at(-1)?.outcome) {
          await save(...args);
          controller.abort(new DreamingCancellation("panel_unmounted"));
          return;
        }
        if (mode === "fix6 write" && args[4].at(-1)?.outcome) throw new Error("synthetic write");
        return save(...args);
      });
      vi.spyOn(store, "updateLease").mockImplementation(async (...args) => {
        if (args[3] === "stop" && mode === "fix6 write") throw new Error("secondary");
        if (args[3] !== "renew") return update(...args);
        renewals++;
        if (mode === "fix6 lost") {
          vi.setSystemTime(Date.now()+31000);
          throw new Error("expired");
        }
        if (mode === "fix6 renewal" || (mode === "fix6 second" && renewals === 2)) throw new Error("synthetic");
        const task = update(...args);
        pending = task;
        return task;
      });
      const transport = vi.fn<ProviderChatAttempt>(async ({signal, onStreamEvent}) => {
        signal!.addEventListener("abort", () => cancelled());
        onStreamEvent!({event:"started",data:{}});
        const limit = duration || (mode === "fix6 second" ? 20 : 10);
        const content = JSON.stringify({version:1,action:"DONE",summary:"Review",sourceIds:frozen.sources.map(x=>x.sessionId)});
        let sent = 0;
        for (let t = 0; t < limit; t += 5) {
          if (duration && mode !== "fix6 reasoning") {
            const end = Math.floor(content.length * (t+5)/limit);
            onStreamEvent!({event:"contentDelta",data:{content:content.slice(sent,end)}});
            sent = end;
          }
          await vi.advanceTimersByTimeAsync(5000);
          await pending;
        }
        if (duration) {
          if (!sent) onStreamEvent!({event:"contentDelta",data:{content}});
          onStreamEvent!({event:"finished",data:{finishReason:"stop"}});
          signal!.throwIfAborted();
          controller.abort(new DreamingCancellation("user_stop"));
          return {content,finishReason:"stop",usage:{},responseEvidence:{version:1,transportOutcome:"response_finished",boundary:"body_read"}};
        }
        if (mode === "fix6 loop" || mode === "fix6 race" || mode === "fix6 restart") {
          for (let n=0;n<100;n++) onStreamEvent!({event:"contentDelta",data:{content:"badanie "}});
        }
        if (mode === "fix6 stop" || mode === "fix6 race") controller.abort(new DreamingCancellation("user_stop"));
        signal!.throwIfAborted();
        throw new ProviderCallError({phase:"reading_body",code:mode === "fix6 timeout" ? "timeout":"http_status",
          httpStatus:mode === "fix6 timeout" ? undefined : 499,message:"synthetic"});
      });
      let failure: unknown;
      try {
        await executeDreamingV2({repository:repository(store), scope:v2Scope, runId, attempt:transport, signal:controller.signal})
          .catch(e => { failure = e; });
      } finally { vi.useRealTimers(); }
      const saved = (await open().get(v2Scope,runId))!;
      const loop = mode === "fix6 loop";
      expect(transport).toHaveBeenCalledTimes(loop ? 2 : 1);
      if (mode === "fix6 lost") {
        expect(String(failure)).toContain("ownership_lost");
        expect(saved.attempts[0].outcome).toBeNull();
        expect(saved.revision).toBe(2);
      } else if (mode === "fix6 restart") {
        expect(saved.attempts[0].outcome?.diagnostic?.retry).toBe("eligible");
        const next = vi.fn<ProviderChatAttempt>().mockRejectedValue(new Error("synthetic disconnect"));
        const resume = () => executeDreamingV2({repository:repository(open()), scope:v2Scope, runId, attempt:next});
        expect(await resume()).toMatchObject({state:"uncertain"});
        expect(await resume()).toMatchObject({state:"uncertain"});
        expect(next).toHaveBeenCalledTimes(1);
        const { dreamingV2Export } = await import("../exports/dreaming");
        const exported = await dreamingV2Export({repository:repository(open()),scope:v2Scope,runId});
        expect(exported.content).not.toContain("badanie ");
        expect(JSON.parse(exported.content).attempts[0].outcome.diagnostic.source).toBe("stream_repetition_detected");
      } else if (mode === "fix6 write") {
        expect(String(failure)).toContain("checkpoint_write_failed");
        expect(saved.attempts[0].outcome).toBeNull();
      } else if (duration) {
        expect(renewals).toBe(Math.floor(duration/10));
        expect(saved.attempts[0].outcome).toMatchObject({kind:"response_received",diagnostic:{elapsedMs:duration*1000,renewal:"ok"}});
      } else if (mode === "fix6 renewal" || mode === "fix6 second") {
        expect(String(failure)).toContain("lease_renewal_failed");
        expect(cancelled).toHaveBeenCalledTimes(1);
        expect(saved.attempts[0].outcome).toBeNull();
      } else {
        expect(saved.phase).toBe("paused");
        const source = loop ? "stream_repetition_detected" : mode === "fix6 timeout" ? "provider_timeout"
          : mode === "fix6 499" ? "unknown" : "user_stop";
        expect(saved.attempts.at(-1)?.outcome).toMatchObject({
          kind:loop ? "failed" : "dispatch_unknown",
          diagnostic:{source, renewal:"ok", retry:loop ? "blocked":"approval"},
        });
        if (loop) expect(cancelled).toHaveBeenCalledTimes(2);
      }
      return;
    }
    const check = await store.claim(v2Scope, runId, "check");
    await store.updateLease(v2Scope, runId, check, "renew");
    await store.updateLease(v2Scope, runId, check, "stop");
    const abort = new AbortController();
    const save = store.saveAttempts.bind(store);
    vi.spyOn(store, "saveAttempts").mockImplementation(async (...args) => {
      await save(...args);
      const last = args[4].at(-1);
      if (last?.operation === "reflection" && last.outcome?.kind === "response_received"
        && last.outcome.validation?.kind === "accepted") abort.abort();
    });
    const candidate = { key: "new-1", title: "Test", statement: "Pattern with CRLF\r\n", scopeOfClaim: "Current scope",
      nextCheck: "Independent check", reason: "Observed", evidence: [{ eventId: "e", stance: "support", reason: "Cited" }] };
    if (needsPromotion) candidate.evidence.push({ eventId: "e2", stance: "support", reason: "Independent check" });
    const notesCandidate = { ...candidate, key: "new-2", title: "Next check", statement: "Compare a second feature." };
    const reflected = { version: 2, summary: "Review comparison", candidates: needsPromotion ? [candidate, notesCandidate] : [candidate] };
    const raw = "\uFEFF```json\n" + JSON.stringify(reflected).slice(0, -1) + ",}\n```";
    const rejected = JSON.stringify({ version: 2, decision: "ACCEPT", summary: "", extra: "x".repeat(26_000), decisions: [],
      maintenance: [{ destination: "field_guide", intent: "Adjust", priorText: "Missing", sourceIds: ["unknown"] }] });
    const response = (content: string) => ({
      content, finishReason: "stop", usage: {},
      responseEvidence: { version: 1 as const, transportOutcome: "response_finished" as const, boundary: "body_read" as const },
    });
    const guideText = "Compare outline independently.";
    const notesText = "Use an independent second feature.";
    const decisions = !needsPromotion ? [{ key: "new-1", action: "KEEP", assessment: "new", candidate, reason: "Observed" }]
      : [
        { key: "new-1", action: "PROMOTE", assessment: "strengthened", candidate, reason: "Observed",
          promotion: { destination: "field_guide", text: guideText, requiresGuideKeys: [] } },
        { key: "new-2", action: "PROMOTE", assessment: "strengthened", candidate: notesCandidate, reason: "Observed",
          promotion: { destination: "viewer_notes", text: notesText, requiresGuideKeys: ["new-1"] } },
      ];
    const reviewIds = JSON.stringify(frozen.sources.map(source => source.sessionId));
    if (mode === "unknown through all phases" || mode === "loop through all phases") {
      const completedAnalysis = JSON.stringify({ version: 2, decision: "REVISE", summary: "After review", decisions, maintenance: [] });
      const guide = JSON.stringify({ decision: "UPDATE", fieldGuide: guideText, changeSummary: "Added",
        sourceIds: ["s", "s2"], promotedKeys: ["new-1"] });
      const notes = JSON.stringify({ decision: "UPDATE", notes: notesText, changeSummary: "Added",
        sourceIds: ["s", "s2"], promotedKeys: ["new-2"] });
      const responses = [
        ["review", `{"version":1,"action":"DONE","summary":"Review","sourceIds":${reviewIds}}`],
        ["reflection", raw], ["reconsideration", completedAnalysis], ["field_guide", guide], ["viewer_notes", notes],
      ] as const;
      const transport = vi.fn<ProviderChatAttempt>();
      for (const [, receipt] of responses) {
        if (mode === "loop through all phases") transport.mockImplementationOnce(async ({signal,onStreamEvent}) => {
          onStreamEvent!({event:"contentDelta",data:{content:"badanie ".repeat(100)}});
          signal!.throwIfAborted();
          throw new Error("Missing guard abort");
        }).mockResolvedValueOnce(response(receipt));
        else transport.mockRejectedValueOnce(new Error("Connection ended after dispatch")).mockResolvedValueOnce(response(receipt));
      }
      const restart = () => executeDreamingV2({ repository: repository(open()), scope: v2Scope, runId, attempt: transport });
      if (mode === "unknown through all phases") for (const [index, [operation]] of responses.entries()) {
        expect(await restart()).toMatchObject({ state: "uncertain" });
        const before = (await open().get(v2Scope, runId))!;
        expect(before.attempts.at(-1)).toMatchObject({ operation, slot: 0, outcome: { kind: "dispatch_unknown" } });
        expect(transport).toHaveBeenCalledTimes(index * 2 + 1);
        expect(await restart()).toMatchObject({ state: "uncertain" });
        expect(transport).toHaveBeenCalledTimes(index * 2 + 1);
        const awaiting = (await open().get(v2Scope, runId))!;
        await open().approveUnknown(v2Scope, runId, awaiting.revision, "Confirmed one additional attempt");
      }
      expect(await restart()).toMatchObject({ state: "completed" });
      expect(transport).toHaveBeenCalledTimes(10);
      const finished = (await open().get(v2Scope, runId))!;
      expect(finished.attempts.map(item => [item.operation, item.slot])).toEqual(responses.flatMap(([operation]) => [[operation, 0], [operation, 1]]));
      expect((await open().history(v2Scope)).catalog.terminal.map(item => item.lifecycle)).toEqual(["promoted", "promoted"]);
      return;
    }
    const attempt = vi.fn<ProviderChatAttempt>()
      .mockResolvedValueOnce(response(`{"version":1,"action":"DONE","summary":"Review","sourceIds":${reviewIds},}`))
      .mockResolvedValueOnce(response(raw))
      .mockResolvedValueOnce(response(rejected))
      .mockResolvedValueOnce(response(JSON.stringify({ version: 2, decision: "REVISE", summary: "After review",
        decisions, maintenance: [] })));
    const input = { repository: repository(store), scope: v2Scope, runId, attempt };
    await expect(executeDreamingV2Analysis({ ...input, signal: abort.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(attempt).toHaveBeenCalledTimes(2);
    const reopened = open();
    const checkpoint = (await reopened.get(v2Scope, runId))!;
    expect(checkpoint.phase).toBe("paused");
    expect(checkpoint.attempts.at(-1)?.outcome).toMatchObject({
      kind: "response_received", receipt: { text: raw }, validation: { kind: "accepted",
        normalization: { version: 1, operations: ["bom", "fence", "trailing_commas"] } },
    });
    const pauseOnRejection = new AbortController();
    const write = reopened.saveAttempts.bind(reopened);
    vi.spyOn(reopened, "saveAttempts").mockImplementation(async (...args) => {
      await write(...args);
      const last = args[4].at(-1);
      if (last?.operation === "reconsideration" && last.outcome?.kind === "response_received"
        && last.outcome.validation?.kind === "rejected") pauseOnRejection.abort();
    });
    await expect(executeDreamingV2Analysis({ ...input, repository: repository(reopened), signal: pauseOnRejection.signal }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(attempt).toHaveBeenCalledTimes(3);
    const result = await executeDreamingV2Analysis({ ...input, repository: repository(open()) });
    expect(result).toMatchObject({ state: "settled" });
    expect(attempt).toHaveBeenCalledTimes(4);
    expect(attempt.mock.calls[2][0].messages.at(-1)?.content).toContain(canonicalDreamingJson(reflected));
    const retry = attempt.mock.calls[3][0].messages;
    expect(retry.at(-1)?.content).toBe(`Pełna poprzednia odpowiedź:\n${rejected}`);
    expect(retry.at(-2)?.content).toMatch(/Wynik: [0-9]+ \/ 8192 .*przekroczenie [0-9]+/);
    expect(retry.at(-2)?.content).toContain("$.summary");
    expect(retry.at(-2)?.content).toContain("$.maintenance[0].sourceIds[0]");
    const restarted = open();
    expect(await executeDreamingV2Analysis({ ...input, repository: repository(restarted) })).toEqual(result);
    expect(attempt).toHaveBeenCalledTimes(4);
    const history = await restarted.history(v2Scope);
    expect(history.rows).toHaveLength(1);
    expect(history.catalog.active).toHaveLength(needsPromotion ? 2 : 1);
    expect(JSON.parse(history.rows[0].payload).evidence).toHaveLength(needsPromotion ? 4 : 1);
    if (analysisOnly) return;
    if (mode === "no changes") {
      const completed = await executeDreamingV2({ ...input, repository: repository(open()) });
      expect(completed).toMatchObject({ state: "completed", documents: {
        field_guide: { status: "skipped" }, viewer_notes: { status: "skipped" },
      } });
      expect(attempt).toHaveBeenCalledTimes(4);
      if ("source" in fixture) await checkLostDocumentSettlement(fixture, runId, "viewer_notes", "no_change");
      return;
    }
    if (mode === "conflict") {
      if ("source" in fixture) fixture.source.exec(
        "INSERT INTO ai_note_settings (ai_identity_id, capacity_tokens, updated_at) VALUES ('v',2048,'t')",
      );
      else fixture.storage.setItem("rvh.dev.ai_note_settings", JSON.stringify([{ aiIdentityId: "v", capacityTokens: 2048 }]));
      // The route query used by runtime is a mock. The actual store detects the changed base
      // while reserving, so return the same live capacity at the pre-dispatch check.
      const backing = repository(open());
      const changed = { ...backing, getExistingViewerNoteBundle: async () => ({
        settings: { capacityTokens: 2048, activeVersionId: null },
      }) } as unknown as AppRepository;
      const conflict = await executeDreamingV2({ ...input, repository: changed });
      expect(conflict).toMatchObject({ state: "conflict", documents: { field_guide: { status: "conflict" } } });
      expect((await open().get(v2Scope, runId))?.memoryV2?.field_guide?.status).toBe("conflict");
      expect(attempt).toHaveBeenCalledTimes(4);
      return;
    }

    const pauseOnGuide = new AbortController();
    const settle = restarted.settleMemory.bind(restarted);
    vi.spyOn(restarted, "settleMemory").mockImplementation(async (...args) => {
      const result = await settle(...args);
      if (args[3] === "field_guide") pauseOnGuide.abort();
      return result;
    });
    const rawGuide = JSON.stringify({ decision: "UPDATE", fieldGuide: "Added", content: guideText,
      changeSummary: "Added", sourceIds: ["s", "s2"], promotedKeys: ["new-1"] });
    const rawNotes = JSON.stringify({ decision: "UPDATE", notes: notesText, changeSummary: "Added",
      sourceIds: ["s", "s2"], promotedKeys: ["new-2"] });
    if (mode === "blocked dependency") {
      attempt.mockResolvedValueOnce(response(JSON.stringify({ decision: "NO_CHANGE", fieldGuide: null, changeSummary: "Keep",
        sourceIds: [], promotedKeys: [] })));
      const finished = await executeDreamingV2({ ...input, repository: repository(open()) });
      expect(finished).toMatchObject({ state: "completed", documents: {
        field_guide: { status: "no_change", promotedKeys: [] }, viewer_notes: { status: "skipped", promotedKeys: [], blockedPromotionKeys: ["new-2"] },
      } });
      expect(attempt).toHaveBeenCalledTimes(5);
      expect((await open().history(v2Scope)).catalog.active).toHaveLength(2);
      if ("source" in fixture) {
        expect((await open().get(v2Scope, runId))?.memoryV2?.field_guide?.status).toBe("no_change");
        await checkLostDocumentSettlement(fixture, runId, "field_guide", "no_change");
      }
      return;
    }
    if (mode === "repair promotion") {
      const firstRaw = JSON.stringify({ ...JSON.parse(rawGuide), promotedKeys: [] });
      attempt.mockResolvedValueOnce(response(firstRaw)).mockResolvedValueOnce(response(rawGuide)).mockResolvedValueOnce(response(rawNotes));
      const finished = await executeDreamingV2({ ...input, repository: repository(open()) });
      expect(finished).toMatchObject({ state: "completed", documents: { field_guide: { status: "updated", promotedKeys: ["new-1"] } } });
      expect(attempt).toHaveBeenCalledTimes(7);
      expect(attempt.mock.calls[5][0].messages.at(-1)?.content).toContain(firstRaw);
      const reopened = await open().get(v2Scope, runId);
      expect(reopened?.attempts.filter(item => item.operation === "field_guide").map(item => item.slot)).toEqual([0, 1]);
      expect((await open().history(v2Scope)).catalog.terminal.map(item => item.lifecycle)).toEqual(["promoted", "promoted"]);
      return;
    }
    attempt.mockResolvedValueOnce(response(rawGuide)).mockResolvedValueOnce(response(rawNotes));
    if (mode === "rollback") {
      let clearFailure: () => void;
      if ("source" in fixture) {
        fixture.source.exec("CREATE TRIGGER test_fail_guide BEFORE INSERT ON field_guide_versions BEGIN SELECT RAISE(ABORT, 'activation failed'); END;");
        clearFailure = () => { fixture.source.exec("DROP TRIGGER test_fail_guide"); };
      } else {
        const save = fixture.storage.setItem.bind(fixture.storage);
        let failed = false;
        const spy = vi.spyOn(fixture.storage, "setItem").mockImplementation((key, value) => {
          if (!failed && value.includes("memoryV2")) {
            failed = true;
            throw new Error("activation failed");
          }
          save(key, value);
        });
        clearFailure = () => spy.mockRestore();
      }
      await expect(executeDreamingV2({ ...input, repository: repository(open()) })).rejects.toThrow("activation failed");
      expect(attempt).toHaveBeenCalledTimes(5);
      expect((await open().get(v2Scope, runId))?.memoryV2).toBeUndefined();
      expect((await open().history(v2Scope)).catalog.active).toHaveLength(2);
      clearFailure();
    }
    await expect(executeDreamingV2({ ...input, repository: repository(restarted), signal: pauseOnGuide.signal }))
      .rejects.toMatchObject({ name: "AbortError" });
    const partial = await open().get(v2Scope, runId);
    expect(partial?.memoryV2?.field_guide).toMatchObject({ status: "updated", promotedKeys: ["new-1"] });
    expect(partial?.attempts.at(-1)?.outcome).toMatchObject({
      kind: "response_received", receipt: { text: rawGuide },
      validation: { kind: "accepted", normalization: { operations: ["document_alias"] } },
    });
    expect(attempt).toHaveBeenCalledTimes(5);
    if (mode === "consolidation" && "source" in fixture) await checkLostDocumentSettlement(fixture, runId, "field_guide", "updated");

    const finished = await executeDreamingV2({ ...input, repository: repository(open()) });
    expect(finished).toMatchObject({ state: "completed", documents: { viewer_notes: { status: "updated", promotedKeys: ["new-2"] } } });
    expect(attempt.mock.calls[5][0].messages.some(message => message.content === `Rozliczony Field Guide:
${guideText}`)).toBe(true);
    expect(await executeDreamingV2({ ...input, repository: repository(open()) })).toEqual(finished);
    expect(attempt).toHaveBeenCalledTimes(6);
    const committed = await open().history(v2Scope);
    expect(committed.rows.map(row => row.stage)).toEqual([undefined, "field_guide", "viewer_notes"]);
    expect(committed.catalog.active).toEqual([]);
    expect(committed.catalog.terminal.map(item => item.lifecycle)).toEqual(["promoted", "promoted"]);
    const exported = JSON.parse((await dreamingV2Export({ ...input, repository: repository(open()) })).content);
    expect(exported).toMatchObject({ version: 2, state: "complete", attemptsUsed: 6,
      documents: [{ result: { status: "updated" }, promoted: [expect.objectContaining({ lifecycle: "promoted" })] },
        { result: { status: "updated" }, promoted: [expect.objectContaining({ lifecycle: "promoted" })] }] });
    expect(exported.snapshot.preparation.route).not.toHaveProperty("credentialId");
    expect(exported.snapshot.preparation.route).not.toHaveProperty("credentialFingerprint");
    expect(exported.snapshot.preparation.route).not.toHaveProperty("normalizedBaseUrl");
    expect(exported).not.toHaveProperty("owner");

    if (mode === "consolidation" && "source" in fixture) {
      await checkLostDocumentSettlement(fixture, runId, "viewer_notes", "updated");
      emulateSqlite049(fixture.source);
      fixture.source.exec(migrations.find(item => item.file.startsWith("050_"))!.sql);
      expect(await open().history(v2Scope)).toEqual(committed);
      expect(fixture.source.prepare("SELECT COUNT(*) AS count FROM dreaming_v2_document_checkpoints WHERE run_id = ?").get(runId)?.count).toBe(2);
      fixture.source.exec("INSERT INTO controlled_purge_context (id, reason, started_at) VALUES (1, 'test', 't')");
      fixture.source.prepare("DELETE FROM dreaming_runs WHERE id = ?").run(runId);
      expect(fixture.source.prepare("SELECT COUNT(*) AS count FROM dreaming_v2_document_checkpoints WHERE run_id = ?").get(runId)?.count).toBe(0);
    }
  }, backend === "SQLite" ? sqliteV2ReplayTimeoutMs : persistedExecutionTimeoutMs);

  it.each([false, true])("runs the new V2 contract end-to-end, reopens the backend and resumes after Field Guide (partial repair %s)", async repair => {
    const fixture = backend === "SQLite" ? sqliteV2({ skipDiskSync: true }) : browserV2();
    if ("storage" in fixture) fixture.storage.setItem("rvh.dev.ai_identities", JSON.stringify([{ id: "v", profileId: "p", role: "viewer" }]));
    const { open } = fixture;
    const frozen = await v2Snapshot();
    const capabilities: ModelCapabilities = {
      source: "provider", contextTokens: 512_000, maxOutputTokens: 65_536, inputModalities: ["text"], outputModalities: ["text"],
      supportsVision: false, supportsStreaming: false, reasoning: { supported: false, efforts: [], confidence: "unknown" },
      temperature: { supported: false, confidence: "unknown" }, supportedParameters: ["max_tokens"], capturedAt: "t",
    };
    const config = { id: "pc", provider: "custom_openai", credentialId: "credential", credentialFingerprint: "fp", enabled: true };
    const model = { provider: config.provider, providerConfigId: config.id, modelId: "m", route: v2Scope.modelRoute, capabilities };
    const identity = { id: "v", profileId: "p", role: "viewer", routeStatus: "available", provider: config.provider, providerConfigId: "pc",
      credentialFingerprint: "fp", modelId: "m", modelRoute: v2Scope.modelRoute };
    Object.assign(frozen.preparation.route, { credentialId: config.credentialId, normalizedBaseUrl: null,
      capabilities, streamingMode: "non_streaming", customOutputTokenField: null });
    frozen.preparation.lexicon = { ...fieldPerceptionLexicon("pl"), mode: "full" };
    frozen.preparation.reflectionProtocol = 3;
    frozen.preparation.reconsiderationProtocol = 3;
    Object.assign(frozen.preparation.resources, {
      preparationProtocol: 1, executionProtocol: 1, consolidationProtocol: 2, promptContractVersion: 3,
      validatorVersion: 2, decisionPlanVersion: 2, fragmentMapVersion: 1, normalizerVersion: 1, evidenceMergeVersion: 1,
      exportFormatVersion: 3,
      fragmentMaps: {
        field_guide: (await buildDreamingFragmentMap(frozen.preparation.memory.fieldGuide.content, "FG")).map(({ text: _text, ...item }) => item),
        viewer_notes: (await buildDreamingFragmentMap(frozen.preparation.memory.viewerNotes.content, "VN")).map(({ text: _text, ...item }) => item),
      },
      lexiconIndexVersion: 1, timeoutMs: 120_000,
    });
    frozen.preparation.resources.budgets = dreamingV2Paths(frozen).flatMap(path => ([0, 1] as const).map(slot => {
      const requestedOutputTokens = dreamingV2Output(frozen, path.operation, slot);
      const measured = forecastDreamingV2Messages(frozen, path, slot);
      return { operation: path.operation, slot, phasePath: dreamingV2PathId(path), requestedOutputTokens,
        effectiveOutputTokens: requestedOutputTokens, inputTokens: measured.inputTokens, requestBytes: measured.requestBytes,
        replayUnits: measured.replayUnits, requiredContext: measured.inputTokens + requestedOutputTokens + 1024, verified: true,
        settings: resolveGenerationSettings(capabilities, { maxOutputTokens: requestedOutputTokens }),
        timeout: resolveProviderTimeoutPolicy("analytical", 120_000) };
    }));
    const repository = (store: DreamingV2Repository) => ({
      dreamingV2: store, listProfiles: async () => [{ id: "p" }], listProviderConfigs: async () => [config],
      listProviderModels: async () => [model], listAiIdentities: async () => [identity],
      getExistingFieldGuideBundle: async () => {
        if ("source" in fixture) {
          const activeVersion = fixture.source.prepare(
            "SELECT v.id, v.content, v.content_sha256 AS contentSha256 FROM field_guide_settings s JOIN field_guide_versions v ON v.id = s.active_version_id WHERE s.ai_identity_id = 'v'",
          ).get();
          return activeVersion ? { settings: { activeVersionId: activeVersion.id, capacityTokens: 2048 }, activeVersion } : null;
        }
        return new BrowserFieldGuideRepository({ storage: new AtomicDreamingMemoryStorage(fixture.storage).storage }).getExistingFieldGuideBundle("v");
      },
      getExistingViewerNoteBundle: async () => {
        if ("source" in fixture) {
          const activeVersion = fixture.source.prepare(
            "SELECT v.id, v.content, v.content_sha256 AS contentSha256 FROM ai_note_settings s JOIN ai_note_versions v ON v.id = s.active_version_id WHERE s.ai_identity_id = 'v'",
          ).get();
          return activeVersion ? { settings: { activeVersionId: activeVersion.id, capacityTokens: 1024 }, activeVersion } : null;
        }
        return new BrowserAiCenterRepository({ storage: new AtomicDreamingMemoryStorage(fixture.storage).storage }).getExistingViewerNoteBundle("v");
      },
    } as unknown as AppRepository);
    const response = (content: string) => ({ content, finishReason: "stop", usage: {},
      responseEvidence: { version: 1 as const, transportOutcome: "response_finished" as const, boundary: "body_read" as const } });
    const candidate1 = { key: "new-1", title: "Guide pattern", statement: "A guide pattern.", scopeOfClaim: "Current source",
      nextCheck: "Check again", evidence: [
        { eventId: "e", stance: "support", reason: "Observed" },
        { eventId: "e", stance: "support", reason: "Also observed" },
      ] };
    const candidate2 = { ...candidate1, key: "new-2", title: "Notes pattern", statement: "A notes pattern." };
    const attempt = vi.fn<ProviderChatAttempt>()
      .mockResolvedValueOnce(response('{"version":1,"action":"DONE","summary":"Review","sourceIds":["s"]}'))
      .mockResolvedValueOnce(response(JSON.stringify({ version: 3, summary: "Reflection", candidates: repair ? [candidate1, candidate2, { ...candidate1, key: "new-3" }, { ...candidate2, key: "new-4" }] : [candidate1, candidate2] })))
      .mockResolvedValueOnce(response(JSON.stringify({ version: 3, decision: "ACCEPT", summary: "Plan", maintenance: [], decisions: [
        { key: "new-1", action: "PROMOTE", assessment: "strengthened",
          promotion: { destination: "field_guide", text: "Exact guide promotion.", requiresGuideKeys: [] } },
        { key: "new-2", action: "PROMOTE", assessment: "strengthened",
          promotion: { destination: "viewer_notes", text: "Exact notes promotion.", requiresGuideKeys: ["new-1"] } },
        ...(repair ? [
          { key: "new-3", action: "PROMOTE", assessment: "new", promotion: { destination: "field_guide", text: "More guide.", requiresGuideKeys: [] } },
          { key: "new-4", action: "PROMOTE", assessment: "new", promotion: { destination: "viewer_notes", text: "More notes.", requiresGuideKeys: ["new-3"] } },
        ] : []),
      ] })));
    for (const [first, second] of [["new-1", "new-3"], ["new-2", "new-4"]]) {
      const insert = (key: string, after: string | null = null) => ({ op: "insertPromotion", key, after });
      attempt.mockResolvedValueOnce(response(JSON.stringify({ version: 2, summary: "Placement",
        operations: repair ? [insert(first), insert(second, "unknown")] : [insert(first)] })));
      if (repair) attempt.mockResolvedValueOnce(response(JSON.stringify({ version: 2, summary: "Fix", operations: [insert(second)] })));
    }
    const guideKeys = repair ? ["new-1", "new-3"] : ["new-1"];
    const noteKeys = repair ? ["new-2", "new-4"] : ["new-2"];
    const runId = `fix1-new-${backend.toLowerCase()}`;
    const start = open();
    await start.create(v2Scope, runId, frozen);
    const restart = new AbortController();
    await expect(executeDreamingV2({ repository: repository(start), scope: v2Scope, runId, attempt,
      signal: restart.signal, onRun: run => {
        const last = run.attempts.at(-1);
        if (last?.operation === "reflection" && last.outcome?.kind === "response_received"
          && last.outcome.validation?.kind === "accepted") restart.abort();
      } })).rejects.toMatchObject({ name: "AbortError" });
    expect(attempt).toHaveBeenCalledTimes(2);
    const initial = open();
    const pause = new AbortController();
    const originalSettle = initial.settleMemory.bind(initial);
    vi.spyOn(initial, "settleMemory").mockImplementation(async (...args) => {
      const result = await originalSettle(...args);
      if (args[3] === "field_guide") pause.abort();
      return result;
    });
    const input = { repository: repository(initial), scope: v2Scope, runId, attempt };
    await expect(executeDreamingV2({ ...input, signal: pause.signal })).rejects.toMatchObject({ name: "AbortError" });
    const afterRestart = open();
    expect((await afterRestart.get(v2Scope, runId))?.memoryV2?.field_guide).toMatchObject({
      status: "updated", promotedKeys: guideKeys, deferred: [],
    });
    const finished = await executeDreamingV2({ ...input, repository: repository(afterRestart) });
    expect(finished).toMatchObject({ state: "completed", documents: {
      field_guide: { status: "updated", promotedKeys: guideKeys },
      viewer_notes: { status: "updated", promotedKeys: noteKeys },
    } });
    expect(attempt).toHaveBeenCalledTimes(repair ? 7 : 5);
    const finalRun = await open().get(v2Scope, runId);
    const { dreamingV2Export } = await import("../exports/dreaming");
    const exported = JSON.parse((await dreamingV2Export({ ...input, repository: repository(open()) })).content);
    expect(exported.state).toBe("complete");
    expect(exported.attempts).toEqual(finalRun?.attempts);
    expect(exported.attempts[1].outcome.validation.normalization.operations).toEqual(["evidence_merge"]);
    expect(exported.settlements[0].result.evidence).toHaveLength(repair ? 4 : 2);
    expect(exported.reflection.candidates[0].evidence).toEqual([
      { eventId: "e", stance: "support", reason: "Observed Also observed" },
    ]);
    expect(attempt.mock.calls[2][0].messages.at(-1)?.content).toContain("Observed Also observed");
    const saved = repository(open());
    expect((await saved.getExistingFieldGuideBundle("v"))?.activeVersion?.content).toContain("Exact guide promotion.");
    expect((await saved.getExistingViewerNoteBundle("v"))?.activeVersion?.content).toContain("Exact notes promotion.");
    if (repair && finalRun) {
      for (const stage of ["field_guide", "viewer_notes"] as const) {
        const attempts = structuredClone(finalRun.attempts);
        const outcome = attempts.find(entry => entry.operation === stage && entry.slot === 1)?.outcome;
        if (outcome?.kind !== "response_received" || outcome.validation?.kind !== "accepted"
          || !outcome.validation.repair) throw new Error("Missing partial repair checkpoint");
        const { validation } = outcome;
        expect(validation.acceptedSha256).not.toBe(validation.normalization?.canonicalSha256);
        expect(validation.repair?.refs).toEqual([-1, 0]);
        validation.repair!.refs.reverse();
        await expect(assertDreamingV2Ledger(attempts, finalRun.ownerEpoch, finalRun.snapshot)).rejects.toThrow(/checkpoint/);
        validation.repair!.refs = [-1, 0];
        validation.repair!.firstRawSha256 = "0".repeat(64);
        await expect(assertDreamingV2Ledger(attempts, finalRun.ownerEpoch, finalRun.snapshot)).rejects.toThrow(/repair binding/);
      }
    }
    expect(finalRun?.attempts.map(item => item.operation)).toEqual(["review", "reflection", "reconsideration",
      ...(repair ? ["field_guide", "field_guide", "viewer_notes", "viewer_notes"] : ["field_guide", "viewer_notes"])]);
    expect((await open().history(v2Scope)).catalog.terminal.map(item => item.lifecycle)).toEqual(Array(repair ? 4 : 2).fill("promoted"));
  }, backend === "SQLite" ? sqliteV2ReplayTimeoutMs : persistedExecutionTimeoutMs);

  it("persists a preflight refusal without reserving any new attempt", async () => {
    const { open } = setup();
    const store = open();
    const id = "refused";
    await store.create(v2Scope, id, await v2Snapshot());
    const lease = await store.claim(v2Scope, id, "owner");
    await store.updateLease(v2Scope, id, lease, "stop", "complete_reply_exceeds_budget");
    const reopened = open();
    expect(await reopened.get(v2Scope, id)).toMatchObject({
      preflightRefusal: "complete_reply_exceeds_budget", phase: "paused", attempts: [],
    });
    await expect(reopened.claim(v2Scope, id, "new-owner")).rejects.toThrow("unavailable");
  }, persistedExecutionTimeoutMs);

  it("fences a prepared V2 reservation after the Notes capacity changes", async () => {
    const fixture = setup();
    const runs = fixture.open();
    const frozen = await v2Snapshot();
    frozen.preparation.resources.preparationProtocol = 1;
    const reserve = async (id: string) => {
      const current = (await runs.get(v2Scope, id))!;
      return runs.saveAttempts(v2Scope, id, { owner: current.owner!, epoch: current.ownerEpoch }, current.revision,
        [{ operation: "review", turn: 0, slot: 0, ownerEpoch: current.ownerEpoch, contractSha256, outcome: null }]);
    };
    for (const id of ["unchanged", "changed"]) {
      await runs.create(v2Scope, id, frozen);
      await runs.claim(v2Scope, id, "test-owner");
    }
    await reserve("unchanged");
    if ("source" in fixture) {
      fixture.source.exec("INSERT INTO ai_note_settings (ai_identity_id, capacity_tokens, updated_at) VALUES ('v', 2048, 't')");
    } else {
      fixture.storage.setItem("rvh.dev.ai_identities", JSON.stringify([{ id: "v", profileId: "p", role: "viewer" }]));
      fixture.storage.setItem("rvh.dev.ai_note_settings", JSON.stringify([{ aiIdentityId: "v", capacityTokens: 2048 }]));
    }
    await expect(reserve("changed")).rejects.toThrow();
    expect((await fixture.open().get(v2Scope, "changed"))?.attempts).toEqual([]);
  });

  it("reopens receipts, publishes a catalog once and rejects a competing stale catalog", async () => {
    const { open } = setup();
    const runs = open();
    const first = await stageV2(runs, "first", [hypothesis]);
    const second = await stageV2(runs, "second", [{ ...hypothesis, id: "h2" }]);
    const restored = open();
    expect((await restored.get(v2Scope, "first"))?.attempts).toEqual(first.current.attempts);
    const tampered = structuredClone(first.current.attempts);
    const received = tampered.at(-1)?.outcome;
    if (received?.kind !== "response_received") throw new Error("Missing fixture receipt");
    received.receipt.text = "replacement";
    received.receipt.rawSha256 = await sha256Text("replacement");
    await expect(restored.saveAttempts(v2Scope, "first", first.lease, first.current.revision, tampered)).rejects.toThrow();
    await expect(restored.settle(v2Scope, "first", first.lease, first.current.revision, {
      ...first.plan, revisions: [{ ...hypothesis, statement: "superseded plan" }],
    })).rejects.toThrow("accepted plan");
    const result = await restored.settle(v2Scope, "first", first.lease, first.current.revision, first.plan);
    expect(await open().settle(v2Scope, "first", first.lease, first.current.revision, first.plan)).toEqual(result);
    await expect(open().settle(v2Scope, "second", second.lease, second.current.revision, second.plan)).rejects.toThrow("catalog changed");
    const { catalog, rows } = await open().history(v2Scope);
    expect(rows).toHaveLength(1);
    expect(catalog).toMatchObject({ revision: 1, active: [hypothesis] });
    expect(await open().get({ ...v2Scope, language: "en" }, "first")).toBeNull();
    expect((await open().history({ ...v2Scope, language: "en" })).catalog.revision).toBe(0);
    await expect(open().history({ ...v2Scope, profileId: "other" })).rejects.toThrow("scope");
  }, persistedExecutionTimeoutMs);

  it("settles an empty plan without inventing a catalog revision", async () => {
    const { open } = setup();
    const staged = await stageV2(open(), "empty", []);
    const row = await open().settle(v2Scope, "empty", staged.lease, staged.current.revision, staged.plan);
    expect(row.resultRevision).toBe(0);
    expect(row.resultSha256).toBe(row.baseSha256);
    expect((await open().history(v2Scope)).rows).toHaveLength(1);
  }, persistedExecutionTimeoutMs);
});

it("retains V2 SQLite state after backup and purges the forgotten source without breaking V1", async () => {
  const fixture = sqliteV2();
  const legacy = new DreamingRuns(fixture.reopen());
  await legacy.create(scope, "legacy", snapshot);
  const staged = await stageV2(fixture.open(), "run", [hypothesis]);
  await fixture.open().settle(v2Scope, "run", staged.lease, staged.current.revision, staged.plan);
  expect((await legacy.list(scope)).map(run => run.id)).toEqual(["legacy"]);
  const path = `${fixture.path}.restored`;
  await backup(fixture.source, path);
  const restored = new DatabaseSync(path);
  cleanup.push(() => restored.close());
  const recovered = fixture.open(restored);
  expect((await recovered.history(v2Scope)).catalog.active).toEqual([hypothesis]);
  expect((await recovered.get(v2Scope, "run"))?.snapshotSha256).toBe(staged.current.snapshotSha256);
  expect(() => fixture.source.exec("UPDATE dreaming_hypothesis_settlements SET payload = '{}'")).toThrow("immutable");
  expect(() => fixture.source.exec("DELETE FROM dreaming_hypothesis_settlements")).toThrow("requires a run purge");
  expect(() => fixture.source.exec("DELETE FROM dreaming_hypothesis_checkpoints")).toThrow("requires a run purge");
  expect(() => fixture.source.exec("DELETE FROM dreaming_runs WHERE id = 'run'")).toThrow("requires controlled purge");
  fixture.source.exec("INSERT INTO controlled_purge_context (id, reason, started_at) VALUES (1, 'test', 't'); DELETE FROM session_events WHERE id='e';");
  expect((await fixture.open().history(v2Scope)).rows).toEqual([]);
  expect(await fixture.open().get(v2Scope, "run")).toBeNull();
  expect(await legacy.get(scope, "legacy")).toBeNull();
  expect(fixture.source.prepare("SELECT COUNT(*) AS remaining FROM dreaming_hypothesis_checkpoints").get()?.remaining).toBe(0);
}, persistedExecutionTimeoutMs);

it("does not publish a half-settlement when Browser atomic storage is full", async () => {
  const fixture = browserV2();
  const staged = await stageV2(fixture.open(), "run", [hypothesis]);
  fixture.failWrite(true);
  await expect(fixture.open().settle(v2Scope, "run", staged.lease, staged.current.revision, staged.plan)).rejects.toThrow("Quota");
  expect((await fixture.open().history(v2Scope)).rows).toEqual([]);
  expect((await fixture.open().get(v2Scope, "run"))?.attempts).toEqual(staged.current.attempts);
  fixture.failWrite(false);
  await expect(fixture.open().settle(v2Scope, "run", staged.lease, staged.current.revision, staged.plan)).resolves.toMatchObject({ resultRevision: 1 });
});

it("keeps the fixed V2 registry SQL aligned across TypeScript and Rust", () => {
  const native = readFileSync("src-tauri/src/database.rs", "utf8");
  expect(native.match(/Self::DreamingV2UpdateRun => "([^"]+)",/)?.[1]).toBe(DREAMING_V2_UPDATE_SQL);
  expect(native.match(/Self::DreamingV2Settle => "([^"]+)",/)?.[1]).toBe(DREAMING_V2_SETTLE_SQL);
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

it("fences settlement after either SQLite memory capacity changes", async () => {
  const fixture = sqliteV2();
  const staged = await stageV2(fixture.open(), "run", [hypothesis]);
  fixture.source.exec("INSERT INTO ai_note_settings (ai_identity_id, capacity_tokens, updated_at) VALUES ('v', 2048, 't')");
  await expect(fixture.open().settle(v2Scope, "run", staged.lease, staged.current.revision, staged.plan)).rejects.toThrow("unauthorized");
  expect((await fixture.open().history(v2Scope)).rows).toEqual([]);
});

it("recovers a committed Browser V2 settlement after an acknowledgement is lost", async () => {
  const fixture = browserV2();
  const staged = await stageV2(fixture.open(), "run", [hypothesis]);
  fixture.loseAcknowledgement();
  const result = await fixture.open().settle(v2Scope, "run", staged.lease, staged.current.revision, staged.plan);
  expect(result.resultRevision).toBe(1);
  expect((await fixture.open().history(v2Scope)).rows).toHaveLength(1);
});

function removeSqliteHistory(database: DatabaseSync, runIds: string[], loseCheckpoints = false) {
  function remove(table: "settlements" | "checkpoints", guard: string) {
    const query = database.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(guard)?.sql;
    if (typeof query !== "string") throw new Error("Missing corruption-test guard.");
    // Mimic damage that bypasses ordinary SQL, then restore the required schema.
    database.exec(`DROP TRIGGER ${guard}`);
    const deletion = database.prepare(`DELETE FROM dreaming_hypothesis_${table} WHERE run_id = ?`);
    for (const id of runIds) deletion.run(id);
    database.exec(query);
  }
  remove("settlements", "dreaming_v2_settlement_delete_guard");
  if (loseCheckpoints) remove("checkpoints", "dreaming_v2_checkpoint_delete_guard");
}

async function truncateBrowserHistory(storage: Storage, prefixLength: number) {
  const atomic = new AtomicDreamingMemoryStorage(storage);
  const key = dreamingHypothesisKey(v2Scope);
  if (!prefixLength) {
    atomic.storage.removeItem(key);
    return;
  }
  const { rows } = JSON.parse(atomic.storage.getItem(key)!) as { rows: DreamingV2SettlementRow[] };
  rows.splice(prefixLength);
  // A physically valid prefix can retain a valid envelope hash.
  atomic.storage.setItem(key, canonicalDreamingJson({ rows, sha256: await sha256Text(canonicalDreamingJson(rows)) }));
}

describe.each([["SQLite", sqliteV2], ["Browser", browserV2]] as const)("%s Dreaming V2 history protection", (_name, setup) => {
  it.each(["first settlement", "no_change", "retained later snapshot", "valid prefix"] as const)(
    "fails closed after losing %s history", async scenario => {
      const fixture = setup();
      const { open } = fixture;
      await open().create(v2Scope, "unclaimed", await v2Snapshot());
      const active = await stageV2(open(), "active", []);
      const first = await stageV2(open(), "first", scenario === "no_change" ? [] : [hypothesis]);
      const firstRow = await open().settle(v2Scope, "first", first.lease, first.current.revision, first.plan);
      if (scenario === "retained later snapshot") {
        const { catalog } = await open().history(v2Scope);
        await open().create(v2Scope, "witness", { ...await v2Snapshot(), hypotheses: catalog });
      }
      const idToLose = scenario === "valid prefix" ? "tail" : "first";
      if (scenario === "valid prefix") {
        const tail = await stageV2(open(), "tail", []);
        await open().settle(v2Scope, "tail", tail.lease, tail.current.revision, tail.plan);
      }
      if ("source" in fixture) {
        removeSqliteHistory(fixture.source, [idToLose], scenario === "retained later snapshot");
      } else {
        await truncateBrowserHistory(fixture.storage, scenario === "valid prefix" ? 1 : 0);
        if (scenario === "retained later snapshot") {
          const atomic = new AtomicDreamingMemoryStorage(fixture.storage);
          const key = `rvh.dev.dreaming_run:${first.current.id}`;
          const { integrity: _integrity, settlementSha256: _checkpoint, ...run } = JSON.parse(atomic.storage.getItem(key)!);
          atomic.storage.setItem(key, JSON.stringify({ ...run, integrity: await sha256Text(JSON.stringify(run)) }));
        }
      }
      const reopened = open();
      const incomplete = /Incomplete Dreaming V2 hypothesis history/;
      await expect(reopened.history(v2Scope)).rejects.toThrow(incomplete);
      await expect(reopened.get(v2Scope, "active")).rejects.toThrow(incomplete);
      await expect(reopened.create(v2Scope, "cannot-create", await v2Snapshot())).rejects.toThrow(incomplete);
      await expect(reopened.claim(v2Scope, "unclaimed", "owner")).rejects.toThrow(incomplete);
      await expect(reopened.saveAttempts(v2Scope, "active", active.lease, active.current.revision,
        [...active.current.attempts, { ...slot0, turn: 1, contractSha256, ownerEpoch: active.lease.epoch, outcome: null }]))
        .rejects.toThrow(incomplete);
      await expect(reopened.settle(v2Scope, "active", active.lease, active.current.revision, active.plan)).rejects.toThrow(incomplete);
      await expect(reopened.settle(v2Scope, "first", first.lease, first.current.revision, first.plan)).rejects.toThrow(incomplete);
      expect((await reopened.history({ ...v2Scope, language: "en" })).catalog.revision).toBe(0);
      expect((await reopened.history({ ...v2Scope, viewerId: "other-viewer" })).catalog.revision).toBe(0);
      if ("source" in fixture) {
        const saved = fixture.source.prepare("SELECT snapshot_json FROM dreaming_runs WHERE id = 'unclaimed'").get();
        expect(saved?.snapshot_json).toBe(canonicalDreamingJson(await v2Snapshot()));
        expect(fixture.source.prepare("SELECT COUNT(*) AS runs FROM dreaming_runs WHERE id = 'cannot-create'").get()?.runs).toBe(0);
        const io = sqliteIo(fixture.source);
        const rawStore = new SqliteDreamingV2Store(io);
        await expect(rawStore.insert({ ...active.current, id: "cannot-insert-directly",
          revision: 0, owner: null, ownerEpoch: 0, expiresAt: 0, phase: "paused", attempts: [] })).rejects.toThrow(incomplete);
        await expect(rawStore.replace({ ...active.current, revision: active.current.revision + 1 },
          active.current)).rejects.toThrow(incomplete);
        await expect(rawStore.settle(active.current, { ...firstRow, runId: "active" })).rejects.toThrow(incomplete);
      }
    }, persistedExecutionTimeoutMs);
});

it("rejects a SQLite backup missing a V2 receipt even when its schema is intact", async () => {
  const fixture = sqliteV2();
  const first = await stageV2(fixture.open(), "settled", []);
  await fixture.open().settle(v2Scope, "settled", first.lease, first.current.revision, first.plan);
  const damagedPath = `${fixture.path}.damaged`;
  await backup(fixture.source, damagedPath);
  const damaged = new DatabaseSync(damagedPath);
  cleanup.push(() => damaged.close());
  removeSqliteHistory(damaged, ["settled"]);
  await expect(fixture.open(damaged).history(v2Scope)).rejects.toThrow("Incomplete Dreaming V2 hypothesis history");
  expect((await fixture.open().history(v2Scope)).rows).toHaveLength(1);
});

it("adds checkpoints to intact 045 settlements while preserving their original receipt and snapshot bytes", async () => {
  const fixture = sqliteV2();
  const staged = await stageV2(fixture.open(), "settled", []);
  const row = await fixture.open().settle(v2Scope, "settled", staged.lease, staged.current.revision, staged.plan);
  // Remove only the objects introduced by 046 to reproduce the deployed 045 schema.
  fixture.source.exec(`
    DROP TRIGGER dreaming_v2_record_checkpoint;
    DROP TRIGGER dreaming_v2_checkpoint_immutable;
    DROP TRIGGER dreaming_v2_checkpoint_delete_guard;
    DROP TRIGGER dreaming_v2_settlement_delete_guard;
    DROP TRIGGER dreaming_v2_run_delete_guard;
    DROP TRIGGER dreaming_v2_check_history_before_insert;
    DROP TRIGGER dreaming_v2_check_history_before_progress;
    DROP TRIGGER dreaming_v2_check_history_before_settlement;
    DROP VIEW dreaming_v2_incomplete_history;
    DROP TABLE dreaming_hypothesis_checkpoints;
  `);
  const before = fixture.source.prepare("SELECT snapshot_json, progress_json FROM dreaming_runs WHERE id = 'settled'").get();
  const migration = migrations.find(item => item.file.startsWith("046_"))!;
  fixture.source.exec(migration.sql);
  expect(fixture.source.prepare("SELECT snapshot_json, progress_json FROM dreaming_runs WHERE id = 'settled'").get()).toEqual(before);
  expect(fixture.source.prepare("SELECT payload_sha256 FROM dreaming_hypothesis_checkpoints WHERE run_id = 'settled'").get()?.payload_sha256).toBe(row.sha256);
  expect(await fixture.open().settle(v2Scope, "settled", staged.lease, staged.current.revision, staged.plan)).toEqual(row);
}, persistedExecutionTimeoutMs);

it("SQLite admits FIX7 snapshots while rejecting mixed contracts and stale catalogs", async () => {
  const { source } = sqliteV2();
  const frozen = await v2Snapshot();
  Object.assign(frozen.preparation, { reflectionProtocol: 3, reconsiderationProtocol: 3 });
  const resources = frozen.preparation.resources;
  Object.assign(resources, {
    consolidationProtocol: 3, promptContractVersion: 4, validatorVersion: 3, decisionPlanVersion: 2,
    fragmentMapVersion: 2, exportFormatVersion: 4, aliasMapVersion: 1,
    fragmentMaps: { field_guide: [], viewer_notes: [] },
  });
  const insert = async (id: string) => {
    const raw = canonicalDreamingJson(frozen);
    const progress = JSON.stringify({ phase: "paused", owner: null, ownerEpoch: 0, expiresAt: 0, attempts: [] });
    source.prepare("INSERT INTO dreaming_runs VALUES (?,'p','v',0,?,?,'t',?)")
      .run(id, raw, await sha256Text(raw), progress);
  };
  await insert("fix7");
  Object.assign(resources, { promptContractVersion: 3 });
  await expect(insert("mixed")).rejects.toThrow("Invalid or stale Dreaming V2 snapshot");
  Object.assign(resources, { promptContractVersion: 4 });
  frozen.hypotheses.revision++;
  await expect(insert("stale")).rejects.toThrow("Invalid or stale Dreaming V2 snapshot");
});
