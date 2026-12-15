import { DreamingCapacityError, formatDreamingV2Diagnostic, type DreamingCapacityMeasurement } from "./v2Diagnostics";
import { sha256Text } from "../application/sha256";
import { estimateProviderInputTokens } from "../providers/inputTokenEstimate";
import { decodeDreamingV2AnalysisJson, DREAMING_V2_NORMALIZER_VERSION } from "./v2Json";
import { resolveDreamingHistoricalQuote } from "./v2Fragments";
import {
  applyHypothesisRevisions, canonicalDreamingJson, dreamingSettlementDigestPayload, dreamingV2ResultLimits, DREAMING_V2_LIMITS,
  DREAMING_V2_PROMPT_CONTRACT_VERSION,
  type DreamingV2Normalization, type DreamingV2Run, type HypothesisEvidence, type HypothesisRevision, type HypothesisSettlement,
} from "./v2StorageContract";

const destinations = ["field_guide", "viewer_notes"] as const;
const assessments = ["new", "unchanged", "strengthened", "weakened", "mixed", "insufficient_evidence"] as const;
const actions = ["KEEP", "REVISE", "REJECT", "ARCHIVE", "PROMOTE"] as const;
const causes = ["insufficient_evidence", "duplicate", "out_of_scope", "conflict"] as const;
const identityFields = ["title", "statement", "scopeOfClaim", "nextCheck"] as const;
type Destination = typeof destinations[number];
type Citation = Pick<HypothesisEvidence, "eventId" | "stance" | "reason">;
export interface DreamingV2Candidate extends Pick<HypothesisRevision, typeof identityFields[number] | "relatedHypothesisId"> {
  key: string;
  reason?: string;
  evidence: Citation[];
}
export interface DreamingV2Reflection {
  version: 2 | 3;
  summary: string;
  candidates: DreamingV2Candidate[];
}
interface LegacyDecision {
  key: string;
  action: typeof actions[number];
  assessment: typeof assessments[number];
  candidate: DreamingV2Candidate & { reason: string };
  reason: string;
  promotion?: { destination: Destination; text: string; requiresGuideKeys: string[] };
}
interface CompactRevision {
  title?: string;
  statement?: string;
  scopeOfClaim?: string;
  nextCheck?: string;
  reason?: string;
  relatedHypothesisId?: string | null;
  evidence?: Citation[];
}
interface CompactDecision {
  key: string;
  action: typeof actions[number];
  assessment: typeof assessments[number];
  reason?: string;
  cause?: typeof causes[number];
  revise?: CompactRevision;
  promotion?: { destination: Destination; text: string; requiresGuideKeys: string[] };
}
interface LegacyReconsideration {
  version: 2;
  decision: "ACCEPT" | "REVISE" | "INSUFFICIENT_EVIDENCE";
  summary: string;
  decisions: LegacyDecision[];
  maintenance: Array<{ destination: Destination; intent: string; priorText: string; sourceIds: string[] }>;
}
export interface DreamingV2ResolvedDecision {
  key: string;
  action: typeof actions[number];
  assessment: typeof assessments[number];
  candidate: DreamingV2Candidate;
  reason?: string;
  cause?: typeof causes[number];
  promotion?: { destination: Destination; text: string; requiresGuideKeys: string[] };
}
export interface DreamingV2ResolvedPlan {
  version: 2 | 3;
  decision: "ACCEPT" | "REVISE" | "INSUFFICIENT_EVIDENCE";
  summary: string;
  decisions: DreamingV2ResolvedDecision[];
  maintenance: Array<{
    id: string;
    destination: Destination;
    intent: string;
    sourceIds: string[];
    fragmentId?: string;
    priorText?: string;
    resolvedRange?: { start: number; end: number; method: "exact" | "markdown_whitespace_v1"; sha256: string };
  }>;
  /** Harness-resolved maintenance that remains explicitly deferred after the final repair attempt. */
  deferredMaintenance?: Array<{
    id: string;
    destination: Destination;
    intent: string;
    sourceIds: string[];
    cause: "invalidated";
  }>;
}

class Issues {
  private readonly fields: string[] = [];
  private readonly sources: string[] = [];
  omitted = false;
  get entries() {
    return [...this.sources.slice(0, 1), ...this.fields, ...this.sources.slice(1)];
  }
  add(path: string, issue: string) {
    const group = /\.(?:sourceIds|eventId)(?:\b|\[)/.test(path) ? this.sources : this.fields;
    const detail = `${path}: ${issue}`;
    if (group.includes(detail)) return;
    if (group.length < 24) group.push(detail);
    else this.omitted = true;
  }
  object(value: unknown, path: string, required: string[], optional: string[] = []) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      this.add(path, "expected object");
      return {} as Record<string, unknown>;
    }
    const result = value as Record<string, unknown>;
    for (const key of required) if (!Object.hasOwn(result, key)) this.add(`${path}.${key}`, "required field missing");
    if (Object.keys(result).some(key => !required.includes(key) && !optional.includes(key))) this.add(path, "unexpected fields");
    return result;
  }
  list(value: unknown, path: string, min: number, max: number): unknown[] {
    if (!Array.isArray(value) || value.length < min || value.length > max) {
      this.add(path, `expected list of ${min}–${max} entries`);
      return [];
    }
    return value;
  }
  text(value: unknown, path: string, max?: number, missingIsError = true): string {
    if (value === undefined && !missingIsError) return "";
    if (typeof value !== "string" || !value.trim() || /[\uD800-\uDFFF]/u.test(value)
      || (max !== undefined && Array.from(value).length > max)) {
      this.add(path, max === undefined ? "expected nonempty text" : `expected 1–${max} Unicode characters`);
      return "";
    }
    return value;
  }
  optionalText(value: unknown, path: string, max: number): string | undefined {
    if (value === undefined || value === null || typeof value === "string" && !value.trim()) return undefined;
    const parsed = this.text(value, path, max);
    return parsed || undefined;
  }
  merge(other: Issues) {
    for (const entry of other.entries) {
      const split = entry.indexOf(": ");
      this.add(split >= 0 ? entry.slice(0, split) : "$", split >= 0 ? entry.slice(split + 2) : entry);
    }
    if (other.omitted) this.omitted = true;
  }
  presentText(item: Record<string, unknown>, key: string, path: string, max: number) {
    return Object.hasOwn(item, key) ? this.text(item[key], `${path}.${key}`, max) : "";
  }
  choice<T extends string>(value: unknown, path: string, options: readonly T[]): T {
    if (!options.includes(value as T)) this.add(path, `expected ${options.join("|")}`);
    return value as T;
  }
  unique(seen: Set<string>, key: string, path: string) {
    if (seen.has(key)) this.add(path, "duplicate reference");
    seen.add(key);
  }
}

function isNewContract(run: DreamingV2Run) {
  const version = run.snapshot.preparation.resources.promptContractVersion;
  return version === 3 || version === DREAMING_V2_PROMPT_CONTRACT_VERSION;
}

function isFix7Contract(run: DreamingV2Run) {
  return run.snapshot.preparation.resources.promptContractVersion === DREAMING_V2_PROMPT_CONTRACT_VERSION;
}

function runAliasMap(run: DreamingV2Run) {
  return run.snapshot.preparation.resources.aliasMap;
}

function evidenceMergeVersion(run: DreamingV2Run) {
  return run.snapshot.preparation.resources.evidenceMergeVersion;
}

