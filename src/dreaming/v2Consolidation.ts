import { sha256Text } from "../application/sha256";
import { estimateFieldGuideTokens, estimateViewerNoteTokens, FieldGuideCapacityError, ViewerNoteCapacityError,
  validateFieldGuideUpdateContent, validateViewerNoteContent } from "../aiCenter/memoryValidation";
import { formatDreamingV2Diagnostic, type DreamingCapacityMeasurement } from "./v2Diagnostics";
import { decodeDreamingV2MemoryJson, DREAMING_V2_NORMALIZER_VERSION } from "./v2Json";
import { canonicalDreamingJson, type DreamingV2Run, type DreamingV2Validation, type HypothesisRevision } from "./v2StorageContract";

export type DreamingV2MemoryStage = "field_guide" | "viewer_notes";

export interface DreamingV2PromotionIntent {
  key: string;
  hypothesisId: string;
  text: string;
  requiresGuideKeys: string[];
}

export interface DreamingV2DocumentTask {
  promotions: DreamingV2PromotionIntent[];
  maintenance: Array<{ priorText: string; intent: string; sourceIds: string[] }>;
  eligibleSourceIds: string[];
}

export async function hypothesisIdForKey(run: DreamingV2Run, key: string) {
  return run.snapshot.hypotheses.active.find(item => item.id === key)?.id ?? `hyp-${await sha256Text(canonicalDreamingJson([run.id, key]))}`;
}

/** Derive both the prompt's allowed values and the validator's task from the same accepted plan. */
export function deriveDreamingDocumentContract(snapshot: DreamingV2Run["snapshot"], stage: DreamingV2MemoryStage,
  acceptedPlan: string, committedGuideKeys: string[] = []) {
  const raw = JSON.parse(acceptedPlan) as {
    decisions: Array<{ key: string; action: string; candidate: { evidence: Array<{ eventId: string }> };
      promotion?: { destination: string; text: string; requiresGuideKeys: string[] } }>;
    maintenance: Array<{ destination: string; priorText: string; intent: string; sourceIds: string[] }>;
  };
  const promotions: Array<{ key: string; text: string; requiresGuideKeys: string[] }> = [];
  const maintenance: DreamingV2DocumentTask["maintenance"] = [];
  const skippedPromotions: string[] = [];
  const allowed = new Set<string>();
  for (const decision of raw.decisions) {
    const promotion = decision.promotion;
    if (decision.action !== "PROMOTE" || promotion?.destination !== stage) continue;
    if (!promotion.requiresGuideKeys.every(key => committedGuideKeys.includes(key))) {
      skippedPromotions.push(decision.key);
      continue;
    }
    promotions.push({ key: decision.key, text: promotion.text, requiresGuideKeys: promotion.requiresGuideKeys });
    for (const evidence of decision.candidate.evidence) {
      const session = snapshot.sources.find(source => source.eventId === evidence.eventId)?.sessionId;
      if (session) allowed.add(session);
    }
  }
  for (const { destination, ...item } of raw.maintenance) {
    if (destination !== stage) continue;
    maintenance.push(item);
    for (const id of item.sourceIds) allowed.add(id);
  }
  return { promotions, maintenance, eligibleSourceIds: [...allowed], skippedPromotions };
}

export async function readDreamingDocumentTask(run: DreamingV2Run, stage: DreamingV2MemoryStage, acceptedPlan: string,
  committedGuideKeys: string[] = []) {
  const contract = deriveDreamingDocumentContract(run.snapshot, stage, acceptedPlan, committedGuideKeys);
  const task: DreamingV2DocumentTask = {
    promotions: await Promise.all(contract.promotions.map(async promotion => ({
      ...promotion, hypothesisId: await hypothesisIdForKey(run, promotion.key),
    }))),
    maintenance: contract.maintenance,
    eligibleSourceIds: contract.eligibleSourceIds,
  };
  return { task, skippedPromotions: contract.skippedPromotions };
}

function isText(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !/[\uD800-\uDFFF]/u.test(value);
}

function isDistinctSubset(value: unknown, allowed: string[]): value is string[] {
  return Array.isArray(value) && new Set(value).size === value.length
    && value.every(item => typeof item === "string" && allowed.includes(item));
}

