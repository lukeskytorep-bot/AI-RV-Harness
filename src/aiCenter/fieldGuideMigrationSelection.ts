/** Read-only FG-1 planning. Language is historical lineage metadata here, never a new active-memory key. */
export type LegacyGuideLanguage = "pl" | "en";
export interface LegacyGuideIdentity { id: string; role: string }
export interface LegacyGuideSettings {
  aiIdentityId: string; language: LegacyGuideLanguage; capacityTokens: number;
  activeVersionId?: string | null; updatedAt: string;
}
export interface LegacyGuideVersion {
  id: string; aiIdentityId: string; language: LegacyGuideLanguage; versionNumber: number;
  content: string; contentSha256: string; estimatedTokens: number; capacityTokensAtCreation: number;
  previousVersionId?: string | null; restoredFromVersionId?: string | null; createdAt: string;
  sourceSnapshot: unknown;
  sourceTrainingRunId?: string | null; sourceSessionId?: string | null;
}
export interface LegacyGuideActivation {
  id: string; aiIdentityId: string; language: LegacyGuideLanguage;
  fromVersionId?: string | null; toVersionId: string; activationSource: string; createdAt: string;
}
export interface FieldGuideMigrationInput {
  identities: readonly LegacyGuideIdentity[];
  settings: readonly LegacyGuideSettings[];
  versions: readonly LegacyGuideVersion[];
  activationEvents: readonly LegacyGuideActivation[];
}
export interface FieldGuideLineDecision {
  aiIdentityId: string; language: LegacyGuideLanguage; capacityTokens: number;
  activeVersionId: string | null; updateCount: number; lastActivity: string;
  rank: number; selected: boolean;
}
const CAPACITIES = new Set([512, 1024, 2048, 4096, 8192]);
const UPDATE_SOURCES = new Set(["training_reflection", "dreaming", "human_restore"]);
const ACTIVATION_SOURCES = new Set(["initial_version", "legacy_profile_baseline", ...UPDATE_SOURCES]);
const fail = (message: string): never => { throw new Error(`FIELD_GUIDE_MIGRATION_INVALID: ${message}`); };
const key = (identity: string, language: string) => JSON.stringify([identity, language]);
const validLanguage = (language: string) => language === "pl" || language === "en";
const nonempty = (id: string) => typeof id === "string" && id.length > 0;
// Compare Unicode code points to match SQLite BINARY's UTF-8 ordering (no locale dependence).
function compare(a: string, b: string): number {
  const aa = Array.from(a), bb = Array.from(b);
  for (let i = 0; i < Math.min(aa.length, bb.length); i++) {
    const diff = aa[i].codePointAt(0)! - bb[i].codePointAt(0)!;
    if (diff) return diff;
  }
  return aa.length - bb.length;
}
function timestamp(value: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) fail("invalid UTC timestamp");
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) fail("invalid UTC timestamp");
  const normalized = value.includes(".") ? value.replace(/\.(\d{1,3})Z$/, (_, fraction: string) => `.${fraction.padEnd(3, "0")}Z`) : value.replace(/Z$/, ".000Z");
  if (parsed.toISOString() !== normalized) fail("invalid UTC timestamp");
  return normalized;
}
function indexed<T extends { id: string }>(rows: readonly T[], name: string) {
  const result = new Map<string, T>();
  for (const row of rows) {
    if (!nonempty(row.id) || result.has(row.id)) fail(`duplicate or missing ${name} ID`);
    result.set(row.id, row);
  }
  return result;
}
function maxDate(values: Iterable<string>): string | undefined {
  let latest: string | undefined;
  for (const value of values) if (latest === undefined || value > latest) latest = value;
  return latest;
}