function inspectEvidence(value: unknown, path: string, issues: Issues, run: DreamingV2Run): Citation[] {
  const sources = new Set(run.snapshot.sources.map(source => source.eventId));
  const seen = new Set<string>();
  const result: Citation[] = [];
  const entries = evidenceMergeVersion(run) === 1 && Array.isArray(value) && value.length
    ? value : issues.list(value, path, 1, sources.size);
  if (evidenceMergeVersion(run) === 1 && Array.isArray(value) && value.length > sources.size) {
    issues.add(path, `expected at most ${sources.size} distinct events after grouping`);
  }
  entries.forEach((entry, index) => {
    const location = `${path}[${index}]`;
    const evidence = issues.object(entry, location, ["eventId", "stance", "reason"]);
    const eventId = Object.hasOwn(evidence, "eventId") ? issues.text(evidence.eventId, `${location}.eventId`, 200) : "";
    if (eventId && !sources.has(eventId)) issues.add(`${location}.eventId`, "source was not supplied");
    if (eventId) issues.unique(seen, eventId, `${location}.eventId`);
    const stance = Object.hasOwn(evidence, "stance")
      ? issues.choice(evidence.stance, `${location}.stance`, ["support", "contradict", "ambiguous"] as const) : "support";
    const reason = Object.hasOwn(evidence, "reason") ? issues.text(evidence.reason, `${location}.reason`, 400) : "";
    if (eventId && reason) result.push({ eventId, stance, reason });
  });
  return result;
}

function inspectCandidate(value: unknown, path: string, issues: Issues, run: DreamingV2Run, requireReason = !isNewContract(run)) {
  const required = ["key", ...identityFields, "evidence", ...(requireReason ? ["reason"] : [])];
  const item = issues.object(value, path, required, ["relatedHypothesisId", ...(requireReason ? [] : ["reason"])]);
  const active = run.snapshot.hypotheses.active;
  const key = Object.hasOwn(item, "key") ? issues.text(item.key, `${path}.key`, 200) : "";
  const old = active.find(record => record.id === key);
  if (key && !old && !/^new-[1-8]$/.test(key)) issues.add(`${path}.key`, "expected active hypothesis ID or new-1…new-8");
  const limits = { title: 120, statement: 1000, scopeOfClaim: 400, nextCheck: 600 } as const;
  const candidate: Partial<DreamingV2Candidate> = { key };
  for (const [field, limit] of Object.entries(limits) as Array<[keyof typeof limits, number]>) {
    if (Object.hasOwn(item, field)) candidate[field] = issues.text(item[field], `${path}.${field}`, limit);
  }
  if (Object.hasOwn(item, "reason")) {
    const reason = requireReason ? issues.text(item.reason, `${path}.reason`, 800) : issues.optionalText(item.reason, `${path}.reason`, 800);
    if (reason) candidate.reason = reason;
  }
  const related = item.relatedHypothesisId;
  if (old ? old.relatedHypothesisId !== related : related !== undefined
    && ![...active, ...run.snapshot.hypotheses.terminal].some(record => record.id === related)) {
    issues.add(`${path}.relatedHypothesisId`, "expected unchanged link or known hypothesis ID");
  }
  if (related !== undefined && typeof related === "string") candidate.relatedHypothesisId = related;
  candidate.evidence = inspectEvidence(item.evidence, `${path}.evidence`, issues, run);
  return { key, old, item, candidate: candidate as DreamingV2Candidate };
}

function inspectReflection(value: Record<string, unknown>, run: DreamingV2Run, issues: Issues): DreamingV2Reflection {
  issues.object(value, "$", ["version", "summary", "candidates"]);
  const seen = new Set<string>();
  const candidates: DreamingV2Candidate[] = [];
  issues.list(value.candidates, "$.candidates", 0, DREAMING_V2_LIMITS.candidates).forEach((candidate, index) => {
    const path = `$.candidates[${index}]`;
    const inspected = inspectCandidate(candidate, path, issues, run);
    if (inspected.key) issues.unique(seen, inspected.key, `${path}.key`);
    candidates.push(inspected.candidate);
  });
  return { version: (value.version as 2 | 3), summary: value.summary as string, candidates };
}

function validatePromotion(item: Record<string, unknown>, path: string, issues: Issues,
  decision: string, action: string, key: string, guidePromotions: Set<string>, guideDependencies: Array<{ key: string; path: string }>, expectedSize: number) {
  if (action === "PROMOTE") {
    if (decision === "INSUFFICIENT_EVIDENCE") issues.add(`${path}.action`, "promotion needs sufficient evidence");
    const promotion = issues.object(item.promotion, `${path}.promotion`, ["destination", "text", "requiresGuideKeys"]);
    const destination = Object.hasOwn(promotion, "destination")
      ? issues.choice(promotion.destination, `${path}.promotion.destination`, destinations) : "field_guide";
    if (Object.hasOwn(promotion, "text")) issues.text(promotion.text, `${path}.promotion.text`, 1200);
    if (destination === "field_guide") guidePromotions.add(key);
    const dependencies = new Set<string>();
    const dependencyPath = `${path}.promotion.requiresGuideKeys`;
    issues.list(promotion.requiresGuideKeys, dependencyPath, 0, destination === "field_guide" ? 0 : expectedSize).forEach((value, dependencyIndex) => {
      const depPath = `${dependencyPath}[${dependencyIndex}]`;
      const dependencyKey = issues.text(value, depPath, 200);
      if (dependencyKey) issues.unique(dependencies, dependencyKey, depPath);
      guideDependencies.push({ key: dependencyKey, path: depPath });
    });
  } else if (Object.hasOwn(item, "promotion")) {
    issues.add(`${path}.promotion`, "allowed only with PROMOTE");
  }
}

