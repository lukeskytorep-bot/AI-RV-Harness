import type { DreamingV2Run, HypothesisScope } from "../../dreaming/v2StorageContract";
import type { DreamingGuideEvidence } from "../../dreaming/preparationContract";
import type { DreamingV2SettlementRow, DreamingV2Store } from "../dreamingV2";
import type { DatabaseWriteResult } from "../databaseNative";
import { DREAMING_V2_SETTLE_SQL } from "../databaseWriteOperations";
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

  async get(scope: HypothesisScope, id: string): Promise<DreamingV2Run | null> {
    const run = await this.runs.getV2(scope, id);
    return run?.snapshot.modelRoute === scope.modelRoute && run.snapshot.language === scope.language ? run : null;
  }

  history(scope: HypothesisScope): Promise<DreamingV2SettlementRow[]> {
    return this.io.select(
      "SELECT run_id AS runId, payload, payload_sha256 AS sha256, base_revision AS baseRevision, base_sha256 AS baseSha256, result_revision AS resultRevision, result_sha256 AS resultSha256, created_at AS createdAt FROM dreaming_hypothesis_history WHERE profile_id = $1 AND viewer_id = $2 AND model_route = $3 AND language = $4 ORDER BY sequence",
      [scope.profileId, scope.viewerId, scope.modelRoute, scope.language],
    );
  }

  insert(run: DreamingV2Run, evidence?: DreamingGuideEvidence) {
    return this.runs.insert(run, evidence);
  }

  replace(run: DreamingV2Run, previous: DreamingV2Run) {
    return this.runs.replace(run, previous.revision);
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
