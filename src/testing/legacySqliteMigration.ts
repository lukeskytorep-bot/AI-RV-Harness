import type { DatabaseSync } from "node:sqlite";

/** Fixtures exercising the legacy schema apply SQL directly. Migration 053
 * is a sentinel registered for the native startup coordinator. */
export function isLegacySqliteMigration(name: string): boolean {
  return /^\d{3}_.+\.sql$/.test(name) && Number(name.slice(0, 3)) <= 52;
}

/** Mark the completed fixture schema for the legacy Field Guide runtime guard. */
export function recordLegacySqliteMigration(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE _sqlx_migrations (version INTEGER PRIMARY KEY, success INTEGER NOT NULL);
    INSERT INTO _sqlx_migrations (version, success) VALUES (52, 1);
  `);
}
