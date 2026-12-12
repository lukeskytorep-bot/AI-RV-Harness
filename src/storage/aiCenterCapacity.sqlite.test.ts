import { recordLegacySqliteMigration } from "../testing/legacySqliteMigration";
import { strict as assert } from "node:assert";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { it } from "vitest";
import { SqliteAiCenterRepository } from "./sqlite/aiCenterRepository";
import { SqliteFieldGuideRepository } from "./sqlite/fieldGuideRepository";
import type { DatabaseTransactionStatement } from "./databaseNative";
import { memoryCompressionTarget, validateFieldGuideUpdateContent, validateViewerNoteContent } from "../aiCenter/memoryValidation";

const migrationRoot = new URL("../../src-tauri/migrations/", import.meta.url);
const migrations = readdirSync(migrationRoot).filter(name => /^\d{3}_.*\.sql$/.test(name)).sort();
const migration = (n: number) => readFileSync(new URL(migrations[n - 1], migrationRoot), "utf8");
function apply(db: DatabaseSync, from: number, to: number) {
  for (let n = from; n <= to; n++) db.exec(`BEGIN IMMEDIATE;\n${migration(n)}\nCOMMIT;`);
}
function snapshot(db: DatabaseSync) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  return Object.fromEntries(tables.map(({ name }) => [String(name), db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]));
}
function schema(db: DatabaseSync) {
  return db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name").all().map(row => ({ ...row }));
}
function integrity(db: DatabaseSync) {
  assert.equal(db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal(db.prepare("PRAGMA foreign_keys").get()?.foreign_keys, 1);
}
const stamp = "2026-12-10T00:00:00Z";
const guideSource = { schemaVersion: 1 as const, sourceKind: "clean-start" as const, profileId: "p", capturedAt: stamp };
const noteSource = (sessionId: string) => ({ schemaVersion: 1 as const, sessionId, sessionCode: sessionId, workspaceId: "w", workspaceName: "W", profileId: "p", protocolId: "full_rcp", protocolVersion: "1.5a", sessionRunType: "automatic" as const, capturedAt: stamp });
function seed(db: DatabaseSync) {
  db.exec(`INSERT INTO profiles(id,display_name,created_at,updated_at) VALUES('p','P','t','t');
    INSERT INTO workspaces(id,profile_id,name,created_at,updated_at,last_opened_at) VALUES('w','p','W','t','t','t');
    UPDATE workspaces SET kind='rv' WHERE id='w';
    INSERT INTO ai_identities(id,profile_id,credential_fingerprint,credential_display,provider_config_id,provider,normalized_base_url,model_id,model_route,model_display_name,role,first_used_at,last_used_at,created_at,updated_at)
      VALUES('ai','p','fp','display','legacy','openrouter','https://old.invalid','m','openrouter:m','M','viewer','t','t','t','t');
    INSERT INTO ai_note_settings(ai_identity_id,updated_at) VALUES('ai','t');
    INSERT INTO field_guide_settings(ai_identity_id,language,updated_at) VALUES('ai','en','t'),('ai','pl','t');`);
  for (let n = 1; n <= 3; n++) {
    db.prepare("INSERT INTO rv_sessions(id,workspace_id,profile_id,session_code,state,run_type,created_at,updated_at) VALUES(?,'w','p',?,'Draft','automatic','t','t')").run(`s${n}`,`S${n}`);
  }
  for (let n = 1; n <= 2; n++) {
    const previous = n === 1 ? null : `note-${n-1}`, baseHash = n === 1 ? null : `hash-${n-1}`;
    db.prepare("INSERT INTO ai_note_reflection_runs(id,ai_identity_id,source_session_id,source_workspace_id,source_snapshot_json,reflection_packet_sha256,packet_json,status,created_at) VALUES(?,'ai',?,'w',?,'packet','{}','UPDATE','t')").run(`reflection-${n}`,`s${n}`,JSON.stringify(noteSource(`s${n}`)));
    db.prepare("INSERT INTO ai_note_versions(id,ai_identity_id,version_number,content,content_sha256,estimated_tokens,estimator_version,capacity_tokens_at_creation,source_session_id,source_workspace_id,source_snapshot_json,protocol_id,session_run_type,change_summary,base_version_id,base_content_sha256,reflection_run_id,reflection_packet_sha256,model_route_snapshot,generation_settings_json,created_at) VALUES(?,'ai',?,?,?,10,'conservative-char-v1',1024,?,'w',?,'full_rcp','automatic','history',?,?,?,'packet','openrouter:m','{}','t')").run(`note-${n}`,n,`Unicode łuk ${n}`,`hash-${n}`,`s${n}`,JSON.stringify(noteSource(`s${n}`)),previous,baseHash,`reflection-${n}`);
    db.prepare("INSERT INTO ai_note_activation_events(id,ai_identity_id,from_version_id,to_version_id,activation_source,workspace_id,source_session_id,created_at) VALUES(?,'ai',?,?,'model_update','w',?,'t')").run(`activation-${n}`,previous,`note-${n}`,`s${n}`);
    db.prepare("UPDATE ai_note_settings SET active_version_id=? WHERE ai_identity_id='ai'").run(`note-${n}`);
  }
  for (const language of ["en", "pl"] as const) for (let n = 1; n <= 2; n++) {
    const id = `fg-${language}-${n}`, previous = n === 1 ? null : `fg-${language}-${n-1}`;
    db.prepare("INSERT INTO field_guide_versions(id,ai_identity_id,language,version_number,content,content_sha256,estimated_tokens,estimator_version,capacity_tokens_at_creation,source_session_id,source_snapshot_json,previous_version_id,created_at) VALUES(?,'ai',?,?,?,?,10,'conservative-char-v1',2048,'s1',?,?,'t')").run(id,language,n,`Guide ${language} ${n}`,`sha-${id}`,JSON.stringify(guideSource),previous);
    db.prepare("INSERT INTO field_guide_activation_events(id,ai_identity_id,language,from_version_id,to_version_id,activation_source,created_at) VALUES(?,'ai',?,?,?,'training_reflection','t')").run(`activation-${id}`,language,previous,id);
    db.prepare("UPDATE field_guide_settings SET active_version_id=? WHERE ai_identity_id='ai' AND language=?").run(id,language);
  }
  db.exec(`INSERT INTO field_guide_legacy_baselines(id,profile_id,original_content,source_profile_updated_at,resolution_status,created_at) VALUES('baseline','p','legacy content','t','unresolved','t');
    UPDATE field_guide_legacy_baselines SET resolution_status='resolved',resolved_ai_identity_id='ai',resolved_language='en',resolved_version_id='fg-en-1',resolved_at='t' WHERE id='baseline';`);
}
function repositories(db: DatabaseSync) {
  let id = 0;
  const bind = (query: string, values: unknown[] = []) => {
    const args: unknown[] = [];
    const sql = query.replace(/\$(\d+)/g, (_, n) => { args.push(values[Number(n)-1]); return "?"; });
    return { sql, args: args as never[] };
  };
  const executeWrite = async (query: string, values?: unknown[]) => {
    const b = bind(query, values); return { rowsAffected: Number(db.prepare(b.sql).run(...b.args).changes) };
  };
  const dependencies = {
    now: () => stamp, createId: (prefix = "id") => `${prefix}-new-${++id}`,
    select: async <T>(query: string, values?: unknown[]) => { const b = bind(query, values); return db.prepare(b.sql).all(...b.args) as T; },
    executeWrite,
    executeTransaction: async (statements: DatabaseTransactionStatement[]) => {
      db.exec("BEGIN IMMEDIATE");
      try { for (const s of statements) await executeWrite(s.query, s.values); db.exec("COMMIT"); }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    },
  };
  return { notes: new SqliteAiCenterRepository(dependencies), guide: new SqliteFieldGuideRepository(dependencies) };
}

it("052 upgrades the complete populated schema 051 without changing any row, trigger, index or view except the four capacity CHECKs", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys=ON"); apply(db, 1, 51); seed(db); integrity(db);
    const before = snapshot(db), oldSchema = schema(db);
    // Rollback must restore the original DDL and data even after the rebuild.
    db.exec("BEGIN IMMEDIATE");
    assert.throws(() => db.exec(migration(52) + "\nSELECT * FROM injected_missing_052_table;"));
    db.exec("ROLLBACK");
    assert.deepEqual(snapshot(db), before); assert.deepEqual(schema(db), oldSchema);
    apply(db, 52, 52);
    const expectedSchema = oldSchema.map(row => {
      if (row.type !== "table" || !["ai_note_settings", "ai_note_versions", "field_guide_settings", "field_guide_versions"].includes(String(row.name))) return row;
      return { ...row, sql: String(row.sql).replace(/IN \((?:1024,)?2048,4096,8192\)/g, "IN (512,1024,2048,4096,8192)") };
    });
    assert.deepEqual(snapshot(db), before); assert.deepEqual(schema(db), expectedSchema); integrity(db);
    assert.throws(() => db.exec("DELETE FROM ai_note_versions WHERE id='note-1'"), /append-only/);
    assert.throws(() => db.exec("UPDATE field_guide_versions SET content='corrupt' WHERE id='fg-en-1'"), /append-only/);
    assert.throws(() => db.exec("UPDATE field_guide_settings SET active_version_id='fg-pl-1' WHERE ai_identity_id='ai' AND language='en'"), /identity or language/i);
    assert.throws(() => db.exec("UPDATE ai_note_settings SET capacity_tokens=500 WHERE ai_identity_id='ai'"), /CHECK constraint/);
    assert.throws(() => db.exec("UPDATE field_guide_settings SET capacity_tokens=500 WHERE ai_identity_id='ai'"), /CHECK constraint/);
    integrity(db);
  } finally { db.close(); }
});

