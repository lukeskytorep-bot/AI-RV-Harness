import { DreamingCapacityError, formatDreamingV2Diagnostic, type DreamingCapacityMeasurement } from "./v2Diagnostics";
import { sha256Text } from "../application/sha256";
import { estimateProviderInputTokens } from "../providers/inputTokenEstimate";
import { decodeDreamingV2AnalysisJson, DREAMING_V2_NORMALIZER_VERSION } from "./v2Json";
import { resolveDreamingHistoricalQuote } from "./v2Fragments";
import {
  applyHypothesisRevisions, canonicalDreamingJson, dreamingSettlementDigestPayload, DREAMING_V2_LIMITS,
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
  return run.snapshot.preparation.resources.promptContractVersion === DREAMING_V2_PROMPT_CONTRACT_VERSION;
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
    if (fragmentId && !fragments.some(fragment => fragment.id === fragmentId)) maintenanceIssues.add(`${path}.fragmentId`, "unknown fragment ID for frozen document");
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
          evidenceMergeVersion(run)).value;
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
      evidenceMergeVersion(run));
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
      evidenceMergeVersion(run));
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
  await applyHypothesisRevisions(run.snapshot.hypotheses, revisions);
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
    decoded = decodeDreamingV2AnalysisJson(raw, phase, run.snapshot.sources, evidenceMergeVersion(run));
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
  if (phase === "reflection") resolvedReflection = inspectReflection(decoded.value, run, issues);
  else if (reflection) {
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
  let canonical: string | undefined;
  let normalizedResponseCanonical: string | undefined;
  try {
    normalizedResponseCanonical = canonicalDreamingJson(decoded.value);
    canonical = canonicalDreamingJson(isNewContract(run) && phase === "reconsideration" && resolvedPlan ? resolvedPlan : decoded.value);
  } catch { issues.add("$", "content cannot be represented as canonical JSON"); }
  const limit = phase === "reflection" ? DREAMING_V2_LIMITS.reflectionTokens : DREAMING_V2_LIMITS.reconsiderationTokens;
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
  return { kind: "accepted", canonical, normalization, acceptedSha256: settlement?.planSha256 ?? normalization.canonicalSha256,
    reflection: phase === "reflection" ? resolvedReflection : undefined,
    plan: phase === "reconsideration" ? resolvedPlan : undefined, settlement } as const;
}