async function inspectLegacyReconsideration(value: Record<string, unknown>, run: DreamingV2Run,
  reflection: DreamingV2Reflection, issues: Issues): Promise<DreamingV2ResolvedPlan> {
  issues.object(value, "$", ["version", "decision", "summary", "decisions", "maintenance"]);
  const global = issues.choice(value.decision, "$.decision", ["ACCEPT", "REVISE", "INSUFFICIENT_EVIDENCE"] as const);
  const expected = new Set(reflection.candidates.map(item => item.key));
  const seen = new Set<string>();
  const guidePromotions = new Set<string>();
  const guideDependencies: Array<{ key: string; path: string }> = [];
  const decisions: DreamingV2ResolvedDecision[] = [];
  issues.list(value.decisions, "$.decisions", expected.size, expected.size).forEach((entry, index) => {
    const path = `$.decisions[${index}]`;
    const item = issues.object(entry, path, ["key", "action", "assessment", "candidate", "reason"], ["promotion"]);
    const key = Object.hasOwn(item, "key") ? issues.text(item.key, `${path}.key`, 200) : "";
    if (key && !expected.has(key)) issues.add(`${path}.key`, "key was not accepted in Reflection");
    if (key) issues.unique(seen, key, `${path}.key`);
    const action = Object.hasOwn(item, "action") ? issues.choice(item.action, `${path}.action`, actions) : "KEEP";
    const assessment = Object.hasOwn(item, "assessment") ? issues.choice(item.assessment, `${path}.assessment`, assessments) : "unchanged";
    const reason = Object.hasOwn(item, "reason") ? issues.text(item.reason, `${path}.reason`, 800) : "";
    const candidate = inspectCandidate(item.candidate, `${path}.candidate`, issues, run, true);
    if (candidate.key && candidate.key !== key) issues.add(`${path}.candidate.key`, "expected decision key");
    if (action === "KEEP" && candidate.old && identityFields.some(field => candidate.item[field] !== candidate.old?.[field])) {
      issues.add(`${path}.candidate`, "KEEP must preserve title, statement, scopeOfClaim and nextCheck");
    }
    validatePromotion(item, path, issues, global, action, key, guidePromotions, guideDependencies, expected.size);
    decisions.push({ key, action, assessment, candidate: candidate.candidate, reason,
      ...(item.promotion && typeof item.promotion === "object" ? { promotion: item.promotion as LegacyDecision["promotion"] } : {}) });
  });
  for (const { key, path } of guideDependencies) if (!guidePromotions.has(key)) issues.add(path, "expected an approved Field Guide promotion key");

  const documents = new Set<string>();
  const sessions = new Set(run.snapshot.sources.map(source => source.sessionId));
  const maintenance: DreamingV2ResolvedPlan["maintenance"] = [];
  issues.list(value.maintenance, "$.maintenance", 0, global === "INSUFFICIENT_EVIDENCE" ? 0 : 2).forEach((entry, index) => {
    const path = `$.maintenance[${index}]`;
    const item = issues.object(entry, path, ["destination", "intent", "priorText", "sourceIds"]);
    const destination = Object.hasOwn(item, "destination") ? issues.choice(item.destination, `${path}.destination`, destinations) : "field_guide";
    issues.unique(documents, destination, `${path}.destination`);
    const intent = Object.hasOwn(item, "intent") ? issues.text(item.intent, `${path}.intent`, 800) : "";
    const fragment = Object.hasOwn(item, "priorText") ? issues.text(item.priorText, `${path}.priorText`, 1200) : "";
    const { memory } = run.snapshot.preparation;
    const base = destination === "field_guide" ? memory.fieldGuide : memory.viewerNotes;
    let resolvedRange: DreamingV2ResolvedPlan["maintenance"][number]["resolvedRange"];
    if (fragment) {
      const resolved = resolveDreamingHistoricalQuote(base.content, fragment);
      if (resolved.kind === "missing") issues.add(`${path}.priorText`, "literal fragment absent from base document, including safe Markdown/whitespace compatibility view");
      else if (resolved.kind === "ambiguous") issues.add(`${path}.priorText`, `fragment matches ${resolved.count} ranges; choose an unambiguous excerpt`);
      else resolvedRange = { start: resolved.match.start, end: resolved.match.end, method: resolved.match.method, sha256: "" };
    }
    const sourceIds: string[] = [];
    const sourceSeen = new Set<string>();
    issues.list(item.sourceIds, `${path}.sourceIds`, 1, sessions.size).forEach((source, sourceIndex) => {
      const field = `${path}.sourceIds[${sourceIndex}]`;
      const id = issues.text(source, field, 200);
      if (id && !sessions.has(id)) issues.add(field, "session was not supplied");
      if (id) issues.unique(sourceSeen, id, field);
      if (id) sourceIds.push(id);
    });
    maintenance.push({ id: `M-${destination === "field_guide" ? "FG" : "VN"}-${index + 1}`, destination, intent, priorText: fragment, sourceIds,
      ...(resolvedRange ? { resolvedRange } : {}) });
  });
  for (const item of maintenance) if (item.resolvedRange) item.resolvedRange.sha256 = await sha256Text(
    (item.destination === "field_guide" ? run.snapshot.preparation.memory.fieldGuide.content : run.snapshot.preparation.memory.viewerNotes.content)
      .slice(item.resolvedRange.start, item.resolvedRange.end));
  return { version: 2, decision: global, summary: value.summary as string, decisions, maintenance };
}

function compactCandidate(run: DreamingV2Run, reflectionCandidate: DreamingV2Candidate, item: Record<string, unknown>, path: string,
  action: typeof actions[number], issues: Issues) {
  const old = run.snapshot.hypotheses.active.find(record => record.id === reflectionCandidate.key);
  const base: DreamingV2Candidate = old ? {
    key: old.id, title: old.title, statement: old.statement, scopeOfClaim: old.scopeOfClaim, nextCheck: old.nextCheck,
    ...(old.relatedHypothesisId === undefined ? {} : { relatedHypothesisId: old.relatedHypothesisId }),
    ...(reflectionCandidate.reason ? { reason: reflectionCandidate.reason } : {}), evidence: reflectionCandidate.evidence,
  } : structuredClone(reflectionCandidate);
  if (action === "PROMOTE" || (!old && action !== "REVISE")) return structuredClone(reflectionCandidate);
  if (action !== "REVISE") return base;
  const revise = issues.object(item.revise, `${path}.revise`, [], [...identityFields, "reason", "relatedHypothesisId", "evidence"]);
  const candidate = { ...base };
  for (const [field, limit] of [["title", 120], ["statement", 1000], ["scopeOfClaim", 400], ["nextCheck", 600], ["reason", 800]] as const) {
    if (!Object.hasOwn(revise, field)) continue;
    const parsed = field === "reason" ? issues.optionalText(revise[field], `${path}.revise.${field}`, limit)
      : issues.text(revise[field], `${path}.revise.${field}`, limit);
    if (parsed !== undefined) (candidate as unknown as Record<string, unknown>)[field] = parsed;
  }
  if (Object.hasOwn(revise, "relatedHypothesisId")) {
    const related = revise.relatedHypothesisId;
    if (old) {
      const normalized = related === null ? undefined : related;
      if (normalized !== old.relatedHypothesisId) {
        issues.add(`${path}.revise.relatedHypothesisId`, "existing hypothesis link is immutable");
      }
    } else if (related === null) delete candidate.relatedHypothesisId;
    else {
      const known = [...run.snapshot.hypotheses.active, ...run.snapshot.hypotheses.terminal].some(record => record.id === related);
      if (typeof related !== "string" || !related.trim() || !known) issues.add(`${path}.revise.relatedHypothesisId`, "expected null or known hypothesis ID");
      else candidate.relatedHypothesisId = related;
    }
  }
  if (Object.hasOwn(revise, "evidence")) candidate.evidence = inspectEvidence(revise.evidence, `${path}.revise.evidence`, issues, run);
  return candidate;
}