function measureDocument(run: DreamingV2Run, stage: DreamingV2MemoryStage, content: string, capacity: DreamingCapacityMeasurement[], errors: string[]) {
  const memory = run.snapshot.preparation.memory;
  try {
    if (stage === "field_guide") validateFieldGuideUpdateContent(content, memory.fieldGuide.capacityTokens);
    else validateViewerNoteContent(content, memory.viewerNotes.capacityTokens);
  } catch (error) {
    if (error instanceof FieldGuideCapacityError || error instanceof ViewerNoteCapacityError) {
      capacity.push({ name: "result", measured: error.estimatedTokens, limit: error.capacityTokens });
    } else {
      errors.push(error instanceof Error ? error.message : "Invalid complete document.");
    }
  }
}

/** Keep repair diagnostics bounded: model output and large allowlists must not hide another field's error.
 * The complete approved IDs are already in the frozen document-task prompt. */
function compactApprovedIds(ids: string[]): string {
  const all = JSON.stringify(ids);
  if (all.length <= 480) return all;
  const shown: string[] = [];
  for (const id of ids) {
    if (JSON.stringify([...shown, id]).length > 360) break;
    shown.push(id);
  }
  return `${JSON.stringify(shown)} (${ids.length - shown.length} more in the approved task prompt)`;
}

function compactInvalidIds(values: unknown[]): string {
  const example = values.slice(0, 3).map(item => typeof item === "string" ? item.slice(0, 64) : `<${typeof item}>`);
  return `${JSON.stringify(example)}${values.length > 3 ? ` (${values.length - 3} more invalid)` : ""}`;
}

function inspectDocument(run: DreamingV2Run, stage: DreamingV2MemoryStage, task: DreamingV2DocumentTask,
  value: Record<string, unknown>, description?: string) {
  const field = stage === "field_guide" ? "fieldGuide" : "notes";
  const content = value[field];
  const keys = value.promotedKeys;
  const errors: string[] = [];
  const capacity: DreamingCapacityMeasurement[] = [];
  const allowedKeys = task.promotions.map(item => item.key);
  if (!isDistinctSubset(value.sourceIds, task.eligibleSourceIds)
    || (value.decision === "UPDATE" && Array.isArray(value.sourceIds) && !value.sourceIds.length)) {
    const invalid = Array.isArray(value.sourceIds)
      ? value.sourceIds.filter(item => typeof item !== "string" || !task.eligibleSourceIds.includes(item)) : [];
    errors.push(`$.sourceIds: use distinct approved session IDs only; allowed=${compactApprovedIds(task.eligibleSourceIds)}; invalid=${compactInvalidIds(invalid)}`);
  }
  if (!isDistinctSubset(keys, allowedKeys)) {
    errors.push(`$.promotedKeys: use approved hypothesis keys, NOT promotion text; allowed=${compactApprovedIds(allowedKeys)}`);
  }

  if (value.decision === "UPDATE") {
    if (!isText(content) || (isText(value.changeSummary) && content.trim() === value.changeSummary.trim())
      || (description && content.trim() === description.trim())) {
      errors.push(`$.${field}: expected the complete document, separate from the change description`);
    } else {
      measureDocument(run, stage, content, capacity, errors);
      const base = run.snapshot.preparation.memory[stage === "field_guide" ? "fieldGuide" : "viewerNotes"].content;
      for (const promotion of task.promotions) {
        if (Array.isArray(keys) && keys.includes(promotion.key) && !content.includes(promotion.text)) {
          errors.push(`$.${field}: promotion ${JSON.stringify(promotion.key)} requires its exact approved text (including punctuation) from the plan; it is missing.`);
        }
        if (Array.isArray(keys) && !keys.includes(promotion.key) && content.includes(promotion.text) && !base.includes(promotion.text)) {
          errors.push(`$.promotedKeys: document includes approved promotion ${JSON.stringify(promotion.key)}; declare its KEY in promotedKeys, not the text.`);
        }
      }
      if (!task.maintenance.length && Array.isArray(keys) && !keys.length) errors.push("$.decision: UPDATE requires an approved change");
    }
  } else if ((content !== null && !(stage === "field_guide" && !Object.hasOwn(value, field)))
    || !Array.isArray(keys) || keys.length) errors.push("NO_CHANGE requires an empty document and no promotion keys");
  return { errors, capacity };
}

