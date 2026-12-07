import { DreamingCapacityError, formatDreamingV2Diagnostic, type DreamingCapacityMeasurement } from "./v2Diagnostics";
import { sha256Text } from "../application/sha256";
import { estimateProviderInputTokens } from "../providers/inputTokenEstimate";
import { decodeDreamingV2AnalysisJson, DREAMING_V2_NORMALIZER_VERSION } from "./v2Json";
import {
  applyHypothesisRevisions, canonicalDreamingJson, DREAMING_V2_LIMITS,
  type DreamingV2Normalization, type DreamingV2Run, type HypothesisEvidence, type HypothesisRevision, type HypothesisSettlement,
} from "./v2StorageContract";

const destinations = ["field_guide", "viewer_notes"] as const;
const assessments = ["new", "unchanged", "strengthened", "weakened", "mixed", "insufficient_evidence"] as const;
const actions = ["KEEP", "REVISE", "REJECT", "ARCHIVE", "PROMOTE"] as const;
const identityFields = ["title", "statement", "scopeOfClaim", "nextCheck"] as const;
type Destination = typeof destinations[number];
type Citation = Pick<HypothesisEvidence, "eventId" | "stance" | "reason">;
interface Candidate extends Pick<HypothesisRevision, typeof identityFields[number] | "reason" | "relatedHypothesisId"> {
  key: string;
  evidence: Citation[];
}
interface Reflection {
  version: 2;
  summary: string;
  candidates: Candidate[];
}
interface Decision {
  key: string;
  action: typeof actions[number];
  assessment: typeof assessments[number];
  candidate: Candidate;
  reason: string;
  promotion?: { destination: Destination; text: string; requiresGuideKeys: string[] };
}
interface Reconsideration {
  version: 2;
  decision: "ACCEPT" | "REVISE" | "INSUFFICIENT_EVIDENCE";
  summary: string;
  decisions: Decision[];
  maintenance: Array<{ destination: Destination; intent: string; priorText: string; sourceIds: string[] }>;
}

