import type { DreamingRun, DreamingScope } from "../../dreaming/run";

export interface DreamingRunStore {
  notebook?(scope: DreamingScope): Promise<import("../../dreaming/notebook").Notebook | null>;
  listIds(scope: DreamingScope): Promise<string[]>;
  get(scope: DreamingScope, runId: string): Promise<DreamingRun | null>;
  insert(run: DreamingRun): Promise<boolean>;
  replace(run: DreamingRun, expectedRevision: number): Promise<boolean>;
}
