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
      "INSERT INTO dreaming_memory_settlements (run_id, stage, status, version_id, plan_json, created_at) SELECT b.run_id, $1, CASE WHEN b.stale THEN 'conflict' WHEN json_extract($5, '$.mode') = 'preserve_exhausted' THEN 'preserved' WHEN $4 IS NULL THEN 'no_change' ELSE 'updated' END, CASE WHEN b.stale THEN NULL WHEN $4 IS NOT NULL THEN $4 WHEN $1 = 'field_guide' THEN b.guide_id ELSE b.notes_id END, $5, $6 FROM (SELECT m.*, (m.guide_id IS NOT json_extract($5, '$.expectedGuideId') OR ($1 = 'viewer_notes' AND m.notes_id IS NOT json_extract($5, '$.expectedNotesId')) OR (CASE WHEN $1 = 'field_guide' THEN m.guide_capacity ELSE m.notes_capacity END) != json_extract($5, '$.capacity')) AS stale FROM dreaming_memory_bases m WHERE m.run_id = $2 AND m.profile_id = $3 AND m.viewer_id = $7) b WHERE NOT EXISTS (SELECT 1 FROM dreaming_memory_settlements WHERE run_id = b.run_id AND stage = $1)",
      [plan.stage, run.id, run.scope.profileId, plan.content === null ? null : createId("dreaming_memory"),
        JSON.stringify({ ...plan, owner: run.owner, epoch: run.ownerEpoch, revision: run.revision }), nowIso(), run.scope.viewerId],
    );
    const settled = await this.result(run.scope, run.id, plan.stage);
    if (!settled) throw new Error("Dreaming memory settlement did not commit.");
    return settled;
  }
}