async function inspectCompactReconsideration(value: Record<string, unknown>, run: DreamingV2Run,
  reflection: DreamingV2Reflection, issues: Issues, allowDeferredMaintenance = false): Promise<DreamingV2ResolvedPlan> {
  issues.object(value, "$", ["version", "decision", "summary", "decisions", "maintenance"]);
  const global = issues.choice(value.decision, "$.decision", ["ACCEPT", "REVISE", "INSUFFICIENT_EVIDENCE"] as const);
  const expectedCandidates = new Map(reflection.candidates.map(item => [item.key, item]));
  const expected = new Set(expectedCandidates.keys());
  const seen = new Set<string>();
  const guidePromotions = new Set<string>();
  const guideDependencies: Array<{ key: string; path: string }> = [];
  const decisions: DreamingV2ResolvedDecision[] = [];
  issues.list(value.decisions, "$.decisions", expected.size, expected.size).forEach((entry, index) => {
    const path = `$.decisions[${index}]`;
    const item = issues.object(entry, path, ["key", "action", "assessment"], ["reason", "cause", "revise", "promotion"]);
    const key = Object.hasOwn(item, "key") ? issues.text(item.key, `${path}.key`, 200) : "";
    const reflected = expectedCandidates.get(key);
    if (key && !reflected) issues.add(`${path}.key`, "key was not accepted in Reflection");
    if (key) issues.unique(seen, key, `${path}.key`);
    const action = Object.hasOwn(item, "action") ? issues.choice(item.action, `${path}.action`, actions) : "KEEP";
    const assessment = Object.hasOwn(item, "assessment") ? issues.choice(item.assessment, `${path}.assessment`, assessments) : "unchanged";
    const reason = Object.hasOwn(item, "reason") ? issues.optionalText(item.reason, `${path}.reason`, 800) : undefined;
    const cause = Object.hasOwn(item, "cause") ? issues.choice(item.cause, `${path}.cause`, causes) : undefined;
    if (action !== "REVISE" && Object.hasOwn(item, "revise")) issues.add(`${path}.revise`, "allowed only with REVISE");
    const candidate = reflected ? compactCandidate(run, reflected, item, path, action, issues) : ({ key, title: "", statement: "", scopeOfClaim: "", nextCheck: "", evidence: [] } as DreamingV2Candidate);
    const old = run.snapshot.hypotheses.active.find(record => record.id === key);
    const indexOnlyIds = new Set(run.snapshot.preparation.resources.hypothesisView?.omittedIds ?? []);
    if (isFix7Contract(run) && old && indexOnlyIds.has(old.id) && (action === "REJECT" || action === "ARCHIVE" || action === "PROMOTE")) {
      issues.add(`${path}.action`, "index-only hypothesis without full evidence details cannot be closed or promoted");
    }
    const reviseObject = action === "REVISE" && item.revise && typeof item.revise === "object" && !Array.isArray(item.revise)
      ? item.revise as Record<string, unknown> : undefined;
    const changed = !!old && (identityFields.some(field => candidate[field] !== old[field])
      || candidate.relatedHypothesisId !== old.relatedHypothesisId)
      || !!reviseObject && ((typeof reviseObject.reason === "string" && !!reviseObject.reason.trim()) || Object.hasOwn(reviseObject, "evidence"));
    if ((action === "REVISE" && changed || action === "ARCHIVE" || action === "REJECT" && !!old) && !reason) {
      issues.add(`${path}.reason`, "required for a material revision or removal of an existing hypothesis");
    }
    if (action === "REJECT" && !old && !reason && !cause) issues.add(`${path}.cause`, "new rejected candidate needs a cause code or short comment");
    validatePromotion(item, path, issues, global, action, key, guidePromotions, guideDependencies, expected.size);
    decisions.push({ key, action, assessment, candidate, ...(reason ? { reason } : {}), ...(cause ? { cause } : {}),
      ...(item.promotion && typeof item.promotion === "object" ? { promotion: item.promotion as CompactDecision["promotion"] } : {}) });
  });
  for (const key of expected) if (!seen.has(key)) issues.add("$.decisions", `missing decision for ${key}`);
  for (const { key, path } of guideDependencies) if (!guidePromotions.has(key)) issues.add(path, "expected an approved Field Guide promotion key");

  const documents = new Set<string>();
  const sessions = new Set(run.snapshot.sources.map(source => source.sessionId));
  const fragmentMaps = run.snapshot.preparation.resources.fragmentMaps;
  const maintenance: DreamingV2ResolvedPlan["maintenance"] = [];
  const deferredMaintenance: NonNullable<DreamingV2ResolvedPlan["deferredMaintenance"]> = [];
  const maintenanceCounts = { field_guide: 0, viewer_notes: 0 };
  const maintenanceIssues = new Issues();
  issues.list(value.maintenance, "$.maintenance", 0, global === "INSUFFICIENT_EVIDENCE" ? 0 : 2).forEach((entry, index) => {
    const path = `$.maintenance[${index}]`;
    const before = maintenanceIssues.entries.length;
    const item = maintenanceIssues.object(entry, path, ["destination", "intent", "fragmentId", "sourceIds"]);
    const destination = Object.hasOwn(item, "destination") ? maintenanceIssues.choice(item.destination, `${path}.destination`, destinations) : "field_guide";
    if (destinations.includes(destination as Destination)) maintenanceIssues.unique(documents, destination, `${path}.destination`);
    const intent = Object.hasOwn(item, "intent") ? maintenanceIssues.text(item.intent, `${path}.intent`, 800) : "";
    const fragmentId = Object.hasOwn(item, "fragmentId") ? maintenanceIssues.text(item.fragmentId, `${path}.fragmentId`, 32) : "";
    const fragments = fragmentMaps?.[destination as Destination] ?? [];
    const targetFragment = fragmentId ? fragments.find(fragment => fragment.id === fragmentId) : undefined;
    if (fragmentId && !targetFragment) maintenanceIssues.add(`${path}.fragmentId`, "unknown fragment ID for frozen document");
    else if (isFix7Contract(run) && targetFragment?.oversized) {
      maintenanceIssues.add(`${path}.fragmentId`, "fragment exceeds the 1200-character indivisible replacement limit and cannot be targeted by maintenance");
    }
    const sourceIds: string[] = [];
    const sourceSeen = new Set<string>();
    maintenanceIssues.list(item.sourceIds, `${path}.sourceIds`, 1, sessions.size).forEach((source, sourceIndex) => {
      const field = `${path}.sourceIds[${sourceIndex}]`;
      const id = maintenanceIssues.text(source, field, 200);
      if (id && !sessions.has(id)) maintenanceIssues.add(field, "session was not supplied");
      if (id) maintenanceIssues.unique(sourceSeen, id, field);
      if (id && sessions.has(id)) sourceIds.push(id);
    });
    if (!destinations.includes(destination as Destination)) return;
    maintenanceCounts[destination as Destination]++;
    const id = `M-${destination === "field_guide" ? "FG" : "VN"}-${maintenanceCounts[destination as Destination]}`;
    if (maintenanceIssues.entries.length === before) maintenance.push({ id, destination: destination as Destination, intent, fragmentId, sourceIds });
    else if (allowDeferredMaintenance) deferredMaintenance.push({ id, destination: destination as Destination, intent, sourceIds, cause: "invalidated" });
  });
  if (!allowDeferredMaintenance) issues.merge(maintenanceIssues);

  // If the final repair intentionally omits a maintenance item that was the only
  // invalid part of the first response, keep its fate explicit instead of
  // silently deleting it. At most one maintenance item per document is allowed.
  if (allowDeferredMaintenance) {
    const currentDestinations = new Set([...maintenance.map(item => item.destination), ...deferredMaintenance.map(item => item.destination)]);
    const first = run.attempts.find(attempt => attempt.operation === "reconsideration" && attempt.slot === 0
      && attempt.outcome?.kind === "response_received" && attempt.outcome.validation?.kind === "rejected");
    if (first?.outcome?.kind === "response_received") {
      try {
        const prior = decodeDreamingV2AnalysisJson(first.outcome.receipt.text, "reconsideration", run.snapshot.sources,
          evidenceMergeVersion(run), runAliasMap(run)).value;
        const priorMaintenance = Array.isArray(prior.maintenance) ? prior.maintenance : [];
        for (const entry of priorMaintenance) {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
          const item = entry as Record<string, unknown>;
          const destination = destinations.includes(item.destination as Destination) ? item.destination as Destination : undefined;
          if (!destination || currentDestinations.has(destination)) continue;
          const sourceIds = Array.isArray(item.sourceIds) ? item.sourceIds.filter((id): id is string => typeof id === "string" && sessions.has(id)) : [];
          const intent = typeof item.intent === "string" && item.intent.trim() ? item.intent : "Unresolved maintenance from the first repair attempt.";
          const id = `M-${destination === "field_guide" ? "FG" : "VN"}-1`;
          deferredMaintenance.push({ id, destination, intent, sourceIds, cause: "invalidated" });
          currentDestinations.add(destination);
        }
      } catch { /* The first unreadable response cannot authorize maintenance. */ }
    }
  }
  return { version: 3, decision: global, summary: value.summary as string, decisions, maintenance,
    ...(deferredMaintenance.length ? { deferredMaintenance } : {}) };
}


