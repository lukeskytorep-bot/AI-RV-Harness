import type { DreamingGuideEvidence } from "../../dreaming/preparationContract";
import type { DreamingRun, DreamingScope } from "../../dreaming/run";
import type { DreamingRunStore } from "../contracts/dreamingRepository";
import type { DatabaseWriteResult } from "../databaseNative";

interface DreamingRow {
  revision: number;
  snapshot_json: string;
  snapshot_sha256: string;
  created_at: string;
  progress_json: string;
}

interface Dependencies {
  select<T>(query: string, values: unknown[]): Promise<T>;
  write(query: string, values: unknown[]): Promise<DatabaseWriteResult>;
}

function progressJson(run: DreamingRun): string {
  return JSON.stringify({ owner: run.owner, ownerEpoch: run.ownerEpoch, expiresAt: run.expiresAt, phase: run.phase,
    attempts: run.attempts, memoryConflict: run.memoryConflict });
}

export class SqliteDreamingRunStore implements DreamingRunStore {
  constructor(private readonly io: Dependencies) {}

  async commonGuideLanguage(scope: DreamingScope): Promise<"pl" | "en" | null> {
    const [row] = await this.io.select<{ language: "pl" | "en" }[]>(
      "SELECT g.language FROM dreaming_common_guides g JOIN ai_identities a ON a.id = g.viewer_id WHERE g.viewer_id = $1 AND a.profile_id = $2",
      [scope.viewerId, scope.profileId],
    );
    return row?.language ?? null;
  }

  async listIds(scope: DreamingScope): Promise<string[]> {
    const rows = await this.io.select<{ id: string }[]>(
      "SELECT id FROM dreaming_runs WHERE profile_id = $1 AND viewer_id = $2 ORDER BY created_at DESC, id",
      [scope.profileId, scope.viewerId],
    );
    return rows.map(row => row.id);
  }

  async get(scope: DreamingScope, id: string): Promise<DreamingRun | null> {
    const [row] = await this.io.select<DreamingRow[]>(
      "SELECT revision, snapshot_json, snapshot_sha256, created_at, progress_json FROM dreaming_runs WHERE id = $1 AND profile_id = $2 AND viewer_id = $3",
      [id, scope.profileId, scope.viewerId],
    );
    if (!row) return null;
    return {
      ...JSON.parse(row.progress_json), id, scope, revision: row.revision, createdAt: row.created_at,
      snapshot: JSON.parse(row.snapshot_json), snapshotSha256: row.snapshot_sha256,
    };
  }

  async insert(run: DreamingRun, evidence?: DreamingGuideEvidence): Promise<boolean> {
    const result = await this.io.write(
      "INSERT INTO dreaming_runs (id, profile_id, viewer_id, revision, snapshot_json, snapshot_sha256, created_at, progress_json) SELECT $1,$2,$3,0,$4,$5,$6,$7 WHERE json_type($4, '$.preparation.memory.guideHashes') IS NULL OR (json_type($8) = 'object' AND NOT EXISTS (SELECT 1 FROM json_each($4, '$.preparation.memory.guideHashes') proof LEFT JOIN field_guide_settings settings ON settings.ai_identity_id = $3 AND settings.language = proof.key LEFT JOIN field_guide_versions version ON version.id = settings.active_version_id WHERE settings.active_version_id IS NOT json_extract($8, '$.' || proof.key || '.id') OR version.content_sha256 IS NOT proof.value OR version.content IS NOT json_extract($8, '$.' || proof.key || '.content'))) ON CONFLICT(id) DO NOTHING",
      [run.id, run.scope.profileId, run.scope.viewerId, JSON.stringify(run.snapshot), run.snapshotSha256, run.createdAt, progressJson(run), JSON.stringify(evidence ?? null)],
    );
    return result.rowsAffected === 1;
  }

  async replace(run: DreamingRun, expectedRevision: number): Promise<boolean> {
    const result = await this.io.write(
      "UPDATE dreaming_runs SET revision = revision + 1, progress_json = $1 WHERE id = $2 AND profile_id = $3 AND viewer_id = $4 AND revision = $5 AND EXISTS (SELECT 1 FROM profiles WHERE id = $3 AND archived_at IS NULL) AND (json_type(progress_json, '$.memoryConflict') IS NULL OR (json_extract(progress_json, '$.memoryConflict') IS json_extract($1, '$.memoryConflict') AND json_array_length(progress_json, '$.attempts') = json_array_length($1, '$.attempts')))",
      [progressJson(run), run.id, run.scope.profileId, run.scope.viewerId, expectedRevision],
    );
    return result.rowsAffected === 1;
  }
}