/** No writes, no initialization, no provider calls. Both legacy lines are preserved by the caller. */
export function planFieldGuideSingleMemory(input: FieldGuideMigrationInput): FieldGuideLineDecision[] {
  const identities = indexed(input.identities, "identity");
  const versions = indexed(input.versions, "version");
  indexed(input.activationEvents, "activation");
  const settings = new Map<string, LegacyGuideSettings>();
  const lineVersions = new Map<string, LegacyGuideVersion[]>();
  const lineEvents = new Map<string, LegacyGuideActivation[]>();
  const versionEvents = new Map<string, LegacyGuideActivation[]>();
  const numbers = new Set<string>();
  const checkOwner = (identity: string, language: string) => {
    if (!validLanguage(language) || identities.get(identity)?.role !== "viewer") fail("not a Viewer lineage");
    return key(identity, language);
  };
  for (const row of input.settings) {
    const line = checkOwner(row.aiIdentityId, row.language);
    if (settings.has(line) || !CAPACITIES.has(row.capacityTokens)) fail("duplicate or invalid settings");
    timestamp(row.updatedAt);
    settings.set(line, row);
  }
  const checkReference = (id: string, owner: string, language: string): LegacyGuideVersion => {
    const target = versions.get(id);
    if (!target || target.aiIdentityId !== owner || target.language !== language) return fail("missing or foreign version reference");
    return target;
  };
  for (const version of input.versions) {
    const line = checkOwner(version.aiIdentityId, version.language);
    if (!settings.has(line)) fail("version without settings");
    if (!Number.isSafeInteger(version.versionNumber) || version.versionNumber < 1 || !Number.isSafeInteger(version.estimatedTokens) || version.estimatedTokens < 0 || !CAPACITIES.has(version.capacityTokensAtCreation) || version.estimatedTokens > version.capacityTokensAtCreation || typeof version.content !== "string" || !/^[a-f0-9]{64}$/.test(version.contentSha256)) fail("invalid version metadata");
    timestamp(version.createdAt);
    const ordinal = JSON.stringify([line, version.versionNumber]);
    if (numbers.has(ordinal)) fail("duplicate version number");
    numbers.add(ordinal);
    for (const id of [version.previousVersionId, version.restoredFromVersionId]) {
      if (id == null) continue;
      const target = checkReference(id, version.aiIdentityId, version.language);
      if (target.versionNumber >= version.versionNumber) fail("non-ancestral version reference");
    }
    const rows = lineVersions.get(line) ?? [];
    rows.push(version); lineVersions.set(line, rows);
  }
  for (const event of input.activationEvents) {
    const line = checkOwner(event.aiIdentityId, event.language);
    if (!settings.has(line) || !ACTIVATION_SOURCES.has(event.activationSource)) fail("invalid activation lineage or source");
    timestamp(event.createdAt);
    const target = checkReference(event.toVersionId, event.aiIdentityId, event.language);
    if ((event.fromVersionId ?? null) !== (target.previousVersionId ?? null)) fail("activation does not match previous version");
    if (event.fromVersionId != null) checkReference(event.fromVersionId, event.aiIdentityId, event.language);
    // Source labels control the ranking: verify them against immutable version metadata.
    const raw = target.sourceSnapshot;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("invalid source snapshot");
    const source = raw as Record<string, unknown>;
    if (source.schemaVersion !== 1 || typeof source.profileId !== "string" || !source.profileId || typeof source.capturedAt !== "string" || !source.capturedAt) fail("invalid source snapshot");
    const kind = source.sourceKind;
    const expectedKind: Record<string, string> = {
      legacy_profile_baseline: "legacy-profile-baseline", training_reflection: "training-reflection",
      human_restore: "human-restore", dreaming: "dreaming",
    };
    if (event.activationSource === "initial_version") {
      if (target.versionNumber !== 1 || target.previousVersionId != null || (kind !== "factory-baseline" && kind !== "clean-start")) fail("invalid initial activation");
    } else if (kind !== expectedKind[event.activationSource]) fail("activation/source snapshot mismatch");
    if (event.activationSource === "training_reflection" && target.previousVersionId == null) fail("training activation without base");
    if (event.activationSource === "human_restore") {
      if (target.previousVersionId == null || !target.restoredFromVersionId || source.restoredFromVersionId !== target.restoredFromVersionId) fail("invalid restore provenance");
      const restored = checkReference(target.restoredFromVersionId!, target.aiIdentityId, target.language);
      if (restored.content !== target.content || restored.contentSha256 !== target.contentSha256) fail("restore content mismatch");
    } else if (target.restoredFromVersionId != null || source.restoredFromVersionId != null) fail("restore reference on non-restore activation");
    // SQL foreign keys can become NULL after removal of source sessions/runs. The
    // immutable snapshot remains evidence; check live references only if present.
    for (const field of ["sourceTrainingRunId", "sourceSessionId"] as const) {
      if (target[field] != null && target[field] !== source[field]) fail("source reference mismatch");
    }
    const events = versionEvents.get(target.id) ?? [];
    if (events.some(previous => previous.activationSource !== event.activationSource)) fail("contradictory activation sources");
    events.push(event); versionEvents.set(target.id, events);
    const rows = lineEvents.get(line) ?? [];
    rows.push(event); lineEvents.set(line, rows);
  }
  const byIdentity = new Map<string, FieldGuideLineDecision[]>();
  for (const [line, row] of settings) {
    const items = (lineVersions.get(line) ?? []).sort((a, b) => a.versionNumber - b.versionNumber);
    const activeId = row.activeVersionId ?? null;
    if (items.length) {
      if (activeId === null || activeId !== items[items.length - 1].id) fail("active version is missing or not the end of its lineage");
      if (checkReference(activeId!, row.aiIdentityId, row.language).estimatedTokens > row.capacityTokens) fail("active version exceeds capacity");
    } else if (activeId !== null) fail("settings point to a missing version");
    for (let i = 0; i < items.length; i++) {
      const version = items[i];
      if (version.versionNumber !== i + 1 || (version.previousVersionId ?? null) !== (items[i - 1]?.id ?? null)) fail("broken version chain");
      if (!versionEvents.has(version.id)) fail("version without durable activation");
    }
    const changed = new Map<string, string>();
    const activations = new Map<string, string>();
    const events = lineEvents.get(line) ?? [];
    for (const event of events) {
      const time = timestamp(event.createdAt);
      const activatedAt = activations.get(event.toVersionId);
      // A repeated receipt is not a new update and must not win a date tie either.
      if (!activatedAt || time < activatedAt) activations.set(event.toVersionId, time);
      if (!UPDATE_SOURCES.has(event.activationSource) || event.fromVersionId == null) continue;
      const previous = versions.get(event.fromVersionId)!;
      const next = versions.get(event.toVersionId)!;
      if (previous.content === next.content) continue;
      const existing = changed.get(next.id);
      if (!existing || time < existing) changed.set(next.id, time);
    }
    const activity = maxDate(changed.values()) ?? maxDate(activations.values()) ?? timestamp(row.updatedAt);
    const decision: FieldGuideLineDecision = { aiIdentityId: row.aiIdentityId, language: row.language, capacityTokens: row.capacityTokens, activeVersionId: activeId, updateCount: changed.size, lastActivity: activity, rank: 0, selected: false };
    const lines = byIdentity.get(row.aiIdentityId) ?? [];
    lines.push(decision); byIdentity.set(row.aiIdentityId, lines);
  }
  return [...byIdentity.entries()].sort(([a], [b]) => compare(a, b)).flatMap(([, lines]) => lines
    .sort((a, b) => Number(b.activeVersionId !== null) - Number(a.activeVersionId !== null)
      || b.updateCount - a.updateCount || compare(b.lastActivity, a.lastActivity)
      || compare(a.activeVersionId ?? "", b.activeVersionId ?? "") || compare(a.language, b.language))
    .map((line, index) => ({ ...line, rank: index + 1, selected: index === 0 })));
}

/** Independent content verification for a future migration caller; the ranker itself has no crypto dependency. */
export async function verifyFieldGuideMigrationHashes(versions: readonly LegacyGuideVersion[]): Promise<void> {
  for (const version of versions) {
    const bytes = new TextEncoder().encode(version.content);
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
    if (hash !== version.contentSha256) fail("content SHA-256 mismatch");
  }
}
