import type { DreamingV2MemoryWrite } from "../dreamingV2Memory";
import type { DreamingV2Run, HypothesisScope } from "../../dreaming/v2StorageContract";
import type { DreamingV2SettlementRow, DreamingV2Store } from "../dreamingV2";
import type { DatabaseWriteResult } from "../databaseNative";
import { DREAMING_V2_MEMORY_SQL, DREAMING_V2_SETTLE_SQL } from "../databaseWriteOperations";
import { SqliteDreamingRunStore } from "./dreamingRunStore";

interface Dependencies {
  select<T>(query: string, values: unknown[]): Promise<T>;
  write(query: string, values: unknown[]): Promise<DatabaseWriteResult>;
}

export class SqliteDreamingV2Store implements DreamingV2Store {
  private readonly runs: SqliteDreamingRunStore;

  constructor(private readonly io: Dependencies) {
    this.runs = new SqliteDreamingRunStore(io);
  }

  async authorize(scope: HypothesisScope): Promise<boolean> {
    const rows = await this.io.select<{ id: string }[]>(
      "SELECT a.id FROM ai_identities a JOIN profiles p ON p.id = a.profile_id WHERE a.id = $1 AND p.id = $2 AND p.archived_at IS NULL AND a.role = 'viewer' AND a.model_route = $3 AND a.route_status = 'available'",
      [scope.viewerId, scope.profileId, scope.modelRoute],
    );
    return rows.length === 1 && (scope.language === "pl" || scope.language === "en");
  }

  async listIds(scope: HypothesisScope) {
    const rows = await this.io.select<{ id: string }[]>(
      "SELECT id FROM dreaming_runs WHERE profile_id = $1 AND viewer_id = $2 AND json_extract(snapshot_json, '$.version') = 2 AND json_extract(snapshot_json, '$.modelRoute') = $3 AND json_extract(snapshot_json, '$.language') = $4 ORDER BY created_at DESC, id",
      [scope.profileId, scope.viewerId, scope.modelRoute, scope.language],
    );
    return rows.map(row => row.id);
  }

  async get(scope: HypothesisScope, id: string): Promise<DreamingV2Run | null> {
    const run = await this.runs.getV2(scope, id);
    return run?.snapshot.modelRoute === scope.modelRoute && run.snapshot.language === scope.language ? run : null;
  }

  async history(scope: HypothesisScope): Promise<DreamingV2SettlementRow[]> {
    const [result] = await this.io.select<{ incomplete: number; rowsJson: string }[]>(
      `SELECT EXISTS (
        SELECT 1 FROM dreaming_v2_incomplete_history
        WHERE profile_id = $1 AND viewer_id = $2 AND model_route = $3 AND language = $4
      ) AS incomplete, (
        SELECT json_group_array(json_patch(json_object(
          'runId', run_id, 'payload', payload, 'sha256', payload_sha256,
          'baseRevision', base_revision, 'baseSha256', base_sha256,
          'resultRevision', result_revision, 'resultSha256', result_sha256, 'createdAt', created_at
        ), CASE WHEN stage IS NULL THEN '{}' ELSE json_object('stage', stage) END))
        FROM (
          SELECT * FROM dreaming_hypothesis_history
          WHERE profile_id = $1 AND viewer_id = $2 AND model_route = $3 AND language = $4
          ORDER BY sequence
        )
      ) AS rowsJson`,
      [scope.profileId, scope.viewerId, scope.modelRoute, scope.language],
    );
    if (!result || result.incomplete) throw new Error("Incomplete Dreaming V2 hypothesis history.");
    return JSON.parse(result.rowsJson) as DreamingV2SettlementRow[];
  }

  async insert(run: DreamingV2Run) {
    try {
      return await this.runs.insert(run);
    } catch (error) {
      // SQLite can run the stale-snapshot trigger before the history trigger.
      // Report lost history consistently without ever retrying the write.
      if (String(error).includes("Invalid or stale Dreaming V2 snapshot")) {
        await this.history({ ...run.scope, language: run.snapshot.language, modelRoute: run.snapshot.modelRoute });
      }
      throw error;
    }
  }

  replace(run: DreamingV2Run, previous: DreamingV2Run) {
    return this.runs.replace(run, previous.revision);
  }

  async settleMemory(run: DreamingV2Run, write: DreamingV2MemoryWrite) {
    const createdAt = write.journal?.createdAt ?? new Date().toISOString();
    const plan = JSON.stringify({ ...write, v2: 1, revision: run.revision, owner: run.owner, epoch: run.ownerEpoch });
    const result = await this.io.write(DREAMING_V2_MEMORY_SQL, [
      run.id, write.stage, plan, crypto.randomUUID(), createdAt, run.scope.profileId, run.scope.viewerId,
    ]);
    const checkpoint = (await this.get({ ...run.scope, language: run.snapshot.language, modelRoute: run.snapshot.modelRoute },
      run.id))?.memoryV2?.[write.stage];
    if (result.rowsAffected !== 1 || !checkpoint) throw new Error("Dreaming V2 document settlement conflicted.");
    return checkpoint;
  }

  async settle(run: DreamingV2Run, row: DreamingV2SettlementRow): Promise<boolean> {
    const result = await this.io.write(DREAMING_V2_SETTLE_SQL, [
      run.id, run.revision, run.owner, run.ownerEpoch, row.payload, row.sha256,
      row.baseRevision, row.baseSha256, row.resultRevision, row.resultSha256, row.createdAt,
      run.scope.profileId, run.scope.viewerId, run.snapshot.modelRoute, run.snapshot.language,
    ]);
    return result.rowsAffected === 1;
  }
}
