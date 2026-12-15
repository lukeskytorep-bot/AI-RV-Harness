import { assertDreamingText } from "./run";
import { resolveDreamingAlias, type DreamingV2AliasMap } from "./v2Aliases";

export const DREAMING_V2_NORMALIZER_VERSION = 1;
export type DreamingV2JsonOperation = "bom" | "outer_whitespace" | "fence" | "trailing_commas" | "document_alias" | "source_alias" | "short_alias" | "evidence_merge" | "local_maintenance_extract";

export interface DreamingV2EvidenceMergeDetail {
  path: string;
  hypothesisKey: string;
  eventId: string;
  before: number;
  after: 1;
}

export interface DreamingV2EvidenceMergeIssue {
  hypothesisKey: string;
  path: string;
  eventId: string;
  code: "conflicting_stance" | "combined_reason_too_long";
  stances?: string[];
  length?: number;
}

const whitespace = /[\x20\t\r\n]*/y;
const stringToken = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;
const literal = /(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/y;

export function decodeDreamingV2Json(raw: string) {
  assertDreamingText(raw);
  const operations: DreamingV2JsonOperation[] = [];
  let input = raw;
  if (input.startsWith("\uFEFF")) {
    operations.push("bom");
    input = input.slice(1);
  }
  const isWhitespace = (char: string) => char === " " || char === "\t" || char === "\r" || char === "\n";
  let left = 0;
  let right = input.length;
  while (left < right && isWhitespace(input[left])) left++;
  while (right > left && isWhitespace(input[right - 1])) right--;
  const trimmed = input.slice(left, right);
  if (trimmed !== input) operations.push("outer_whitespace");
  const fence = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
  if (fence) operations.push("fence");
  input = fence?.[1] ?? trimmed;
  const commas: number[] = [];
  let index = 0;
  const match = (pattern: RegExp) => {
    pattern.lastIndex = index;
    const token = pattern.exec(input)?.[0];
    if (token !== undefined) index = pattern.lastIndex;
    return token;
  };
  const fail = (): never => { throw new SyntaxError(`Invalid or ambiguous JSON at offset ${index}`); };
  function value(depth: number): void {
    if (depth > 32) fail();
    match(whitespace);
    const open = input[index];
    if (open !== "{" && open !== "[") {
      if (!(match(stringToken) ?? match(literal))) fail();
      return;
    }
    const object = open === "{";
    const close = object ? "}" : "]";
    const keys = new Set<string>();
    index++;
    match(whitespace);
    if (input[index] === close) { index++; return; }
    for (;;) {
      if (object) {
        const token = match(stringToken) ?? fail();
        const key: string = JSON.parse(token);
        if (keys.has(key)) fail();
        keys.add(key);
        match(whitespace);
        if (input[index++] !== ":") fail();
      }
      value(depth + 1);
      match(whitespace);
      if (input[index] === close) { index++; return; }
      const comma = index++;
      if (input[comma] !== ",") fail();
      match(whitespace);
      if (input[index] === close) {
        commas.push(comma);
        index++;
        return;
      }
    }
  }
  match(whitespace);
  if (input[index] !== "{") fail();
  value(0);
  match(whitespace);
  if (index !== input.length) fail();
  if (commas.length) operations.push("trailing_commas");
  const segments: string[] = [];
  let start = 0;
  for (const comma of commas) {
    segments.push(input.slice(start, comma));
    start = comma + 1;
  }
  segments.push(input.slice(start));
  return { value: JSON.parse(segments.join("")) as Record<string, unknown>, operations };
}

export function decodeDreamingV2MemoryJson(raw: string, stage: "field_guide" | "viewer_notes") {
  const decoded = decodeDreamingV2Json(raw);
  const { value, operations } = decoded;
  const field = stage === "field_guide" ? "fieldGuide" : "notes";
  if (value.decision === "UPDATE" && typeof value.content === "string" && value.content.trim()
    && typeof value.changeSummary === "string" && (!Object.hasOwn(value, field) || value[field] === value.changeSummary)) {
    value[field] = value.content;
    delete value.content;
    operations.push("document_alias");
  }
  return decoded;
}

export function decodeDreamingV2ReviewJson(raw: string, aliasMap?: DreamingV2AliasMap) {
  const decoded = decodeDreamingV2Json(raw);
  if (!aliasMap || decoded.value.action !== "DONE" || !Array.isArray(decoded.value.sourceIds)) return decoded;
  let changed = false;
  decoded.value.sourceIds = decoded.value.sourceIds.map(item => {
    const resolved = resolveDreamingAlias(item, "session", aliasMap);
    if (resolved?.wasAlias) { changed = true; return resolved.resolved; }
    return item;
  });
  if (changed) decoded.operations.push("short_alias");
  return decoded;
}

/** Recover the session-prefix substitution only when it names exactly one supplied event. */
export function decodeDreamingV2AnalysisJson(
  raw: string,
  stage: "reflection" | "reconsideration",
  sources: readonly { eventId: string; sessionId: string }[],
  evidenceMergeVersion?: 1,
  aliasMap?: DreamingV2AliasMap,
) {
  const decoded = decodeDreamingV2Json(raw);
  const result = decoded as typeof decoded & {
    evidenceMergeDetails?: DreamingV2EvidenceMergeDetail[];
    evidenceMergeIssues?: DreamingV2EvidenceMergeIssue[];
  };
  const knownEvents = new Set(sources.map(source => source.eventId));
  const entries = stage === "reflection" ? decoded.value.candidates : decoded.value.decisions;

  let shortAliasChanged = false;
  if (aliasMap) {
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const record = entry as Record<string, unknown>;
        const resolvedKey = resolveDreamingAlias(record.key, "hypothesis", aliasMap);
        if (resolvedKey?.wasAlias) { record.key = resolvedKey.resolved; shortAliasChanged = true; }
        const candidate = (stage === "reflection" ? record : (record.candidate ?? record.revise)) as Record<string, unknown> | undefined;
        if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
          if (stage === "reconsideration" && typeof candidate.key === "string") {
            const cKey = resolveDreamingAlias(candidate.key, "hypothesis", aliasMap);
            if (cKey?.wasAlias) { candidate.key = cKey.resolved; shortAliasChanged = true; }
          }
          if (typeof candidate.relatedHypothesisId === "string") {
            const rel = resolveDreamingAlias(candidate.relatedHypothesisId, "hypothesis", aliasMap);
            if (rel?.wasAlias) { candidate.relatedHypothesisId = rel.resolved; shortAliasChanged = true; }
          }
          if (Array.isArray(candidate.evidence)) {
            for (const citation of candidate.evidence) {
              if (!citation || typeof citation !== "object" || Array.isArray(citation)) continue;
              const ev = resolveDreamingAlias((citation as Record<string, unknown>).eventId, "event", aliasMap);
              if (ev?.wasAlias) { (citation as Record<string, unknown>).eventId = ev.resolved; shortAliasChanged = true; }
            }
          }
        }
        if (stage === "reconsideration" && record.promotion && typeof record.promotion === "object" && !Array.isArray(record.promotion)) {
          const promo = record.promotion as Record<string, unknown>;
          if (Array.isArray(promo.requiresGuideKeys)) {
            promo.requiresGuideKeys = promo.requiresGuideKeys.map(dep => {
              const res = resolveDreamingAlias(dep, "hypothesis", aliasMap);
              if (res?.wasAlias) { shortAliasChanged = true; return res.resolved; }
              return dep;
            });
          }
        }
      }
    }
    if (stage === "reconsideration" && Array.isArray(decoded.value.maintenance)) {
      for (const item of decoded.value.maintenance) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const m = item as Record<string, unknown>;
        if (Array.isArray(m.sourceIds)) {
          m.sourceIds = m.sourceIds.map(sid => {
            const res = resolveDreamingAlias(sid, "session", aliasMap);
            if (res?.wasAlias) { shortAliasChanged = true; return res.resolved; }
            return sid;
          });
        }
      }
    }
  }
  if (!Array.isArray(entries)) {
    if (shortAliasChanged) decoded.operations.push("short_alias");
    return result;
  }

  let changed = false;
  for (const entry of entries) {
    const candidate = stage === "reflection" ? entry : entry?.candidate ?? entry?.revise;
    if (!Array.isArray(candidate?.evidence)) continue;
    for (const citation of candidate.evidence) {
      const id: unknown = citation?.eventId;
      if (typeof id !== "string" || knownEvents.has(id)
        || !/^event_[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) continue;
      const sessionId = `session_${id.slice("event_".length)}`;
      const matches = sources.filter(source => source.sessionId === sessionId);
      if (matches.length !== 1) continue;
      citation.eventId = matches[0].eventId;
      changed = true;
    }
  }
  if (changed) decoded.operations.push("source_alias");
  if (shortAliasChanged) decoded.operations.push("short_alias");
  if (evidenceMergeVersion !== 1 || decoded.value.version !== 3) return result;

  const details: DreamingV2EvidenceMergeDetail[] = [];
  const mergeIssues: DreamingV2EvidenceMergeIssue[] = [];
  const allowedStances = new Set(["support", "contradict", "ambiguous"]);
  const validReason = (value: unknown): value is string => typeof value === "string" && Boolean(value.trim())
    && !/[\uD800-\uDFFF]/u.test(value) && Array.from(value).length <= 400;
  entries.forEach((entry, entryIndex) => {
    const candidate = stage === "reflection" ? entry : entry?.revise;
    const evidence = candidate?.evidence;
    if (!Array.isArray(evidence)) return;
    const path = stage === "reflection" ? `$.candidates[${entryIndex}].evidence` : `$.decisions[${entryIndex}].revise.evidence`;
    const hypothesisKey = typeof entry?.key === "string" ? entry.key : "";
    const groups = new Map<string, { stance: string; reasons: Set<string>; original: string; count: number }>();
    let safe = true;
    for (const citation of evidence) {
      if (!citation || typeof citation !== "object" || Array.isArray(citation)
        || Object.keys(citation).length !== 3 || !Object.hasOwn(citation, "eventId")
        || !Object.hasOwn(citation, "stance") || !Object.hasOwn(citation, "reason")
        || typeof citation.eventId !== "string" || !knownEvents.has(citation.eventId)
        || typeof citation.stance !== "string" || !allowedStances.has(citation.stance)
        || !validReason(citation.reason)) {
        safe = false;
        continue;
      }
      const current = groups.get(citation.eventId);
      if (current && current.stance !== citation.stance) {
        mergeIssues.push({ hypothesisKey, path, eventId: citation.eventId, code: "conflicting_stance", stances: [current.stance, citation.stance] });
        safe = false;
        continue;
      }
      const group = current ?? { stance: citation.stance, reasons: new Set<string>(), original: citation.reason, count: 0 };
      group.reasons.add(citation.reason.trim());
      group.count++;
      groups.set(citation.eventId, group);
    }
    if (!safe || groups.size === evidence.length) return;
    const merged = [] as Array<{ eventId: string; stance: "support" | "contradict" | "ambiguous"; reason: string }>;
    for (const [eventId, group] of groups) {
      const reason = group.count === 1 ? group.original : [...group.reasons].join(" ");
      const length = Array.from(reason).length;
      if (length > 400) {
        mergeIssues.push({ hypothesisKey, path, eventId, code: "combined_reason_too_long", length });
        safe = false;
        continue;
      }
      merged.push({ eventId, stance: group.stance as "support" | "contradict" | "ambiguous", reason });
    }
    if (!safe) return;
    candidate.evidence = merged;
    for (const [eventId, group] of groups) if (group.count > 1) {
      details.push({ path, hypothesisKey, eventId, before: group.count, after: 1 });
    }
  });
  if (details.length) decoded.operations.push("evidence_merge");
  if (details.length) result.evidenceMergeDetails = details;
  if (mergeIssues.length) result.evidenceMergeIssues = mergeIssues;
  return result;
}

export function decodeDreamingV2FragmentDocumentJson(raw: string, aliasMap?: DreamingV2AliasMap) {
  const decoded = decodeDreamingV2Json(raw);
  if (!aliasMap || !Array.isArray(decoded.value.operations)) return decoded;
  let changed = false;
  for (const entry of decoded.value.operations) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    if ((item.op === "insertPromotion" || item.op === "defer") && typeof item.key === "string") {
      const resolved = resolveDreamingAlias(item.key, "hypothesis", aliasMap);
      if (resolved?.wasAlias) { item.key = resolved.resolved; changed = true; }
    }
  }
  if (changed) decoded.operations.push("short_alias");
  return decoded;
}
