import { DREAMING_SETTLEMENT_SQL } from "../databaseWriteOperations";
import type { DreamingRun, DreamingScope } from "../../dreaming/run";
import type { DreamingMemoryBases, DreamingMemoryStage, DreamingMemoryStore, DreamingSettlementPlan, DreamingSettlementResult } from "../dreamingSettlement";
import type { DatabaseWriteResult } from "../databaseNative";
import { createId, nowIso } from "../repository";

interface Dependencies {
  select<T>(query: string, values: unknown[]): Promise<T>;
  write(query: string, values: unknown[]): Promise<DatabaseWriteResult>;
}

export class SqliteDreamingMemoryStore implements DreamingMemoryStore {
  constructor(private readonly io: Dependencies) {}

  async result(scope: DreamingScope, id: string, stage: DreamingMemoryStage): Promise<DreamingSettlementResult | null> {
    const [result] = await this.io.select<DreamingSettlementResult[]>(
      'SELECT s.status, s.version_id AS versionId FROM dreaming_memory_settlements s JOIN dreaming_runs r ON r.id = s.run_id WHERE s.run_id = $1 AND r.profile_id = $2 AND r.viewer_id = $3 AND s.stage = $4',
      [id, scope.profileId, scope.viewerId, stage],
    );
    return result ?? null;
  }

  async bases(run: DreamingRun): Promise<DreamingMemoryBases> {
    const [bases] = await this.io.select<DreamingMemoryBases[]>(
      'SELECT guide_id AS guideId, notes_id AS notesId, guide_capacity AS guideCapacity, notes_capacity AS notesCapacity FROM dreaming_memory_bases WHERE run_id = $1 AND profile_id = $2 AND viewer_id = $3',
      [run.id, run.scope.profileId, run.scope.viewerId],
    );
    if (!bases) throw new Error("Dreaming memory bases not found.");
    return bases;
  }

  async settle(run: DreamingRun, plan: DreamingSettlementPlan): Promise<DreamingSettlementResult> {
    await this.io.write(
      DREAMING_SETTLEMENT_SQL,
      [plan.stage, run.id, run.scope.profileId, plan.content === null ? null : createId("dreaming_memory"),
        JSON.stringify({ ...plan, owner: run.owner, epoch: run.ownerEpoch, revision: run.revision }), nowIso(), run.scope.viewerId],
    );
    const settled = await this.result(run.scope, run.id, plan.stage);
    if (!settled) throw new Error("Dreaming memory settlement did not commit.");
    return settled;
  }
}
