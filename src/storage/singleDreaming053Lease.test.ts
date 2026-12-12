import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { sha256Text } from "../application/sha256";
import { singleDreaming053ExecutionRepository } from "../dreaming/singleDreaming053Compatibility";
import type { AppRepository } from "./repository";
import { SqliteSingleDreaming053Store } from "./sqlite/singleDreaming053Store";

it.each([1, 2] as const)("Dreaming V%i rejects a stale takeover without changing SQLite", async (version) => {
  const database = new DatabaseSync(":memory:");
  try {
    database.exec(`
      CREATE TABLE dreaming_runs (
        id TEXT PRIMARY KEY, profile_id TEXT, viewer_id TEXT, revision INTEGER,
        snapshot_json TEXT, snapshot_sha256 TEXT, created_at TEXT, progress_json TEXT
      );
      CREATE TABLE profiles (id TEXT PRIMARY KEY, archived_at TEXT);
      INSERT INTO profiles VALUES ('profile', NULL);
      CREATE TABLE dreaming_memory_bases (
        run_id TEXT, guide_id TEXT, notes_id TEXT, snapshot_json TEXT,
        guide_capacity INTEGER, notes_capacity INTEGER
      );
      CREATE TABLE field_guide_versions (id TEXT, content_sha256 TEXT, content TEXT);
      CREATE TABLE ai_note_versions (id TEXT, content_sha256 TEXT, content TEXT);
      CREATE TABLE dreaming_single_guide_live (run_id TEXT);
    `);
    const bind = (values: unknown[]) => Object.fromEntries(
      values.map((value, index) => [`$${index + 1}`, value as SQLInputValue]),
    );
    let now = 100_000;
    const store = new SqliteSingleDreaming053Store({
      async assertWritable053() {},
      async select<T>(sql: string, values: unknown[]) {
        return database.prepare(sql).all(bind(values)) as T;
      },
      async fixedWrite(sql, values) {
        return { rowsAffected: Number(database.prepare(sql).run(bind(values)).changes) };
      },
    }, () => now);
    vi.spyOn(store, "hypothesisHistory").mockResolvedValue([]);
    vi.spyOn(store, "v2MemoryResult").mockResolvedValue(null);
    const scope = { profileId: "profile", viewerId: "viewer" };
    const id = "run";
    const document = { versionId: null, content: "", sha256: await sha256Text(""), capacityTokens: 2048 };
    await store.insert(scope, id, {
      version, fieldGuideContractVersion: 2, language: "en", modelRoute: "openrouter:model",
      sources: [{ sessionId: "session", eventId: "event", text: "Evidence" }],
      fieldGuideVersionId: null, viewerNotesVersionId: null,
      preparation: {
        route: {
          provider: "openrouter", providerConfigId: "provider", credentialFingerprint: "fingerprint",
          modelId: "model", normalizedBaseUrl: null,
        },
        memory: { fieldGuide: document, viewerNotes: { ...document, capacityTokens: 1024 } },
      },
    });
    const first = await store.claim(scope, id, "original");
    now = first.progress.expiresAt + 1;
    const realClaim = store.claim.bind(store);
    const claim = vi.spyOn(store, "claim").mockImplementationOnce(async (scope, id, owner, expectedRevision) => {
      const competing = await realClaim(scope, id, "competing");
      await store.pause(scope, id, competing.revision, "competing", competing.progress.ownerEpoch);
      return realClaim(scope, id, owner, expectedRevision);
    });
    const repository = await singleDreaming053ExecutionRepository({
      singleDreaming053: store,
      singleFieldGuide: {},
      getFieldGuideStorageContractVersion: async () => 2,
    } as unknown as AppRepository);
    const ledger = version === 1 ? repository.dreaming : repository.dreamingV2;
    const adapter = Reflect.get(ledger!, "store");
    const previous = await adapter.get({ ...scope, modelRoute: "openrouter:model", language: "en" }, id);
    const proposed = {
      ...previous,
      owner: "stale", phase: "running", expiresAt: now + 30_000,
      ownerEpoch: previous.ownerEpoch + 1, revision: previous.revision + 1,
    };
    const expected = version === 1 ? previous.revision : previous;

    expect(await adapter.replace({ ...proposed, revision: proposed.revision + 1 }, expected)).toBe(false);
    expect(claim).not.toHaveBeenCalled();
    expect(await adapter.replace(proposed, expected)).toBe(false);
    expect(await store.read(scope, id)).toMatchObject({
      revision: first.revision + 2,
      progress: { owner: null, ownerEpoch: first.progress.ownerEpoch + 1, phase: "paused" },
    });
  } finally {
    database.close();
  }
});
