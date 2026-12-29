import type { ThinkingHistory } from "../../providers/thinkingHistory";

const prefix = "rvh.think.v1:";
export function sqliteThinkingHistory(
  select: <T>(query:string, values:unknown[])=>Promise<T>,
  write: (query:string, values:unknown[])=>Promise<{rowsAffected:number}>,
): ThinkingHistory {
  return {
    async setRetention(id:string,value:boolean) {
      await write("INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        ["provider.keepThinking."+id, String(value), new Date().toISOString()]);
    },
    async retention(id:string) {
      const rows = await select<{value:number}[]>("SELECT EXISTS (SELECT 1 FROM provider_configs pc WHERE pc.id = $1 AND pc.provider IN ('custom_openai','openrouter') AND COALESCE((SELECT value FROM app_settings WHERE key = 'provider.keepThinking.' || pc.id), CASE WHEN pc.provider = 'custom_openai' THEN (SELECT value FROM app_settings WHERE key = 'retainThinking') END, 'true') = 'true') AS value", [id]);
      return rows[0]?.value === 1;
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
    async save(id, owner, text, connection) {
      const result = await write("INSERT INTO app_settings (key, value, updated_at) SELECT 'rvh.think.v1:' || $1, $2, $3 WHERE EXISTS (SELECT 1 FROM provider_configs pc WHERE pc.id = $4 AND pc.provider IN ('custom_openai','openrouter') AND COALESCE((SELECT value FROM app_settings WHERE key = 'provider.keepThinking.' || pc.id), CASE WHEN pc.provider = 'custom_openai' THEN (SELECT value FROM app_settings WHERE key = 'retainThinking') END, 'true') = 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        [id, JSON.stringify({owner,text}), new Date().toISOString(),connection]);
      return result.rowsAffected === 1;
    },
  };
}