async function mergeAcceptedCompactDecisionDraft(run: DreamingV2Run, current: Record<string, unknown>, reflection: DreamingV2Reflection) {
  const first = run.attempts.find(attempt => attempt.operation === "reconsideration" && attempt.slot === 0
    && attempt.outcome?.kind === "response_received" && attempt.outcome.validation?.kind === "rejected");
  if (first?.outcome?.kind !== "response_received") return current;
  try {
    const decoded = decodeDreamingV2AnalysisJson(first.outcome.receipt.text, "reconsideration", run.snapshot.sources,
      evidenceMergeVersion(run), runAliasMap(run));
    const priorIssues = new Issues();
    await inspectCompactReconsideration(decoded.value, run, reflection, priorIssues);
    if (priorIssues.omitted) return current;

    const priorDecisions = Array.isArray(decoded.value.decisions) ? decoded.value.decisions : [];
    const repairDecisions = Array.isArray(current.decisions) ? current.decisions : [];
    const priorDecisionCounts = new Map<string, number>();
    const repairDecisionCounts = new Map<string, number>();
    const repairByKey = new Map<string, unknown>();
    for (const entry of priorDecisions) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const key = (entry as Record<string, unknown>).key;
      if (typeof key === "string") priorDecisionCounts.set(key, (priorDecisionCounts.get(key) ?? 0) + 1);
    }
    for (const entry of repairDecisions) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const key = (entry as Record<string, unknown>).key;
      if (typeof key === "string") {
        repairDecisionCounts.set(key, (repairDecisionCounts.get(key) ?? 0) + 1);
        if (!repairByKey.has(key)) repairByKey.set(key, entry);
      }
    }
    const acceptedPriorDecisions = new Map<string, unknown>();
    priorDecisions.forEach((entry, index) => {
      const path = `$.decisions[${index}]`;
      if (!entry || typeof entry !== "object" || Array.isArray(entry)
        || priorIssues.entries.some(issue => issue.startsWith(path))) return;
      const key = (entry as Record<string, unknown>).key;
      if (typeof key === "string" && priorDecisionCounts.get(key) === 1) acceptedPriorDecisions.set(key, entry);
    });
    const mergedDecisions = reflection.candidates.flatMap(candidate => {
      if (repairByKey.has(candidate.key)) return [repairByKey.get(candidate.key)];
      if (acceptedPriorDecisions.has(candidate.key)) return [acceptedPriorDecisions.get(candidate.key)];
      return [];
    });
    // Keep malformed, unknown and duplicate repair entries visible to the normal validator instead of silently dropping them.
    const emittedRepairKeys = new Set<string>();
    for (const entry of repairDecisions) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) { mergedDecisions.push(entry); continue; }
      const key = (entry as Record<string, unknown>).key;
      if (typeof key !== "string" || !reflection.candidates.some(candidate => candidate.key === key)) { mergedDecisions.push(entry); continue; }
      if (emittedRepairKeys.has(key) || (repairDecisionCounts.get(key) ?? 0) > 1 && repairByKey.get(key) !== entry) mergedDecisions.push(entry);
      emittedRepairKeys.add(key);
    }

    const priorMaintenance = Array.isArray(decoded.value.maintenance) ? decoded.value.maintenance : [];
    const repairMaintenance = Array.isArray(current.maintenance) ? current.maintenance : [];
    const priorDestinationCounts = new Map<string, number>();
    const repairDestinationCounts = new Map<string, number>();
    const repairByDestination = new Map<string, unknown>();
    for (const entry of priorMaintenance) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const destination = (entry as Record<string, unknown>).destination;
      if (typeof destination === "string") priorDestinationCounts.set(destination, (priorDestinationCounts.get(destination) ?? 0) + 1);
    }
    for (const entry of repairMaintenance) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const destination = (entry as Record<string, unknown>).destination;
      if (typeof destination === "string") {
        repairDestinationCounts.set(destination, (repairDestinationCounts.get(destination) ?? 0) + 1);
        if (!repairByDestination.has(destination)) repairByDestination.set(destination, entry);
      }
    }
    const acceptedPriorMaintenance = new Map<string, unknown>();
    priorMaintenance.forEach((entry, index) => {
      const path = `$.maintenance[${index}]`;
      if (!entry || typeof entry !== "object" || Array.isArray(entry)
        || priorIssues.entries.some(issue => issue.startsWith(path))) return;
      const destination = (entry as Record<string, unknown>).destination;
      if (typeof destination === "string" && priorDestinationCounts.get(destination) === 1) acceptedPriorMaintenance.set(destination, entry);
    });
    const mergedMaintenance: unknown[] = [];
    for (const destination of destinations) {
      if (repairByDestination.has(destination)) mergedMaintenance.push(repairByDestination.get(destination));
      else if (acceptedPriorMaintenance.has(destination)) mergedMaintenance.push(acceptedPriorMaintenance.get(destination));
    }
    const emittedRepairDestinations = new Set<string>();
    for (const entry of repairMaintenance) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) { mergedMaintenance.push(entry); continue; }
      const destination = (entry as Record<string, unknown>).destination;
      if (typeof destination !== "string" || !destinations.includes(destination as Destination)) { mergedMaintenance.push(entry); continue; }
      if (emittedRepairDestinations.has(destination)
        || (repairDestinationCounts.get(destination) ?? 0) > 1 && repairByDestination.get(destination) !== entry) mergedMaintenance.push(entry);
      emittedRepairDestinations.add(destination);
    }
    return { ...current, decisions: mergedDecisions, maintenance: mergedMaintenance };
  } catch {
    return current;
  }
}

