import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { requireViewerRoute, prepareViewerRoute } from "../aiCenter/viewerIdentityRoute";
import { requireExistingViewerIdentity } from "../aiCenter/viewerIdentitySelection";
import type { ProviderModel } from "../providers/types";
import type { AppRepository } from "./repository";
import { SqliteAiCenterRepository } from "./sqlite/aiCenterRepository";
import { SqliteSettingsModelsRepository, type SqliteSettingsModelsRepositoryDependencies } from "./sqlite/settingsModelsRepository";
import { operationForWriteQuery } from "./databaseWriteOperations";

vi.mock("../storage", () => ({ isTauriRuntime: () => true }));
vi.mock("../providers/native", () => ({ credentialIdentityFingerprint: async () => "same-key" }));

it("SQLite keeps one Viewer and custom capacity when the same RunPod connection moves", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys=ON; BEGIN");
    for (const file of readdirSync("src-tauri/migrations").filter(f => f.endsWith(".sql")).sort()) {
      db.exec(readFileSync("src-tauri/migrations/" + file, "utf8"));
    }
    db.exec("COMMIT; INSERT INTO profiles(id,display_name,created_at,updated_at) VALUES('p','Profile','t','t')");
    const bind = (values: unknown[] = []) => Object.fromEntries(values.map((v, i) => ["$" + (i + 1), v as SQLInputValue]));
    const io: SqliteSettingsModelsRepositoryDependencies = {
      select: async <T>(query: string, values?: unknown[]) => db.prepare(query).all(bind(values)) as T,
      executeWrite: async (query, values) => {
        expect(operationForWriteQuery(query)).toBeTruthy();
        return { rowsAffected: Number(db.prepare(query).run(bind(values)).changes) };
      },
      executeTransaction: async statements => {
        db.exec("BEGIN");
        for (const item of statements) await io.executeWrite(item.query, item.values);
        db.exec("COMMIT");
      },
    };
    const settings = new SqliteSettingsModelsRepository(io);
    const model = { providerConfigId: "pc", provider: "custom_openai", modelId: "gemma", displayName: "Gemma", route: "custom_openai:gemma" } as ProviderModel;
    await settings.createProviderConfig({ id: "pc", provider: "custom_openai", credentialId: "credential", label: "RunPod",
      baseUrl: "https://first.example/v1", stableViewerIdentity: true, rvActivityHeaders: true });
    const viewers = new SqliteAiCenterRepository(io);
    const resolve = async () => {
      const [config] = await new SqliteSettingsModelsRepository(io).listProviderConfigs();
      expect(config.rvActivityHeaders).toBe(true);
      const identity = await viewers.ensureAiIdentity({ profileId: "p", ...requireViewerRoute(await prepareViewerRoute(config, model)) });
      return requireExistingViewerIdentity({ repository: viewers as unknown as AppRepository, profileId: "p", identityId: identity.id, providerConfig: config, model });
    };
    const first = await resolve();
    await viewers.setViewerNoteCapacity(first.id, 2048);
    for (let pod = 2; pod <= 7; pod++) {
      db.prepare("UPDATE provider_configs SET base_url = ? WHERE id = 'pc'").run("https://pod" + pod + "-8000.proxy.runpod.net/v1");
      expect((await resolve()).id).toBe(first.id);
    }
    expect(await viewers.listAiIdentities("p")).toHaveLength(1);
    expect(db.prepare("SELECT capacity_tokens FROM ai_note_settings WHERE ai_identity_id=?").get(first.id)?.capacity_tokens).toBe(2048);
    await settings.updateProviderStableViewerIdentity("pc", false);
    expect((await resolve()).id).not.toBe(first.id);
    await settings.updateProviderStableViewerIdentity("pc", true);
    expect((await resolve()).id).toBe(first.id);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally { db.close(); }
});
