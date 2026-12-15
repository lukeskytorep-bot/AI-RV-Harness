import { sha256Text } from "../application/sha256";

export const DREAMING_V2_ALIAS_MAP_VERSION = 1;

export interface DreamingV2AliasMap {
  version: 1;
  sessions: Record<string, string>;
  events: Record<string, string>;
  hypotheses: Record<string, string>;
  sha256: string;
}

function formatAlias(prefix: "S" | "E" | "H", index: number) {
  return `${prefix}${String(index + 1).padStart(2, "0")}`;
}

function canonicalAliasPayload(map: Omit<DreamingV2AliasMap, "sha256">) {
  const sortEntries = (record: Record<string, string>) =>
    Object.fromEntries(Object.keys(record).sort().map(key => [key, record[key]]));
  return JSON.stringify({
    events: sortEntries(map.events),
    hypotheses: sortEntries(map.hypotheses),
    sessions: sortEntries(map.sessions),
    version: map.version,
  });
}

/**
 * Build a deterministic, frozen alias map from the frozen snapshot lists.
 * Aliases are assigned once in stable snapshot order and never renumbered on filter or resume.
 */
export async function buildDreamingV2AliasMap(
  sources: ReadonlyArray<{ sessionId: string; eventId: string }>,
  activeHypothesisIds: readonly string[],
  terminalHypothesisIds: readonly string[],
): Promise<DreamingV2AliasMap> {
  const sessions: Record<string, string> = {};
  const seenSessions = new Set<string>();
  let sessionIndex = 0;
  for (const source of sources) {
    if (seenSessions.has(source.sessionId)) continue;
    seenSessions.add(source.sessionId);
    sessions[formatAlias("S", sessionIndex++)] = source.sessionId;
  }

  const events: Record<string, string> = {};
  const seenEvents = new Set<string>();
  let eventIndex = 0;
  for (const source of sources) {
    if (seenEvents.has(source.eventId)) continue;
    seenEvents.add(source.eventId);
    events[formatAlias("E", eventIndex++)] = source.eventId;
  }

  const hypotheses: Record<string, string> = {};
  const seenHypotheses = new Set<string>();
  let hypIndex = 0;
  for (const id of [...activeHypothesisIds, ...terminalHypothesisIds]) {
    if (seenHypotheses.has(id)) continue;
    seenHypotheses.add(id);
    hypotheses[formatAlias("H", hypIndex++)] = id;
  }

  const base = { version: 1 as const, sessions, events, hypotheses };
  const sha256 = await sha256Text(canonicalAliasPayload(base));
  return { ...base, sha256 };
}

export async function verifyDreamingV2AliasMap(
  map: DreamingV2AliasMap,
  sources: ReadonlyArray<{ sessionId: string; eventId: string }>,
  activeHypothesisIds: readonly string[],
  terminalHypothesisIds: readonly string[],
): Promise<boolean> {
  if (!map || map.version !== 1 || typeof map.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(map.sha256)) return false;
  const expected = await buildDreamingV2AliasMap(sources, activeHypothesisIds, terminalHypothesisIds);
  if (map.sha256 !== expected.sha256) return false;
  return canonicalAliasPayload({ version: map.version, sessions: map.sessions, events: map.events, hypotheses: map.hypotheses })
    === canonicalAliasPayload({ version: expected.version, sessions: expected.sessions, events: expected.events, hypotheses: expected.hypotheses });
}

export function invertAliasRecord(record: Record<string, string>): Map<string, string> {
  const reverse = new Map<string, string>();
  for (const [alias, id] of Object.entries(record)) reverse.set(id, alias);
  return reverse;
}

export function isShortAliasFormat(value: string, kind: "session" | "event" | "hypothesis"): boolean {
  const prefix = kind === "session" ? "S" : kind === "event" ? "E" : "H";
  return new RegExp(`^${prefix}\\d{2,}$`).test(value);
}

/**
 * Resolve a short alias or full domain ID for a specific object type.
 * Rejects wrong-type aliases (e.g. S01 where E01 is expected) and unknown aliases.
 */
export function resolveDreamingAlias(
  value: unknown,
  kind: "session" | "event" | "hypothesis",
  aliasMap?: DreamingV2AliasMap,
): { resolved: string; wasAlias: boolean } | undefined {
  if (typeof value !== "string" || !value) return undefined;
  if (!aliasMap) return { resolved: value, wasAlias: false };
  const table = kind === "session" ? aliasMap.sessions : kind === "event" ? aliasMap.events : aliasMap.hypotheses;
  if (Object.hasOwn(table, value)) return { resolved: table[value], wasAlias: true };
  // Reject cross-type short aliases explicitly (never pass them through as valid IDs).
  if (/^[SEH]\d{2,}$/.test(value)) return undefined;
  return { resolved: value, wasAlias: false };
}