async function preserveAcceptedCompactDecisionDraft(run: DreamingV2Run, current: Record<string, unknown>, reflection: DreamingV2Reflection, issues: Issues) {
  const first = run.attempts.find(attempt => attempt.operation === "reconsideration" && attempt.slot === 0
    && attempt.outcome?.kind === "response_received" && attempt.outcome.validation?.kind === "rejected");
  if (first?.outcome?.kind !== "response_received") return;
  try {
    const decoded = decodeDreamingV2AnalysisJson(first.outcome.receipt.text, "reconsideration", run.snapshot.sources,
      evidenceMergeVersion(run), runAliasMap(run));
    const priorIssues = new Issues();
    await inspectCompactReconsideration(decoded.value, run, reflection, priorIssues);
    if (priorIssues.omitted) return;

    const prior = Array.isArray(decoded.value.decisions) ? decoded.value.decisions : [];
    const now = Array.isArray(current.decisions) ? current.decisions : [];
    const priorCounts = new Map<string, number>();
    for (const entry of prior) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const key = (entry as Record<string, unknown>).key;
      if (typeof key === "string") priorCounts.set(key, (priorCounts.get(key) ?? 0) + 1);
    }
    prior.forEach((entry, index) => {
      const path = `$.decisions[${index}]`;
      if (!entry || typeof entry !== "object" || Array.isArray(entry)
        || priorIssues.entries.some(issue => issue.startsWith(path))) return;
      const key = (entry as Record<string, unknown>).key;
      if (typeof key !== "string" || priorCounts.get(key) !== 1) return;
      const currentIndex = now.findIndex(item => !!item && typeof item === "object" && !Array.isArray(item)
        && (item as Record<string, unknown>).key === key);
      if (currentIndex < 0) return;
      if (canonicalDreamingJson(now[currentIndex]) !== canonicalDreamingJson(entry)) {
        issues.add(`$.decisions[${currentIndex}]`, "accepted decision changed outside the reported repair scope");
      }
    });

    const priorMaintenance = Array.isArray(decoded.value.maintenance) ? decoded.value.maintenance : [];
    const currentMaintenance = Array.isArray(current.maintenance) ? current.maintenance : [];
    const destinationCounts = new Map<string, number>();
    for (const entry of priorMaintenance) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const destination = (entry as Record<string, unknown>).destination;
      if (typeof destination === "string") destinationCounts.set(destination, (destinationCounts.get(destination) ?? 0) + 1);
    }
    priorMaintenance.forEach((entry, index) => {
      const path = `$.maintenance[${index}]`;
      if (!entry || typeof entry !== "object" || Array.isArray(entry)
        || priorIssues.entries.some(issue => issue.startsWith(path))) return;
      const destination = (entry as Record<string, unknown>).destination;
      if (typeof destination !== "string" || destinationCounts.get(destination) !== 1) return;
      const currentIndex = currentMaintenance.findIndex(item => !!item && typeof item === "object" && !Array.isArray(item)
        && (item as Record<string, unknown>).destination === destination);
      if (currentIndex < 0) return;
      if (canonicalDreamingJson(currentMaintenance[currentIndex]) !== canonicalDreamingJson(entry)) {
        issues.add(`$.maintenance[${currentIndex}]`, "accepted maintenance changed outside the reported repair scope");
      }
    });
  } catch {
    // An unreadable first response provides no safe partial checkpoint to preserve.
  }
}

/**
 * FIX7-G: Merge repaired Reflection candidates from slot 1 with valid frozen candidates from slot 0.
 * If slot 0 failed for capacity, allow full shortening/rewriting without freezing valid candidates.
 * Enforces repair scope: slot 1 may only repair reported invalid/colliding keys from slot 0 and
 * cannot silently introduce unrelated candidate keys or drop unrepaired keys without omission tracking.
 */
function mergeAcceptedReflectionDraft(
  run: DreamingV2Run, current: Record<string, unknown>, issues: Issues,
): {
  value: Record<string, unknown>;
  repair?: { firstRawSha256: string; refs: number[] };
  omittedFromPrior?: Array<{ key: string; reason: string }>;
  outOfScopeKeys?: string[];
} {
  const first = run.attempts.find(attempt => attempt.operation === "reflection" && attempt.slot === 0
    && attempt.outcome?.kind === "response_received" && attempt.outcome.validation?.kind === "rejected");
  if (first?.outcome?.kind !== "response_received" || first.outcome.validation?.kind !== "rejected") return { value: current };
  if (first.outcome.validation.reason === "capacity") return { value: current };
  if (!Array.isArray(current.candidates)) return { value: current };
  try {
    const priorDecoded = decodeDreamingV2AnalysisJson(first.outcome.receipt.text, "reflection", run.snapshot.sources,
      evidenceMergeVersion(run), runAliasMap(run));
    const priorIssues = new Issues();
    inspectReflection(priorDecoded.value, run, priorIssues);
    if (priorIssues.omitted || !Array.isArray(priorDecoded.value.candidates)) return { value: current };
    const prior = priorDecoded.value.candidates;
    const now = current.candidates;

    // Identify keys that collided in slot 0 (whole colliding group must be repaired, not frozen).
    const priorKeyCounts = new Map<string, number>();
    let hasUnkeyedPriorError = false;
    for (const entry of prior) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        hasUnkeyedPriorError = true;
        continue;
      }
      const k = (entry as Record<string, unknown>).key;
      if (typeof k === "string" && k.trim()) priorKeyCounts.set(k, (priorKeyCounts.get(k) ?? 0) + 1);
      else hasUnkeyedPriorError = true;
    }
    const frozenValid = new Map<string, { entry: unknown; index: number }>();
    const priorErrorByKey = new Map<string, string>();
    prior.forEach((entry, index) => {
      const path = `$.candidates[${index}]`;
      const matchingIssue = priorIssues.entries.find(issue => issue.startsWith(path));
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return;
      const k = (entry as Record<string, unknown>).key;
      if (typeof k !== "string" || !k.trim()) return;
      if (!matchingIssue && priorKeyCounts.get(k) === 1) {
        frozenValid.set(k, { entry, index });
      } else if (!priorErrorByKey.has(k)) {
        priorErrorByKey.set(k, matchingIssue ?? ((priorKeyCounts.get(k) ?? 0) > 1 ? "duplicate key collision" : "invalid in first attempt"));
      }
    });
    if (!frozenValid.size) return { value: current };

    const repairableKeys = new Set<string>();
    for (const k of priorKeyCounts.keys()) {
      if (!frozenValid.has(k)) repairableKeys.add(k);
    }

    // Reject unauthorized modifications of frozen valid candidates and out-of-scope new keys in slot 1.
    const repairByKey = new Map<string, { entry: unknown; index: number }>();
    const unpositioned: Array<{ entry: unknown; index: number }> = [];
    const outOfScopeKeys: string[] = [];
    const seenOutOfScope = new Set<string>();
    now.forEach((entry, currentIndex) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        unpositioned.push({ entry, index: currentIndex });
        return;
      }
      const k = (entry as Record<string, unknown>).key;
      if (typeof k !== "string") { unpositioned.push({ entry, index: currentIndex }); return; }
      const frozen = frozenValid.get(k);
      if (frozen) {
        if (canonicalDreamingJson(entry) !== canonicalDreamingJson(frozen.entry)) {
          issues.add(`$.candidates[${currentIndex}]`, "accepted reflection candidate changed outside the reported repair scope");
        }
        return;
      }
      if (!repairableKeys.has(k)) {
        if (!hasUnkeyedPriorError) {
          issues.add(`$.candidates[${currentIndex}].key`, `candidate key "${k}" is outside the reported repair scope`);
          if (!seenOutOfScope.has(k)) {
            seenOutOfScope.add(k);
            outOfScopeKeys.push(k);
          }
          return;
        }
        unpositioned.push({ entry, index: currentIndex });
        return;
      }
      if (!repairByKey.has(k)) repairByKey.set(k, { entry, index: currentIndex });
      else unpositioned.push({ entry, index: currentIndex });
    });

    const merged: unknown[] = [];
    const refs: number[] = [];
    const consumed = new Set<string>();
    const omittedFromPrior: Array<{ key: string; reason: string }> = [];
    prior.forEach((entry, index) => {
      const k = entry && typeof entry === "object" && !Array.isArray(entry) ? (entry as Record<string, unknown>).key : undefined;
      if (typeof k !== "string" || !k.trim() || consumed.has(k)) return;
      const frozen = frozenValid.get(k);
      if (frozen && frozen.index === index) {
        merged.push(frozen.entry);
        refs.push(-1 - index);
        consumed.add(k);
        return;
      }
      const repaired = repairByKey.get(k);
      if (repaired) {
        merged.push(repaired.entry);
        refs.push(repaired.index);
        consumed.add(k);
        return;
      }
      consumed.add(k);
      omittedFromPrior.push({
        key: k,
        reason: `${priorErrorByKey.get(k) ?? "invalid in first attempt"}; omitted in repair attempt`,
      });
    });
    const usedRepairIndices = new Set(refs.filter(r => r >= 0));
    for (const item of unpositioned) {
      if (usedRepairIndices.has(item.index)) continue;
      merged.push(item.entry);
      refs.push(item.index);
      usedRepairIndices.add(item.index);
    }
    const usesPrior = refs.some(r => r < 0);
    return {
      value: { ...current, candidates: merged },
      ...(usesPrior ? { repair: { firstRawSha256: first.outcome.receipt.rawSha256, refs } } : {}),
      ...(omittedFromPrior.length ? { omittedFromPrior } : {}),
      ...(outOfScopeKeys.length ? { outOfScopeKeys } : {}),
    };
  } catch {
    return { value: current };
  }
}

