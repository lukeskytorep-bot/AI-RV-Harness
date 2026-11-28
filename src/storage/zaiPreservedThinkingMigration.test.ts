import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("migration 040 preserves private continuation rows and admits Z.AI for both owners", () => {
  const database = new DatabaseSync(":memory:");
  try {
    database.exec("PRAGMA foreign_keys=ON; CREATE TABLE chat_messages(id TEXT PRIMARY KEY); CREATE TABLE session_events(id TEXT PRIMARY KEY); INSERT INTO chat_messages VALUES('chat'); INSERT INTO session_events VALUES('session');");
    for (const filename of ["025_provider_continuation_state.sql", "037_ollama_thinking_continuation.sql"]) {
      database.exec(readFileSync(`src-tauri/migrations/${filename}`, "utf8"));
    }
    const owners = [["chat_message_provider_state", "chat"], ["session_event_provider_state", "session"]];
    for (const [table, owner] of owners) {
      database.prepare(`INSERT INTO ${table} VALUES(?,?,?,?,?,?,?,?,?)`).run(owner, "old", 1, "ollama-cloud", "{}", "  original\n bytes ", "a".repeat(64), 18, "t");
    }
    const snapshot = () => owners.map(([table]) => database.prepare(`SELECT * FROM ${table}`).all());
    const before = snapshot();
    database.exec("BEGIN");
    database.exec(readFileSync("src-tauri/migrations/040_zai_preserved_thinking.sql", "utf8"));
    database.exec("COMMIT");
    expect(snapshot()).toEqual(before);
    for (const [table, owner] of owners) {
      database.prepare(`INSERT INTO ${table} VALUES(?,?,?,?,?,?,?,?,?)`).run(owner, "zai-reasoning-content", 1, "zai-direct", "{}", "  preserved\n reasoning ", "b".repeat(64), 23, "t");
      expect(database.prepare(`SELECT payload_json FROM ${table} WHERE transport='zai-direct'`).get())
        .toMatchObject({ payload_json: "  preserved\n reasoning " });
      expect(() => database.exec(`UPDATE ${table} SET transport='unknown'`)).toThrow();
    }
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    database.exec("DELETE FROM chat_messages; DELETE FROM session_events");
    expect(snapshot()).toEqual([[], []]);
  } finally {
    database.close();
  }
});