function inspectCopyCandidate(run: DreamingV2Run, stage: DreamingV2MemoryStage, task: DreamingV2DocumentTask, raw: string) {
  try {
    const { value } = decodeDreamingV2MemoryJson(raw, stage);
    const field = stage === "field_guide" ? "fieldGuide" : "notes";
    const document = value[field];
    const description = isText(value.changeSummary) ? value.changeSummary : undefined;
    if (value.decision !== "UPDATE" || !isText(document)
      || (isText(value.content) && value.content !== document)) return { description };
    const { errors, capacity } = inspectDocument(run, stage, task, value);
    if (errors.length || capacity.length) return { description };
    return { description, copy: { document, sourceIds: value.sourceIds as string[], promotedKeys: value.promotedKeys as string[] } };
  } catch { return undefined; }
}

export async function validateDreamingV2Document(run: DreamingV2Run, stage: DreamingV2MemoryStage, task: DreamingV2DocumentTask,
  raw: string, firstRejected?: string) {
  const reject = (reason: "invalid_json" | "invalid_schema" | "capacity", diagnostic: string) =>
    ({ validation: { kind: "rejected", reason, diagnostic } satisfies DreamingV2Validation } as const);
  let decoded;
  try { decoded = decodeDreamingV2MemoryJson(raw, stage); }
  catch { return reject("invalid_json", "Expected one complete unambiguous JSON object."); }
  const { value } = decoded;
  const field = stage === "field_guide" ? "fieldGuide" : "notes";
  const content = value[field];
  const keys = value.promotedKeys;
  const previous = firstRejected ? inspectCopyCandidate(run, stage, task, firstRejected) : undefined;
  const { errors, capacity } = inspectDocument(run, stage, task, value, previous?.description);
  const options = ["decision", field, "changeSummary", "sourceIds", "promotedKeys"];
  if (Object.keys(value).some(key => !options.includes(key))) errors.push("$: unexpected fields");
  if (value.decision !== "UPDATE" && value.decision !== "NO_CHANGE") errors.push("$.decision: expected UPDATE or NO_CHANGE");
  if (!isText(value.changeSummary) || value.changeSummary.length > 2048) errors.push("$.changeSummary: expected 1–2048 characters");

  const ambiguous = value.decision === "UPDATE" && isText(value.content) && isText(content) && content !== value.content;
  const candidateCapacity: DreamingCapacityMeasurement[] = [];
  if (ambiguous) {
    const alternativeErrors: string[] = [];
    measureDocument(run, stage, value.content as string, candidateCapacity, alternativeErrors);
    errors.push(run.snapshot.language === "pl" ? "Wybierz właściwy pełny dokument i zwróć go wyłącznie w polu protokołu."
      : "Choose the intended complete document and return it only in the protocol field.");
  }
  const copy = previous?.copy;
  if (copy && (value.decision !== "UPDATE" || content !== copy.document
    || canonicalDreamingJson([...copy.sourceIds].sort()) !== canonicalDreamingJson(Array.isArray(value.sourceIds) ? [...value.sourceIds].sort() : null)
    || canonicalDreamingJson([...copy.promotedKeys].sort()) !== canonicalDreamingJson(Array.isArray(keys) ? [...keys].sort() : null))) {
    errors.push("Schema repair must preserve the complete recoverable document, sources and promotion keys.");
  }
  if (capacity.length || errors.length) {
    const measurements: DreamingCapacityMeasurement[] = ambiguous ? [
      ...capacity.map<DreamingCapacityMeasurement>(item => ({ ...item, field })),
      ...candidateCapacity.map(item => ({ ...item, field: "content" as const })),
    ] : capacity;
    return reject(!ambiguous && capacity.length ? "capacity" : "invalid_schema",
      formatDreamingV2Diagnostic(run.snapshot.language, measurements, errors));
  }

  const canonical = canonicalDreamingJson(value);
  const canonicalSha256 = await sha256Text(canonical);
  const document = value.decision === "UPDATE" ? content as string : null;
  const validation: DreamingV2Validation = { kind: "accepted", acceptedSha256: canonicalSha256, normalization: {
    version: DREAMING_V2_NORMALIZER_VERSION, operations: decoded.operations, rawSha256: await sha256Text(raw), canonicalSha256,
  } };
  return { validation, value: {
    canonical,
    document, documentSha256: document === null ? null : await sha256Text(document),
    estimatedTokens: document === null ? 0 : (stage === "field_guide" ? estimateFieldGuideTokens : estimateViewerNoteTokens)(document),
    changeSummary: value.changeSummary as string, sourceIds: value.sourceIds as string[], promotedKeys: keys as string[],
  } };
}

export function promotedHypothesis(old: HypothesisRevision): HypothesisRevision {
  return { ...old, lifecycle: "promoted", revision: old.revision + 1 };
}