class Issues {
  private readonly fields: string[] = [];
  private readonly sources: string[] = [];
  omitted = false;
  get entries() {
    // When both classes occur, the first source error survives a long field list.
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
    // Omit unknown names from diagnostics so arbitrary model strings cannot consume the retry envelope.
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
  text(value: unknown, path: string, max?: number): string {
    if (typeof value !== "string" || !value.trim() || /[\uD800-\uDFFF]/u.test(value)
      || (max !== undefined && Array.from(value).length > max)) {
      this.add(path, max === undefined ? "expected nonempty text" : `expected 1–${max} Unicode characters`);
      return "";
    }
    return value;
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

function inspectCandidate(value: unknown, path: string, issues: Issues, run: DreamingV2Run) {
  const item = issues.object(value, path, ["key", ...identityFields, "reason", "evidence"], ["relatedHypothesisId"]);
  const active = run.snapshot.hypotheses.active;
  const key = issues.text(item.key, `${path}.key`, 200);
  const old = active.find(record => record.id === key);
  if (!old && !/^new-[1-8]$/.test(key)) issues.add(`${path}.key`, "expected active hypothesis ID or new-1…new-8");
  const fields = { title: 120, statement: 1000, scopeOfClaim: 400, nextCheck: 600, reason: 800 };
  for (const [field, limit] of Object.entries(fields)) issues.text(item[field], `${path}.${field}`, limit);
  const related = item.relatedHypothesisId;
  if (old ? old.relatedHypothesisId !== related : related !== undefined
    && ![...active, ...run.snapshot.hypotheses.terminal].some(record => record.id === related)) {
    issues.add(`${path}.relatedHypothesisId`, "expected unchanged link or known hypothesis ID");
  }
  const sources = new Set(run.snapshot.sources.map(source => source.eventId));
  const seen = new Set<string>();
  issues.list(item.evidence, `${path}.evidence`, 1, sources.size).forEach((value, index) => {
    const location = `${path}.evidence[${index}]`;
    const evidence = issues.object(value, location, ["eventId", "stance", "reason"]);
    const eventId = issues.text(evidence.eventId, `${location}.eventId`, 200);
    if (!sources.has(eventId)) issues.add(`${location}.eventId`, "source was not supplied");
    issues.unique(seen, eventId, `${location}.eventId`);
    issues.choice(evidence.stance, `${location}.stance`, ["support", "contradict", "ambiguous"]);
    issues.text(evidence.reason, `${location}.reason`, 400);
  });
  return { key, old, item };
}

function inspectReflection(value: Record<string, unknown>, run: DreamingV2Run, issues: Issues) {
  issues.object(value, "$", ["version", "summary", "candidates"]);
  const seen = new Set<string>();
  issues.list(value.candidates, "$.candidates", 0, DREAMING_V2_LIMITS.candidates).forEach((candidate, index) => {
    const path = `$.candidates[${index}]`;
    issues.unique(seen, inspectCandidate(candidate, path, issues, run).key, `${path}.key`);
  });
}

function inspectReconsideration(value: Record<string, unknown>, run: DreamingV2Run, reflection: Reflection, issues: Issues) {
  issues.object(value, "$", ["version", "decision", "summary", "decisions", "maintenance"]);
  const decision = issues.choice(value.decision, "$.decision", ["ACCEPT", "REVISE", "INSUFFICIENT_EVIDENCE"]);
  const expected = new Set(reflection.candidates.map(item => item.key));
  const seen = new Set<string>();
  const guidePromotions = new Set<string>();
  const guideDependencies: Array<{ key: string; path: string }> = [];
  issues.list(value.decisions, "$.decisions", expected.size, expected.size).forEach((entry, index) => {
    const path = `$.decisions[${index}]`;
    const item = issues.object(entry, path, ["key", "action", "assessment", "candidate", "reason"], ["promotion"]);
    const key = issues.text(item.key, `${path}.key`, 200);
    if (!expected.has(key)) issues.add(`${path}.key`, "key was not accepted in Reflection");
    issues.unique(seen, key, `${path}.key`);
    const action = issues.choice(item.action, `${path}.action`, actions);
    issues.choice(item.assessment, `${path}.assessment`, assessments);
    issues.text(item.reason, `${path}.reason`, 800);
    const candidate = inspectCandidate(item.candidate, `${path}.candidate`, issues, run);
    if (candidate.key !== key) issues.add(`${path}.candidate.key`, "expected decision key");
    if (action === "KEEP" && candidate.old && identityFields.some(field => candidate.item[field] !== candidate.old?.[field])) {
      issues.add(`${path}.candidate`, "KEEP must preserve title, statement, scopeOfClaim and nextCheck");
    }
    if (action === "PROMOTE") {
      if (decision === "INSUFFICIENT_EVIDENCE") issues.add(`${path}.action`, "promotion needs sufficient evidence");
      const promotion = issues.object(item.promotion, `${path}.promotion`, ["destination", "text", "requiresGuideKeys"]);
      const destination = issues.choice(promotion.destination, `${path}.promotion.destination`, destinations);
      issues.text(promotion.text, `${path}.promotion.text`, 1200);
      if (destination === "field_guide") guidePromotions.add(key);
      const dependencies = new Set<string>();
      const dependencyPath = `${path}.promotion.requiresGuideKeys`;
      issues.list(promotion.requiresGuideKeys, dependencyPath, 0, destination === "field_guide" ? 0 : expected.size).forEach((value, dependencyIndex) => {
        const path = `${dependencyPath}[${dependencyIndex}]`;
        const key = issues.text(value, path, 200);
        issues.unique(dependencies, key, path);
        guideDependencies.push({ key, path });
      });
    } else if (Object.hasOwn(item, "promotion")) {
      issues.add(`${path}.promotion`, "allowed only with PROMOTE");
    }
  });
  for (const { key, path } of guideDependencies) if (!guidePromotions.has(key)) issues.add(path, "expected an approved Field Guide promotion key");

  const documents = new Set<string>();
  const sessions = new Set(run.snapshot.sources.map(source => source.sessionId));
  issues.list(value.maintenance, "$.maintenance", 0, decision === "INSUFFICIENT_EVIDENCE" ? 0 : 2).forEach((entry, index) => {
    const path = `$.maintenance[${index}]`;
    const item = issues.object(entry, path, ["destination", "intent", "priorText", "sourceIds"]);
    const destination = issues.choice(item.destination, `${path}.destination`, destinations);
    issues.unique(documents, destination, `${path}.destination`);
    issues.text(item.intent, `${path}.intent`, 800);
    const fragment = issues.text(item.priorText, `${path}.priorText`, 1200);
    const { memory } = run.snapshot.preparation;
    const base = destination === "field_guide" ? memory.fieldGuide : memory.viewerNotes;
    if (fragment && !base.content.includes(fragment)) issues.add(`${path}.priorText`, "literal fragment absent from base document");
    const seen = new Set<string>();
    issues.list(item.sourceIds, `${path}.sourceIds`, 1, sessions.size).forEach((value, sourceIndex) => {
      const field = `${path}.sourceIds[${sourceIndex}]`;
      const id = issues.text(value, field, 200);
      if (!sessions.has(id)) issues.add(field, "session was not supplied");
      issues.unique(seen, id, field);
    });
  });
}

async function makeSettlement(run: DreamingV2Run, reply: Reconsideration, receiptSha256: string): Promise<HypothesisSettlement> {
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
    revisions.push({ id, revision: (previous?.revision ?? 0) + 1, title, statement, scopeOfClaim, nextCheck,
      ...(relatedHypothesisId === undefined ? {} : { relatedHypothesisId }), reason: decision.reason,
      assessment: decision.assessment, lifecycle: action === "ARCHIVE" ? "archived" : action === "REJECT" ? "rejected" : "open" });
    for (const citation of candidate.evidence) {
      const source = sources.get(citation.eventId)!;
      evidence.push({ ...citation, hypothesisId: id, sessionId: source.sessionId, sourceSha256: source.sha256! });
    }
  }
  await applyHypothesisRevisions(run.snapshot.hypotheses, revisions);
  return { receiptSha256, planSha256: await sha256Text(canonicalDreamingJson({ evidence, revisions })), revisions, evidence };
}

export async function validateDreamingV2Reply(
  run: DreamingV2Run, phase: "reflection" | "reconsideration", raw: string, reflection?: Reflection,
) {
  let decoded;
  try {
    decoded = decodeDreamingV2AnalysisJson(raw, phase, run.snapshot.sources);
  } catch (error) {
    return { kind: "rejected", reason: "invalid_json", diagnostic: error instanceof SyntaxError ? error.message : "Invalid JSON envelope." } as const;
  }
  const issues = new Issues();
  if (phase === "reflection") inspectReflection(decoded.value, run, issues);
  else if (reflection) inspectReconsideration(decoded.value, run, reflection, issues);
  else throw new Error("Missing accepted Reflection checkpoint.");
  const validPlan = issues.entries.length === 0;
  if (decoded.value.version !== 2) issues.add("$.version", "expected 2");
  issues.text(decoded.value.summary, "$.summary");
  let canonical: string | undefined;
  try { canonical = canonicalDreamingJson(decoded.value); }
  catch { issues.add("$", "content cannot be represented as canonical JSON"); }
  const limit = phase === "reflection" ? DREAMING_V2_LIMITS.reflectionTokens : DREAMING_V2_LIMITS.reconsiderationTokens;
  const tokens = canonical === undefined ? 0 : estimateProviderInputTokens([{ role: "user", content: canonical }]).estimatedInputTokens;
  const capacity: DreamingCapacityMeasurement[] = tokens > limit ? [{ name: "result", measured: tokens, limit }] : [];
  const rawSha256 = await sha256Text(raw);
  let settlement: HypothesisSettlement | undefined;
  if (phase === "reconsideration" && validPlan) {
    try { settlement = await makeSettlement(run, decoded.value as unknown as Reconsideration, rawSha256); }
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
    rawSha256, canonicalSha256: await sha256Text(canonical) };
  return { kind: "accepted", canonical, normalization, acceptedSha256: settlement?.planSha256 ?? normalization.canonicalSha256,
    reflection: phase === "reflection" ? decoded.value as unknown as Reflection : undefined,
    plan: phase === "reconsideration" ? decoded.value as unknown as Reconsideration : undefined, settlement } as const;
}
