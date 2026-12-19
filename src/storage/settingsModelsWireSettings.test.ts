import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { BrowserSettingsModelsRepository } from "./browser/settingsModelsRepository";
import { SqliteSettingsModelsRepository } from "./sqlite/settingsModelsRepository";
import type { DatabaseTransactionStatement } from "./databaseNative";
import type { AppRepository } from "./repository";
import type { CustomOpenAiWireSettings, ProviderConfig } from "../providers/types";
import { subscribeProviderRoutesChanged } from "../providers/changes";
import { updateCustomOpenAiWireSettings } from "../providers/service";

const bindSql = (query: string) => query.replace(/\$\d+/g, "?");

function createSqliteFixture(failAfterStatement?: number) {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE credentials_metadata (id TEXT PRIMARY KEY, provider TEXT, label TEXT, fingerprint TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE provider_configs (
      id TEXT PRIMARY KEY, provider TEXT, label TEXT, credential_id TEXT, credential_hint TEXT,
      base_url TEXT, enabled INTEGER, last_tested_at TEXT, last_status TEXT, last_error TEXT,
      created_at TEXT, updated_at TEXT
    );
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT);
    INSERT INTO provider_configs VALUES ('p-custom', 'custom_openai', 'Custom Pod', 'cred-1', '•••1', 'https://pod.test/v1', 1, NULL, NULL, NULL, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
    INSERT INTO provider_configs VALUES ('p-openai', 'openai', 'OpenAI', 'cred-2', '•••2', NULL, 1, NULL, NULL, NULL, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
  `);

  let txCount = 0;
  let remainingFailures = failAfterStatement === undefined ? 0 : 1;

  const repo = new SqliteSettingsModelsRepository({
    select: async <T,>(query: string, values: unknown[] = []) =>
      db.prepare(bindSql(query)).all(...(values as never[])) as T,
    executeWrite: async (query: string, values: unknown[] = []) => {
      const result = db.prepare(bindSql(query)).run(...(values as never[]));
      return { rowsAffected: Number(result.changes ?? 0) };
    },
    executeTransaction: async (statements: DatabaseTransactionStatement[]) => {
      txCount += 1;
      db.exec("BEGIN");
      try {
        for (let i = 0; i < statements.length; i += 1) {
          db.prepare(bindSql(statements[i].query)).run(...((statements[i].values ?? []) as never[]));
          if (remainingFailures > 0 && i + 1 === failAfterStatement) {
            remainingFailures -= 1;
            throw new Error(`injected failure after statement ${i + 1}`);
          }
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return [];
    },
    now: () => "2026-12-19T12:00:00.000Z",
  });

  return { db, repo, getTxCount: () => txCount };
}

function createBrowserFixture(options?: { failSetItem?: boolean }) {
  const store = new Map<string, string>();
  const initial: ProviderConfig[] = [
    {
      id: "p-custom",
      provider: "custom_openai",
      label: "Custom Pod",
      credentialId: "cred-1",
      baseUrl: "https://pod.test/v1",
      enabled: true,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    },
    {
      id: "p-openai",
      provider: "openai",
      label: "OpenAI",
      credentialId: "cred-2",
      enabled: true,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    },
  ];
  store.set("rvh.dev.providers", JSON.stringify(initial));

  let setItemCalls = 0;
  let shouldFail = Boolean(options?.failSetItem);

  const storage = {
    get length() { return store.size; },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => { store.delete(key); },
    setItem: (key: string, value: string) => {
      setItemCalls += 1;
      if (shouldFail) throw new Error("QuotaExceededError");
      store.set(key, value);
    },
  } as Storage;

  const repo = new BrowserSettingsModelsRepository({
    storage,
    clearProfileReferences: vi.fn(),
    now: () => "2026-12-19T12:00:00.000Z",
  });

  return {
    repo,
    getSetItemCalls: () => setItemCalls,
    setShouldFail: (v: boolean) => { shouldFail = v; },
  };
}

describe("CLEAN-3 atomic Wire settings (SQLite & Browser)", () => {
  it("SQLite: saves all 5 fields in one transaction, skips no-op, disables toggles, and deletes default output-token override", async () => {
    const { db, repo, getTxCount } = createSqliteFixture();
    const targetSettings: CustomOpenAiWireSettings = {
      customOutputTokenField: "max_completion_tokens",
      customStreamingEnabled: true,
      customCompatibilityProfile: "llama_cpp",
      rvActivityHeaders: true,
      stableViewerIdentity: true,
    };

    const events = vi.fn();
    const unsub = subscribeProviderRoutesChanged(events);
    try {
      const [initial] = (await repo.listProviderConfigs()).filter(c => c.id === "p-custom");
      const changed = await updateCustomOpenAiWireSettings(repo as unknown as AppRepository, initial, targetSettings);
      expect(changed).toBe(true);
      expect(getTxCount()).toBe(1);
      expect(events).toHaveBeenCalledTimes(1);

      const [afterSave] = (await repo.listProviderConfigs()).filter(c => c.id === "p-custom");
      expect(afterSave).toMatchObject(targetSettings);

      // No-op: identical settings produce 0 transactions and 0 route events
      const noop = await updateCustomOpenAiWireSettings(repo as unknown as AppRepository, afterSave, targetSettings);
      expect(noop).toBe(false);
      expect(getTxCount()).toBe(1);
      expect(events).toHaveBeenCalledTimes(1);

      // Disable both toggles and restore default output token limit (undefined -> DELETE)
      const resetSettings: CustomOpenAiWireSettings = {
        customStreamingEnabled: false,
        customCompatibilityProfile: "generic",
        rvActivityHeaders: false,
        stableViewerIdentity: false,
      };
      const resetChanged = await updateCustomOpenAiWireSettings(repo as unknown as AppRepository, afterSave, resetSettings);
      expect(resetChanged).toBe(true);
      expect(getTxCount()).toBe(2);
      expect(events).toHaveBeenCalledTimes(2);

      const [afterReset] = (await repo.listProviderConfigs()).filter(c => c.id === "p-custom");
      expect(afterReset.customOutputTokenField).toBeUndefined();
      expect(afterReset.stableViewerIdentity).toBeUndefined();
      expect(afterReset.rvActivityHeaders).toBe(false);
      expect(afterReset.customStreamingEnabled).toBe(false);
      expect(afterReset.customCompatibilityProfile).toBe("generic");

      const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get("provider.customOutputTokenField.p-custom");
      expect(row).toBeUndefined();
    } finally {
      unsub();
    }
  });

  it.each([1, 2, 3, 4])("SQLite: rolls back completely when transaction fails after statement %i and emits 0 route events", async (failStep) => {
    const { repo } = createSqliteFixture(failStep);
    const events = vi.fn();
    const unsub = subscribeProviderRoutesChanged(events);
    try {
      const [before] = (await repo.listProviderConfigs()).filter(c => c.id === "p-custom");
      await expect(updateCustomOpenAiWireSettings(repo as unknown as AppRepository, before, {
        customOutputTokenField: "max_completion_tokens",
        customStreamingEnabled: true,
        customCompatibilityProfile: "llama_cpp",
        rvActivityHeaders: true,
        stableViewerIdentity: true,
      })).rejects.toThrow(`injected failure after statement ${failStep}`);

      expect(events).toHaveBeenCalledTimes(0);
      const [after] = (await repo.listProviderConfigs()).filter(c => c.id === "p-custom");
      expect(after).toEqual(before);
    } finally {
      unsub();
    }
  });

  it("Browser: saves atomically in one setItem, skips no-op, handles setItem failure cleanly, and restores defaults", async () => {
    const { repo, getSetItemCalls, setShouldFail } = createBrowserFixture();
    const events = vi.fn();
    const unsub = subscribeProviderRoutesChanged(events);
    try {
      const [initial] = (await repo.listProviderConfigs()).filter(c => c.id === "p-custom");
      const targetSettings: CustomOpenAiWireSettings = {
        customOutputTokenField: "max_completion_tokens",
        customStreamingEnabled: true,
        customCompatibilityProfile: "llama_cpp",
        rvActivityHeaders: true,
        stableViewerIdentity: true,
      };

      // Simulate setItem throwing
      setShouldFail(true);
      await expect(updateCustomOpenAiWireSettings(repo as unknown as AppRepository, initial, targetSettings)).rejects.toThrow("QuotaExceededError");
      expect(events).toHaveBeenCalledTimes(0);
      const [afterFail] = (await repo.listProviderConfigs()).filter(c => c.id === "p-custom");
      expect(afterFail).toEqual(initial);

      // Now succeed in one write
      setShouldFail(false);
      const beforeWrites = getSetItemCalls();
      const changed = await updateCustomOpenAiWireSettings(repo as unknown as AppRepository, initial, targetSettings);
      expect(changed).toBe(true);
      expect(getSetItemCalls()).toBe(beforeWrites + 1);
      expect(events).toHaveBeenCalledTimes(1);

      const [afterSave] = (await repo.listProviderConfigs()).filter(c => c.id === "p-custom");
      expect(afterSave).toMatchObject(targetSettings);

      // No-op
      const noop = await updateCustomOpenAiWireSettings(repo as unknown as AppRepository, afterSave, targetSettings);
      expect(noop).toBe(false);
      expect(getSetItemCalls()).toBe(beforeWrites + 1);
      expect(events).toHaveBeenCalledTimes(1);

      // Disable toggles & restore default limit
      const resetChanged = await updateCustomOpenAiWireSettings(repo as unknown as AppRepository, afterSave, {
        customStreamingEnabled: false,
        customCompatibilityProfile: "generic",
        rvActivityHeaders: false,
        stableViewerIdentity: false,
      });
      expect(resetChanged).toBe(true);
      const [afterReset] = (await repo.listProviderConfigs()).filter(c => c.id === "p-custom");
      expect(afterReset.customOutputTokenField).toBeUndefined();
      expect(afterReset.rvActivityHeaders).toBe(false);
      expect(afterReset.stableViewerIdentity).toBe(false);
    } finally {
      unsub();
    }
  });

  it("rejects built-in providers and invalid wire values before writing", async () => {
    const { repo: sqliteRepo, getTxCount } = createSqliteFixture();
    const [builtin] = (await sqliteRepo.listProviderConfigs()).filter(c => c.id === "p-openai");
    await expect(updateCustomOpenAiWireSettings(sqliteRepo as unknown as AppRepository, builtin, {
      customStreamingEnabled: true,
      customCompatibilityProfile: "generic",
      rvActivityHeaders: false,
      stableViewerIdentity: false,
    })).rejects.toThrow("only for Custom OpenAI-compatible");
    expect(getTxCount()).toBe(0);

    const [custom] = (await sqliteRepo.listProviderConfigs()).filter(c => c.id === "p-custom");
    await expect(updateCustomOpenAiWireSettings(sqliteRepo as unknown as AppRepository, custom, {
      customOutputTokenField: "invalid_field" as never,
      customStreamingEnabled: true,
      customCompatibilityProfile: "generic",
      rvActivityHeaders: false,
      stableViewerIdentity: false,
    })).rejects.toThrow("Invalid Custom OpenAI output-token wire setting.");
    expect(getTxCount()).toBe(0);
  });
});
