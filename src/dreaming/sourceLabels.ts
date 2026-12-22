import type { DreamingRun } from "./run";

export function sourceTable(run: Pick<DreamingRun, "snapshot">) {
  const resources = run.snapshot.preparation?.resources;
  return resources?.shortSources ? resources.sourceBatches.flat() : undefined;
}

export function label(id: string, table?: string[]) {
  if (!table) return id;
  const index = table.indexOf(id);
  if (index < 0) throw new Error("Unassigned source.");
  return "S" + String(index + 1).padStart(2, "0");
}

export function expand(value: Record<string, unknown>, table?: string[]) {
  if (!table || !Array.isArray(value.sourceIds)) return value;
  const ids = new Map(table.map(id => [label(id, table), id]));
  return { ...value, sourceIds: value.sourceIds.map(id => ids.get(id) ?? id) };
}