it("052 accepts small capacities through the real SQLite repositories and keeps history, restore and size guards", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys=ON"); apply(db, 1, 52); seed(db);
    recordLegacySqliteMigration(db);
    const { notes, guide } = repositories(db);
    assert.equal((await notes.getViewerNoteBundle("ai"))?.settings.capacityTokens, 1024);
    assert.equal((await guide.getFieldGuideBundle("ai", "en"))?.settings.capacityTokens, 2048);
    await notes.setViewerNoteCapacity("ai", 512);
    await guide.setFieldGuideCapacity("ai", "en", 512);
    await guide.setFieldGuideCapacity("ai", "pl", 1024);
    for (const language of ["en", "pl"] as const) {
      const limit = language === "en" ? 512 : 1024;
      const next = await guide.createFieldGuideVersion({ aiIdentityId: "ai", language, content: "new guide", contentSha256: "new-hash", estimatedTokens: limit, sourceSnapshot: guideSource, activationSource: "training_reflection" });
      assert.equal(next.capacityTokensAtCreation, limit);
      await assert.rejects(guide.createFieldGuideVersion({ aiIdentityId: "ai", language, content: "too large", contentSha256: "bad", estimatedTokens: limit+1, sourceSnapshot: guideSource, activationSource: "training_reflection" }), /exceeds the configured capacity/);
      if (language === "pl") {
        await assert.rejects(guide.setFieldGuideCapacity("ai", "pl", 512), /Capacity cannot be reduced/);
        await guide.restoreFieldGuideVersion("ai", "pl", "fg-pl-1");
        await guide.setFieldGuideCapacity("ai", "pl", 512);
        await assert.rejects(guide.restoreFieldGuideVersion("ai", "pl", next.id), /capacity/i);
      }
    }
    await notes.beginViewerNoteReflection({ id: "reflection-3", aiIdentityId: "ai", sourceSessionId: "s3", sourceWorkspaceId: "w", sourceSnapshot: noteSource("s3"), baseVersionId: "note-2", baseContentSha256: "hash-2", reflectionPacketSha256: "packet-3", packetJson: "{}" });
    const result = await notes.commitViewerNoteReflection({ runId: "reflection-3", aiIdentityId: "ai", sourceSessionId: "s3", sourceWorkspaceId: "w", baseVersionId: "note-2", baseContentSha256: "hash-2", decision: "UPDATE", notes: "new notes", contentSha256: "new-notes-hash", estimatedTokens: 512, capacityTokens: 512, protocolId: "full_rcp", sessionRunType: "automatic", changeSummary: "updated", reflectionPacketSha256: "packet-3", modelRouteSnapshot: "openrouter:m", generationSettingsSnapshot: { requested: {}, effective: {}, omitted: [] }, rawFinalResponseSha256: "response-3" });
    assert.equal(result.status, "UPDATE"); assert.equal(result.version?.capacityTokensAtCreation, 512);
    await assert.rejects(notes.setViewerNoteCapacity("ai", 500 as 512), /Unsupported Viewer Notes capacity/);
    await assert.rejects(guide.setFieldGuideCapacity("ai", "en", 500 as 512), /Unsupported Field Guide capacity/);
    const reopened = repositories(db);
    assert.equal((await reopened.notes.getViewerNoteBundle("ai"))?.settings.capacityTokens, 512);
    assert.equal((await reopened.guide.getFieldGuideBundle("ai", "en"))?.settings.capacityTokens, 512);
    assert.equal((await reopened.notes.getViewerNoteBundle("ai"))?.versions.length, 3);
    integrity(db);
  } finally { db.close(); }
});

it("memory validation and the existing 90% retry target work for the two new limits", () => {
  for (const limit of [512, 1024] as const) {
    assert.equal(memoryCompressionTarget(limit), Math.floor(limit * 0.9));
    const fits = "x".repeat(Math.floor(limit * 3.5 / 1.15));
    validateFieldGuideUpdateContent(fits, limit); validateViewerNoteContent(fits, limit);
    assert.throws(() => validateFieldGuideUpdateContent(fits + "xxxx", limit), /exceeds capacity/);
    assert.throws(() => validateViewerNoteContent(fits + "xxxx", limit), /exceed capacity/);
  }
});
