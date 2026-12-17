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
    attempts: run.attempts, notebookResult: run.notebookResult, memoryConflict: run.memoryConflict,
    preflightRefusal: "preflightRefusal" in run ? run.preflightRefusal : undefined });
}

export class SqliteDreamingRunStore implements DreamingRunStore {
  constructor(private readonly io: Dependencies) {}

  async resizeNotebook(scope: DreamingScope, capacity: 512 | 1024, revision: number) {
    const result = await this.io.write(
      "INSERT INTO dreaming_notebooks (viewer_id,profile_id,document) SELECT $1,$2,json_object('content','','capacity',$3,'revision',1) FROM ai_identities a JOIN profiles p ON p.id=a.profile_id WHERE a.id=$1 AND p.id=$2 AND a.role='viewer' AND p.archived_at IS NULL AND $3 IN (512,1024) AND COALESCE((SELECT json_extract(document,'$.revision') FROM dreaming_notebooks WHERE viewer_id=$1),0)=$4 ON CONFLICT(viewer_id) DO UPDATE SET document=json_set(dreaming_notebooks.document,'$.capacity',$3,'$.revision',CAST($4 AS INTEGER)+1) WHERE dreaming_notebooks.profile_id=$2",
      [scope.viewerId, scope.profileId, capacity, revision],
    );
    return result.rowsAffected === 1;
  }

  async notebook(scope: DreamingScope) {
    const [row] = await this.io.select<{ document: string }[]>(
      "SELECT document FROM dreaming_notebooks WHERE viewer_id = $1 AND profile_id = $2", [scope.viewerId, scope.profileId],
    );
    return row ? JSON.parse(row.document) as import("../../dreaming/notebook").Notebook : null;
  }

  async listIds(scope: DreamingScope): Promise<string[]> {
    const rows = await this.io.select<{ id: string }[]>(
      "SELECT id FROM dreaming_runs WHERE profile_id = $1 AND viewer_id = $2 AND json_extract(snapshot_json, '$.version') = 1 ORDER BY created_at DESC, id",
      [scope.profileId, scope.viewerId],
    );
    return rows.map(row => row.id);
  }

  async get(scope: DreamingScope, id: string): Promise<DreamingRun | null> {
    const [row] = await this.io.select<DreamingRow[]>(
      `SELECT revision, snapshot_json, snapshot_sha256, created_at, progress_json
       FROM dreaming_runs r WHERE id = $1 AND profile_id = $2 AND viewer_id = $3 AND json_extract(snapshot_json, '$.version') = $4`,
      [id, scope.profileId, scope.viewerId, 1],
    );
    if (!row) return null;
    return {
      ...JSON.parse(row.progress_json), id, scope, revision: row.revision, createdAt: row.created_at,
      snapshot: JSON.parse(row.snapshot_json), snapshotSha256: row.snapshot_sha256,
    };
  }

  async insert(run: DreamingRun): Promise<boolean> {
    const result = await this.io.write(
      "INSERT INTO dreaming_runs (id, profile_id, viewer_id, revision, snapshot_json, snapshot_sha256, created_at, progress_json) VALUES ($1,$2,$3,0,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING",
      [run.id, run.scope.profileId, run.scope.viewerId, JSON.stringify(run.snapshot), run.snapshotSha256, run.createdAt, progressJson(run)],
    );
    return result.rowsAffected === 1;
  }

  async replace(run: DreamingRun, expectedRevision: number): Promise<boolean> {
    const result = await this.io.write(
      "UPDATE dreaming_runs SET revision = revision + 1, progress_json = $1 WHERE id = $2 AND profile_id = $3 AND viewer_id = $4 AND revision = $5 AND json_extract(snapshot_json, '$.version') = 1 AND EXISTS (SELECT 1 FROM profiles WHERE id = $3 AND archived_at IS NULL) AND (json_type(progress_json, '$.memoryConflict') IS NULL OR (json_extract(progress_json, '$.memoryConflict') IS json_extract($1, '$.memoryConflict') AND json_array_length(progress_json, '$.attempts') = json_array_length($1, '$.attempts')))",
      [progressJson(run), run.id, run.scope.profileId, run.scope.viewerId, expectedRevision],
    );
    return result.rowsAffected === 1;
  }
}