/**
 * FIX7-G: On final Reflection repair (slot 1), if a subset of candidates is still invalid,
 * extract the maximal self-consistent valid subset without inventing sources or closing hypotheses.
 */
function extractConsistentReflectionSubset(
  value: Record<string, unknown>,
  run: DreamingV2Run,
  priorOmitted: readonly { key: string; reason: string }[] = [],
  outOfScopeKeys: readonly string[] = [],
): { value: Record<string, unknown>; reflection: DreamingV2Reflection; omitted: Array<{ key: string; reason: string }> } | undefined {
  if (value.version !== 3 || typeof value.summary !== "string" || !value.summary.trim() || !Array.isArray(value.candidates)) {
    return undefined;
  }
  const keyCounts = new Map<string, number>();
  for (const entry of value.candidates) {
    if (entry && typeof entry === "object" && !Array.isArray(entry) && typeof (entry as Record<string, unknown>).key === "string") {
      const k = (entry as Record<string, unknown>).key as string;
      keyCounts.set(k, (keyCounts.get(k) ?? 0) + 1);
    }
  }
  const validRaw: unknown[] = [];
  const validCandidates: DreamingV2Candidate[] = [];
  const omitted: Array<{ key: string; reason: string }> = [...priorOmitted];
  const omittedKeys = new Set(omitted.map(item => item.key));
  const outOfScopeSet = new Set(outOfScopeKeys);
  value.candidates.forEach((entry, index) => {
    const itemIssues = new Issues();
    const inspected = inspectCandidate(entry, `$.candidates[${index}]`, itemIssues, run);
    const key = inspected.key || `candidate#${index + 1}`;
    if (inspected.key && outOfScopeSet.has(inspected.key)) {
      itemIssues.add(`$.candidates[${index}].key`, `candidate key "${inspected.key}" is outside the reported repair scope`);
    }
    if (inspected.key && (keyCounts.get(inspected.key) ?? 0) > 1) {
      itemIssues.add(`$.candidates[${index}].key`, "duplicate key collision");
    }
    if (!itemIssues.entries.length && validRaw.length < DREAMING_V2_LIMITS.candidates) {
      validRaw.push(entry);
      validCandidates.push(inspected.candidate);
    } else if (!omittedKeys.has(key)) {
      omittedKeys.add(key);
      omitted.push({ key, reason: itemIssues.entries[0] ?? "exceeds candidate limit" });
    }
  });
  for (const key of outOfScopeKeys) {
    if (!omittedKeys.has(key)) {
      omittedKeys.add(key);
      omitted.push({ key, reason: `candidate key "${key}" is outside the reported repair scope` });
    }
  }
  if (!validRaw.length || !omitted.length) return undefined;
  const subsetValue = { version: 3, summary: value.summary, candidates: validRaw };
  const verifyIssues = new Issues();
  const reflection = inspectReflection(subsetValue, run, verifyIssues);
  if (verifyIssues.entries.length) return undefined;
  return { value: subsetValue, reflection, omitted };
}

function reasonForRevision(decision: DreamingV2ResolvedDecision, includeSource: boolean) {
  if (!includeSource) return { reason: decision.reason ?? "" };
  if (decision.reason?.trim()) return { reason: decision.reason.trim(), reasonSource: "model_decision" as const };
  if (decision.candidate.reason?.trim()) return { reason: decision.candidate.reason.trim(), reasonSource: "hypothesis_basis" as const };
  const label = decision.action === "PROMOTE" ? "PROMOTE" : decision.action === "KEEP" ? "KEEP" : decision.action;
  return { reason: `${label} accepted without a separate model decision comment.`, reasonSource: "system_action" as const };
}

async function makeSettlement(run: DreamingV2Run, reply: DreamingV2ResolvedPlan, receiptSha256: string,
  analysisCanonical: string): Promise<HypothesisSettlement> {
  const revisions: HypothesisRevision[] = [];
  const evidence: HypothesisEvidence[] = [];
  const active = new Map(run.snapshot.hypotheses.active.map(item => [item.id, item]));
  const sources = new Map(run.snapshot.sources.map(source => [source.eventId, source]));
  for (const decision of reply.decisions) {
    const { candidate, action } = decision;
    const previous = active.get(decision.key);
    if (!previous && (action === "ARCHIVE" || action === "REJECT")) continue;
    const id = previous?.id ?? `hyp-${await sha256Text(canonicalDreamingJson([run.id, decision.key]))}`;
    const { title, statement, scopeOfClaim, nextCheck, relatedHypothesisId } = candidate;
    const reason = reasonForRevision(decision, isNewContract(run));
    revisions.push({ id, revision: (previous?.revision ?? 0) + 1, title, statement, scopeOfClaim, nextCheck,
      ...(relatedHypothesisId === undefined ? {} : { relatedHypothesisId }), ...reason,
      assessment: decision.assessment, lifecycle: action === "ARCHIVE" ? "archived" : action === "REJECT" ? "rejected" : "open" });
    for (const citation of candidate.evidence) {
      const source = sources.get(citation.eventId);
      if (!source?.sha256) throw new Error("Missing validated Dreaming evidence source.");
      evidence.push({ ...citation, hypothesisId: id, sessionId: source.sessionId, sourceSha256: source.sha256 });
    }
  }
  await applyHypothesisRevisions(
    run.snapshot.hypotheses, revisions, false,
    isFix7Contract(run) ? undefined : { maxCatalogTokens: DREAMING_V2_LIMITS.catalogTokens },
  );
  const binding = isNewContract(run) ? {
    analysisCanonicalSha256: await sha256Text(analysisCanonical),
    decisionPlanSha256: await sha256Text(canonicalDreamingJson(reply)),
    planVersion: 2 as const, validatorVersion: 2 as const,
  } : undefined;
  const digest = dreamingSettlementDigestPayload({ evidence, revisions, binding });
  return { receiptSha256, planSha256: await sha256Text(canonicalDreamingJson(digest)), revisions, evidence, ...(binding ? { binding } : {}) };
}

