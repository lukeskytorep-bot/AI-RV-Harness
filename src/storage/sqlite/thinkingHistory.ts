import type { ThinkingHistory } from "../../providers/thinkingHistory";

const prefix = "rvh.think.v1:";
export function sqliteThinkingHistory(
  select: <T>(query:string, values:unknown[])=>Promise<T>,
  write: (query:string, values:unknown[])=>Promise<{rowsAffected:number}>,
): ThinkingHistory {
  return {
    async setRetention(value:boolean) {
      await write("INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        ["retainThinking", String(value), new Date().toISOString()]);
    },
    async retention() {
      const rows = await select<{value:string}[]>("SELECT value FROM app_settings WHERE key = 'retainThinking'", []);
      return rows[0]?.value === "true";
    },
    async list() {
      const rows = await select<{key:string}[]>("SELECT key FROM app_settings WHERE key GLOB 'rvh.think.v1:*'", []);
      return rows.map(row=>row.key.slice(prefix.length));
    },
    async read(id) {
      const rows = await select<{value:string}[]>("SELECT value FROM app_settings WHERE key = $1", [prefix+id]);
      if (!rows.length) return undefined;
      const record = JSON.parse(rows[0].value);
      return typeof record?.text === "string" ? record.text : undefined;
    },
    async save(id, owner, text) {
      const result = await write("INSERT INTO app_settings (key, value, updated_at) SELECT 'rvh.think.v1:' || $1, $2, $3 WHERE EXISTS (SELECT 1 FROM app_settings WHERE key = 'retainThinking' AND value = 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        [id, JSON.stringify({owner,text}), new Date().toISOString()]);
      return result.rowsAffected === 1;
    },
  };
}
