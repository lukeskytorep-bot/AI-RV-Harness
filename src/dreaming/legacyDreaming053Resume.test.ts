import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { sha256Text } from "../application/sha256";
import type { AppRepository } from "../storage/repository";
import { SqliteSingleDreaming053Store } from "../storage/sqlite/singleDreaming053Store";
import { openLegacyDreaming053Resume } from "./legacyDreaming053Resume";
import { singleDreaming053ExecutionRepository } from "./singleDreaming053Compatibility";
import { canonicalDreamingJson, makeHypothesisCatalog } from "./v2StorageContract";

it.each([1, 2] as const)("opens a frozen V%i run with only its original archived counterpart", async version => {
  const database = new DatabaseSync(":memory:");
  try {
    database.exec(`
      CREATE TABLE dreaming_runs (
        id TEXT PRIMARY KEY, profile_id TEXT, viewer_id TEXT, revision INTEGER, snapshot_json TEXT,
        snapshot_sha256 TEXT, created_at TEXT, progress_json TEXT
      );
      CREATE TABLE dreaming_single_guide_live (run_id TEXT);
      CREATE TABLE dreaming_memory_settlements (
        run_id TEXT, stage TEXT, status TEXT, version_id TEXT, plan_json TEXT
      );
      INSERT INTO dreaming_single_guide_live VALUES ('run');
    `);
    const scope = { profileId: "profile", viewerId: "viewer" };
    const selected = {
      id: "guide-en", aiIdentityId: scope.viewerId, legacyLanguage: "en", isArchived: false,
      content: "Original Guide", contentSha256: await sha256Text("Original Guide"),
      capacityTokensAtCreation: 2048, createdAt: "t",
    };
    const archived = {
      ...selected, id: "guide-pl", legacyLanguage: "pl", isArchived: true,
      content: "Oryginalny zapis", contentSha256: await sha256Text("Oryginalny zapis"),
    };
    const active = {
      identityId: scope.viewerId, activeVersion: selected, versions: [selected], activationEvents: [],
      settings: { activeVersionId: selected.id, capacityTokens: 2048 },
    };
    const empty = { content: "", sha256: await sha256Text("") };
    const snapshot = {
      version, modelRoute: "openrouter:model", language: "pl", fieldGuideLanguage: "en",
      fieldGuideVersionId: selected.id, viewerNotesVersionId: null,
      sources: [{ sessionId: "s", eventId: "e", text: "Evidence", sha256: await sha256Text("Evidence") }],
      preparation: {
        version,
        ...(version === 2 ? { reflectionProtocol: 2, reconsiderationProtocol: 2 } : {}),
        route: { modelId: "model" }, lexicon: empty,
        memory: {
          fieldGuide: { versionId: selected.id, content: selected.content, sha256: selected.contentSha256, capacityTokens: 2048 },
          viewerNotes: { ...empty, versionId: null, capacityTokens: 1024 },
          guideBases: { pl: archived.id, en: selected.id },
          guideHashes: { pl: archived.contentSha256, en: selected.contentSha256 },
        },
        resources: {
          ...(version === 2 ? { executionProtocol: 1, preparationProtocol: 1 } : {}),
          reviewProtocol: 1, lexiconIndexVersion: 1, fullSessionRead: false,
          maxReviewTurns: 4, maxDispatches: version === 1 ? 12 : 16, slotsPerOperation: 2,
          maxReviewResultTokens: 2048, timeoutMs: 1000, sourceBatches: [["s"]],
        },
      },
      ...(version === 2 ? { hypotheses: await makeHypothesisCatalog(0, [], []) } : {}),
    };
    const raw = version === 1 ? JSON.stringify(snapshot) : canonicalDreamingJson(snapshot);
    const hash = await sha256Text(raw);
    database.prepare(`INSERT INTO dreaming_runs VALUES ('run','profile','viewer',2,?,?,'t',?)`)
      .run(raw, hash, JSON.stringify({ phase: "paused", owner: null, ownerEpoch: 1, expiresAt: 0, attempts: [] }));
    const fixedWrite = vi.fn(async () => { throw Error("Legacy preflight must not write."); });
    const writer = new SqliteSingleDreaming053Store({
      async assertWritable053() {},
      async select<T>(sql: string, values: unknown[]) {
        const bound = Object.fromEntries(values.map((value, index) => [`$${index + 1}`, value as SQLInputValue]));
        return database.prepare(sql).all(bound) as T;
      },
      fixedWrite,
    });
    const historical = vi.fn(async (_id: string, versionId: string) => versionId === selected.id ? selected : archived);
    const guide = vi.fn(async () => active);
    const repository = {
      singleDreaming053: writer,
      singleFieldGuide: { getHistoricalFieldGuideVersion: historical, getExistingFieldGuideBundle: guide },
      getExistingViewerNoteBundle: async () => null,
      getFieldGuideStorageContractVersion: async () => 2,
    } as unknown as AppRepository;
    const [summary] = await writer.listLegacy(scope);
    expect(summary.resumeCandidate).toBe(true);
    await expect(writer.read(scope, "run")).rejects.toThrow("incompatible Dreaming snapshot");
    const { run, compatibility } = await openLegacyDreaming053Resume(repository, summary);
    expect(run).toMatchObject({ snapshot, snapshotSha256: hash, revision: 2 });
    const bridge = await singleDreaming053ExecutionRepository(repository, compatibility);
    expect((await bridge.getExistingFieldGuideBundle(scope.viewerId, "pl"))?.activeVersion)
      .toMatchObject({ id: archived.id, content: archived.content });
    expect((await bridge.getExistingFieldGuideBundle(scope.viewerId, "en"))?.activeVersion)
      .toMatchObject({ id: selected.id, content: selected.content });
    expect(await compatibility.store.read({ ...scope, viewerId: "other" }, run.id)).toBeNull();
    await expect(openLegacyDreaming053Resume(repository, { ...summary, revision: 1 })).rejects.toThrow("revision changed");
    await expect(openLegacyDreaming053Resume(repository, { ...summary, snapshotSha256: "wrong" })).rejects.toThrow("record changed");
    historical.mockResolvedValueOnce({ ...archived, content: "Modified history" });
    await expect(openLegacyDreaming053Resume(repository, summary)).rejects.toThrow("memory proof changed");
    guide.mockResolvedValueOnce({ ...active, settings: { ...active.settings, capacityTokens: 4096 } });
    await expect(openLegacyDreaming053Resume(repository, summary)).rejects.toThrow("memory proof changed");
    database.exec("DELETE FROM dreaming_single_guide_live");
    await expect(openLegacyDreaming053Resume(repository, summary)).rejects.toThrow("revision changed");
    expect(fixedWrite).not.toHaveBeenCalled();
    expect(database.prepare("SELECT snapshot_json, snapshot_sha256, revision FROM dreaming_runs").get())
      .toEqual({ snapshot_json: raw, snapshot_sha256: hash, revision: 2 });
  } finally {
    database.close();
  }
});