export async function validateDreamingV2Reply(
  run: DreamingV2Run, phase: "reflection" | "reconsideration", raw: string, reflection?: DreamingV2Reflection,
) {
  let decoded;
  try {
    decoded = decodeDreamingV2AnalysisJson(raw, phase, run.snapshot.sources, evidenceMergeVersion(run), runAliasMap(run));
  } catch (error) {
    return { kind: "rejected", reason: "invalid_json", diagnostic: error instanceof SyntaxError ? error.message : "Invalid JSON envelope." } as const;
  }
  const issues = new Issues();
  for (const mergeIssue of decoded.evidenceMergeIssues ?? []) {
    const key = mergeIssue.hypothesisKey || "unknown";
    if (mergeIssue.code === "conflicting_stance") {
      issues.add(`${mergeIssue.path}.eventId`, `hypothesis ${String(key ?? "unknown")}, eventId ${mergeIssue.eventId}: conflicting stances ${mergeIssue.stances?.join("|")}; return one resolving entry`);
    } else {
      issues.add(`${mergeIssue.path}.reason`, `hypothesis ${String(key ?? "unknown")}, eventId ${mergeIssue.eventId}: combined reason has ${mergeIssue.length} Unicode characters; return one shorter reason preserving the meaning`);
    }
  }
  const expectedVersion = isNewContract(run) ? 3 : 2;
  let resolvedReflection: DreamingV2Reflection | undefined;
  let resolvedPlan: DreamingV2ResolvedPlan | undefined;
  let reflectionValue: Record<string, unknown> = decoded.value;
  let reflectionRepair: { firstRawSha256: string; refs: number[] } | undefined;
  let omittedCandidates: Array<{ key: string; reason: string }> | undefined;
  let outOfScopeKeys: string[] | undefined;
  const finalReflectionRepair = phase === "reflection" && isFix7Contract(run)
    && run.attempts.some(attempt => attempt.operation === "reflection" && attempt.slot === 1
      && attempt.outcome?.kind === "response_received" && attempt.outcome.receipt.text === raw);
  if (phase === "reflection") {
    if (finalReflectionRepair) {
      const merged = mergeAcceptedReflectionDraft(run, decoded.value, issues);
      reflectionValue = merged.value;
      reflectionRepair = merged.repair;
      omittedCandidates = merged.omittedFromPrior;
      outOfScopeKeys = merged.outOfScopeKeys;
    }
    resolvedReflection = inspectReflection(reflectionValue, run, issues);
  } else if (reflection) {
    if (isNewContract(run)) {
      const finalRepair = run.attempts.some(attempt => attempt.operation === "reconsideration" && attempt.slot === 1
        && attempt.outcome?.kind === "response_received" && attempt.outcome.receipt.text === raw);
      if (finalRepair) await preserveAcceptedCompactDecisionDraft(run, decoded.value, reflection, issues);
      const inspectedValue = finalRepair ? await mergeAcceptedCompactDecisionDraft(run, decoded.value, reflection) : decoded.value;
      resolvedPlan = await inspectCompactReconsideration(inspectedValue, run, reflection, issues, finalRepair);
    } else resolvedPlan = await inspectLegacyReconsideration(decoded.value, run, reflection, issues);
  }
  else throw new Error("Missing accepted Reflection checkpoint.");
  if (decoded.value.version !== expectedVersion) issues.add("$.version", `expected ${expectedVersion}`);
  issues.text(decoded.value.summary, "$.summary");

  // FIX7-G: On final Reflection repair, if some candidates are still invalid or out-of-scope, fall back to the maximal consistent subset.
  const hasFrozenMutation = issues.entries.some(e => e.includes("accepted reflection candidate changed outside the reported repair scope"));
  if (finalReflectionRepair && issues.entries.length && !hasFrozenMutation
    && !issues.entries.some(e => e.startsWith("$.version") || e.startsWith("$.summary"))) {
    const subset = extractConsistentReflectionSubset(reflectionValue, run, omittedCandidates ?? [], outOfScopeKeys ?? []);
    if (subset) {
      const limits = dreamingV2ResultLimits(run.snapshot);
      const subsetCanonical = canonicalDreamingJson(subset.value);
      const subsetTokens = estimateProviderInputTokens([{ role: "user", content: subsetCanonical }]).estimatedInputTokens;
      if (subsetTokens <= limits.reflectionTokens) {
        const rawSha256 = await sha256Text(raw);
        const normalizedResponseCanonical = canonicalDreamingJson(decoded.value);
        const normalization: DreamingV2Normalization = { version: DREAMING_V2_NORMALIZER_VERSION, operations: decoded.operations,
          rawSha256, canonicalSha256: await sha256Text(normalizedResponseCanonical) };
        return {
          kind: "accepted", canonical: subsetCanonical, normalization,
          acceptedSha256: await sha256Text(subsetCanonical),
          reflection: subset.reflection, plan: undefined, settlement: undefined,
          omittedCandidates: subset.omitted,
        } as const;
      }
    }
  }

  let canonical: string | undefined;
  let normalizedResponseCanonical: string | undefined;
  try {
    normalizedResponseCanonical = canonicalDreamingJson(decoded.value);
    canonical = canonicalDreamingJson(
      isNewContract(run) && phase === "reconsideration" && resolvedPlan ? resolvedPlan
        : phase === "reflection" ? reflectionValue : decoded.value,
    );
  } catch { issues.add("$", "content cannot be represented as canonical JSON"); }
  const limits = dreamingV2ResultLimits(run.snapshot);
  const limit = phase === "reflection" ? limits.reflectionTokens : limits.reconsiderationTokens;
  const tokens = canonical === undefined ? 0 : estimateProviderInputTokens([{ role: "user", content: canonical }]).estimatedInputTokens;
  const capacity: DreamingCapacityMeasurement[] = tokens > limit ? [{ name: "result", measured: tokens, limit }] : [];
  const rawSha256 = await sha256Text(raw);
  let settlement: HypothesisSettlement | undefined;
  if (phase === "reconsideration" && issues.entries.length === 0 && resolvedPlan && canonical) {
    try { settlement = await makeSettlement(run, resolvedPlan, rawSha256, canonical); }
    catch (error) {
      if (!(error instanceof DreamingCapacityError)) throw error;
      capacity.push(...error.measurements);
    }
  }
  if (issues.entries.length || capacity.length || canonical === undefined) {
    const diagnostic = formatDreamingV2Diagnostic(run.snapshot.language, capacity, issues.entries, issues.omitted);
    return { kind: "rejected", reason: capacity.length ? "capacity" : "invalid_schema", diagnostic } as const;
  }
  const normalization: DreamingV2Normalization = { version: DREAMING_V2_NORMALIZER_VERSION, operations: decoded.operations,
    rawSha256, canonicalSha256: await sha256Text(normalizedResponseCanonical!) };
  const acceptedSha256 = settlement?.planSha256
    ?? (reflectionRepair ? await sha256Text(canonical) : normalization.canonicalSha256);
  return { kind: "accepted", canonical, normalization, acceptedSha256,
    ...(reflectionRepair ? { repair: reflectionRepair } : {}),
    ...(omittedCandidates?.length ? { omittedCandidates } : {}),
    reflection: phase === "reflection" ? resolvedReflection : undefined,
    plan: phase === "reconsideration" ? resolvedPlan : undefined, settlement } as const;
}
