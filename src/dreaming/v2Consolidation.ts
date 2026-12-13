import { sha256Text } from "../application/sha256";
import { estimateFieldGuideTokens, estimateViewerNoteTokens, FieldGuideCapacityError, ViewerNoteCapacityError,
  validateFieldGuideUpdateContent, validateViewerNoteContent } from "../aiCenter/memoryValidation";
import { formatDreamingV2Diagnostic, type DreamingCapacityMeasurement } from "./v2Diagnostics";
import { decodeDreamingV2AnalysisJson, decodeDreamingV2Json, decodeDreamingV2MemoryJson, DREAMING_V2_NORMALIZER_VERSION } from "./v2Json";
import { applyDreamingPatches, insertionText, resolveDreamingHistoricalQuote, type DreamingDocumentPatch } from "./v2Fragments";
import { canonicalDreamingJson, DREAMING_V2_CONSOLIDATION_PROTOCOL, type DreamingV2Run, type DreamingV2Validation, type HypothesisRevision } from "./v2StorageContract";

export type DreamingV2MemoryStage = "field_guide" | "viewer_notes";
export type DreamingV2DeferralCause = "capacity" | "overlap" | "already_present" | "dependency" | "model_deferred" | "invalidated";

export interface DreamingV2DeferredChange {
  kind: "promotion" | "maintenance";
  key: string;
  cause: DreamingV2DeferralCause;
  destination: DreamingV2MemoryStage;
  baseSha256: string;
}

export interface DreamingV2PromotionIntent {
  key: string;
  hypothesisId: string;
  text: string;
  requiresGuideKeys: string[];
  sourceIds?: string[];
}

export interface DreamingV2MaintenanceIntent {
  id: string;
  intent: string;
  sourceIds: string[];
  fragmentId?: string;
  priorText?: string;
  resolvedRange?: { start: number; end: number; method: "exact" | "markdown_whitespace_v1"; sha256: string };
}

export interface DreamingV2DocumentTask {
  promotions: DreamingV2PromotionIntent[];
  maintenance: DreamingV2MaintenanceIntent[];
  eligibleSourceIds: string[];
  /** Maintenance already resolved by the analysis stage as deferred after the final repair attempt. */
  preDeferred?: DreamingV2DeferredChange[];
}

function reflectionCandidates(run: DreamingV2Run) {
  const attempt = run.attempts.find(item => item.operation === "reflection"
    && item.outcome?.kind === "response_received" && item.outcome.validation?.kind === "accepted");
  if (attempt?.outcome?.kind !== "response_received") return new Map<string, { evidence?: Array<{ eventId: string }> }>();
  try {
    const decoded = decodeDreamingV2AnalysisJson(attempt.outcome.receipt.text, "reflection", run.snapshot.sources,
      run.snapshot.preparation.resources.evidenceMergeVersion);
    const candidates = Array.isArray(decoded.value.candidates) ? decoded.value.candidates : [];
    return new Map(candidates.flatMap(candidate => typeof candidate?.key === "string" ? [[candidate.key, candidate]] : []));
  } catch {
    return new Map<string, { evidence?: Array<{ eventId: string }> }>();
  }
}

export async function hypothesisIdForKey(run: DreamingV2Run, key: string) {
  return run.snapshot.hypotheses.active.find(item => item.id === key)?.id ?? `hyp-${await sha256Text(canonicalDreamingJson([run.id, key]))}`;
}

/** Derive prompt allowlists and validator tasks from the accepted analysis response. */
export function deriveDreamingDocumentContract(snapshot: DreamingV2Run["snapshot"], stage: DreamingV2MemoryStage,
  acceptedPlan: string, committedGuideKeys: string[] = [], reflected = new Map<string, { evidence?: Array<{ eventId: string }> }>()) {
  const raw = JSON.parse(acceptedPlan) as {
    decisions?: Array<{ key?: string; action?: string; candidate?: { evidence?: Array<{ eventId: string }> };
      promotion?: { destination?: string; text?: string; requiresGuideKeys?: string[] } }>;
    maintenance?: Array<{ destination?: string; priorText?: string; fragmentId?: string; intent?: string; sourceIds?: string[] }>;
    deferredMaintenance?: Array<{ id?: string; destination?: string; intent?: string; sourceIds?: string[]; cause?: string }>;
  };
  const promotions: Array<{ key: string; text: string; requiresGuideKeys: string[]; sourceIds: string[] }> = [];
  const maintenance: DreamingV2MaintenanceIntent[] = [];
  const deferredMaintenance: DreamingV2DeferredChange[] = [];
  const skippedPromotions: string[] = [];
  const allowed = new Set<string>();
  for (const decision of raw.decisions ?? []) {
    const promotion = decision.promotion;
    if (decision.action !== "PROMOTE" || promotion?.destination !== stage || typeof decision.key !== "string"
      || typeof promotion.text !== "string" || !Array.isArray(promotion.requiresGuideKeys)) continue;
    if (!promotion.requiresGuideKeys.every(key => committedGuideKeys.includes(key))) {
      skippedPromotions.push(decision.key);
      continue;
    }
    const evidence = decision.candidate?.evidence ?? reflected.get(decision.key)?.evidence ?? [];
    const sourceIds = new Set<string>();
    for (const citation of evidence) {
      const session = snapshot.sources.find(source => source.eventId === citation.eventId)?.sessionId;
      if (session) { allowed.add(session); sourceIds.add(session); }
    }
    promotions.push({ key: decision.key, text: promotion.text, requiresGuideKeys: promotion.requiresGuideKeys, sourceIds: [...sourceIds] });
  }
  let maintenanceIndex = 0;
  for (const item of raw.maintenance ?? []) {
    if (item.destination !== stage || typeof item.intent !== "string" || !Array.isArray(item.sourceIds)) continue;
    maintenanceIndex++;
    const id = `M-${stage === "field_guide" ? "FG" : "VN"}-${maintenanceIndex}`;
    const intent: DreamingV2MaintenanceIntent = { id, intent: item.intent, sourceIds: item.sourceIds,
      ...(typeof item.fragmentId === "string" ? { fragmentId: item.fragmentId } : {}),
      ...(typeof item.priorText === "string" ? { priorText: item.priorText } : {}) };
    maintenance.push(intent);
    for (const sourceId of item.sourceIds) allowed.add(sourceId);
  }
  for (const item of raw.deferredMaintenance ?? []) {
    if (!item || (item.destination !== "field_guide" && item.destination !== "viewer_notes")
      || typeof item.id !== "string" || item.cause !== "invalidated") continue;
    const baseSha256 = item.destination === "field_guide" ? snapshot.preparation.memory.fieldGuide.sha256 : snapshot.preparation.memory.viewerNotes.sha256;
    deferredMaintenance.push({ kind: "maintenance", key: item.id, cause: "invalidated", destination: item.destination, baseSha256 });
  }
  return { promotions, maintenance, eligibleSourceIds: [...allowed], skippedPromotions, deferredMaintenance };
}

export async function readDreamingDocumentTask(run: DreamingV2Run, stage: DreamingV2MemoryStage, acceptedPlan: string,
  committedGuideKeys: string[] = []) {
  const contract = deriveDreamingDocumentContract(run.snapshot, stage, acceptedPlan, committedGuideKeys, reflectionCandidates(run));
  const memory = run.snapshot.preparation.memory[stage === "field_guide" ? "fieldGuide" : "viewerNotes"];
  for (const item of contract.maintenance) {
    if (!item.fragmentId && item.priorText) {
      const resolved = resolveDreamingHistoricalQuote(memory.content, item.priorText);
      if (resolved.kind === "resolved") item.resolvedRange = { start: resolved.match.start, end: resolved.match.end,
        method: resolved.match.method, sha256: await sha256Text(resolved.match.text) };
    }
  }
  const task: DreamingV2DocumentTask = {
    promotions: await Promise.all(contract.promotions.map(async promotion => ({
      ...promotion, hypothesisId: await hypothesisIdForKey(run, promotion.key),
    }))),
    maintenance: contract.maintenance,
    eligibleSourceIds: contract.eligibleSourceIds,
    ...(contract.deferredMaintenance.length ? { preDeferred: contract.deferredMaintenance.filter(item => item.destination === stage) } : {}),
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
    } else errors.push(error instanceof Error ? error.message : "Invalid complete document.");
  }
}

function measuredTokens(stage: DreamingV2MemoryStage, content: string) {
  return (stage === "field_guide" ? estimateFieldGuideTokens : estimateViewerNoteTokens)(content);
}

function fitsDocument(run: DreamingV2Run, stage: DreamingV2MemoryStage, content: string) {
  const capacity: DreamingCapacityMeasurement[] = [];
  const errors: string[] = [];
  measureDocument(run, stage, content, capacity, errors);
  return { fits: !capacity.length && !errors.length, capacity, errors };
}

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

function inspectLegacyDocument(run: DreamingV2Run, stage: DreamingV2MemoryStage, task: DreamingV2DocumentTask,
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
  if (!isDistinctSubset(keys, allowedKeys)) errors.push(`$.promotedKeys: use approved hypothesis keys, NOT promotion text; allowed=${compactApprovedIds(allowedKeys)}`);
  if (value.decision === "UPDATE") {
    if (!isText(content) || (isText(value.changeSummary) && content.trim() === value.changeSummary.trim())
      || (description && content.trim() === description.trim())) errors.push(`$.${field}: expected the complete document, separate from the change description`);
    else {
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
      if (Array.isArray(keys) && !legacyPreservesUntouchedText(base, content, task, keys)) {
        errors.push(`$.${field}: content outside approved maintenance ranges and exact promotion insertions must remain byte-identical to the frozen base document`);
      }
    }
  } else if ((content !== null && !(stage === "field_guide" && !Object.hasOwn(value, field)))
    || !Array.isArray(keys) || keys.length) errors.push("NO_CHANGE requires an empty document and no promotion keys");
  return { errors, capacity };
}

function hasLineBoundedExactText(document: string, text: string) {
  if (!text) return false;
  let offset = 0;
  while ((offset = document.indexOf(text, offset)) >= 0) {
    const before = offset === 0 || document[offset - 1] === "\n" || document[offset - 1] === "\r";
    const end = offset + text.length;
    const after = end === document.length || document[end] === "\n" || document[end] === "\r";
    if (before && after) return true;
    offset += Math.max(1, text.length);
  }
  return false;
}

function occurrenceCount(text: string, needle: string) {
  if (!needle) return 0;
  let count = 0, offset = 0;
  while ((offset = text.indexOf(needle, offset)) >= 0) { count++; offset += needle.length; }
  return count;
}

function legacyPreservesUntouchedText(base: string, result: string, task: DreamingV2DocumentTask, keys: string[]) {
  let stripped = result;
  for (const promotion of task.promotions.filter(item => keys.includes(item.key) && !base.includes(item.text))) {
    if (occurrenceCount(stripped, promotion.text) !== 1) return false;
    const index = stripped.indexOf(promotion.text);
    let start = index, end = index + promotion.text.length;
    if (start > 0 && stripped[start - 1] === "\n" && (end === stripped.length || stripped[end] === "\n")) start--;
    else if (end < stripped.length && stripped[end] === "\n") end++;
    stripped = stripped.slice(0, start) + stripped.slice(end);
  }
  const ranges = task.maintenance.flatMap(item => {
    if (item.resolvedRange) return [item.resolvedRange];
    if (!item.priorText) return [];
    const resolved = resolveDreamingHistoricalQuote(base, item.priorText);
    return resolved.kind === "resolved" ? [{ start: resolved.match.start, end: resolved.match.end }] : [];
  }).sort((a, b) => a.start - b.start);
  if (!ranges.length) return stripped === base;
  if (ranges.some((range, index) => index > 0 && range.start < ranges[index - 1].end)) return false;
  // The legacy whole-document protocol cannot safely authorize a free replacement
  // when maintenance spans the complete frozen document. Keep the base intact
  // until the fragment-operation protocol can express the change explicitly.
  if (ranges[0].start === 0 && ranges[ranges.length - 1].end === base.length) return stripped === base;
  const anchors: string[] = [];
  let cursor = 0;
  for (const range of ranges) { anchors.push(base.slice(cursor, range.start)); cursor = range.end; }
  anchors.push(base.slice(cursor));
  if (!stripped.startsWith(anchors[0]) || !stripped.endsWith(anchors.at(-1)!)) return false;
  let position = anchors[0].length;
  for (let index = 1; index < anchors.length - 1; index++) {
    const anchor = anchors[index];
    if (!anchor) continue;
    const found = stripped.indexOf(anchor, position);
    if (found < 0 || stripped.indexOf(anchor, found + 1) >= 0 && base.indexOf(anchor) === base.lastIndexOf(anchor)) return false;
    position = found + anchor.length;
  }
  return true;
}

function inspectCopyCandidate(run: DreamingV2Run, stage: DreamingV2MemoryStage, task: DreamingV2DocumentTask, raw: string) {
  try {
    const { value } = decodeDreamingV2MemoryJson(raw, stage);
    const field = stage === "field_guide" ? "fieldGuide" : "notes";
    const document = value[field];
    const description = isText(value.changeSummary) ? value.changeSummary : undefined;
    if (value.decision !== "UPDATE" || !isText(document)
      || (isText(value.content) && value.content !== document)) return { description };
    const { errors, capacity } = inspectLegacyDocument(run, stage, task, value);
    if (errors.length || capacity.length) return { description };
    return { description, copy: { document, sourceIds: value.sourceIds as string[], promotedKeys: value.promotedKeys as string[] } };
  } catch { return undefined; }
}

const deferralCauses = ["capacity", "overlap", "already_present", "dependency", "model_deferred", "invalidated"] as const;

type FragmentOperation =
  | { op: "insertPromotion"; key: string; after: string | null }
  | { op: "defer"; key: string; cause: typeof deferralCauses[number] }
  | { op: "replaceMaintenance"; id: string; fragmentId: string; text: string }
  | { op: "deferMaintenance"; id: string; cause: typeof deferralCauses[number] };

function inspectFragmentOperations(run: DreamingV2Run, stage: DreamingV2MemoryStage, task: DreamingV2DocumentTask, value: Record<string, unknown>) {
  const errors: string[] = [];
  const allowedTop = ["version", "summary", "operations"];
  if (Object.keys(value).some(key => !allowedTop.includes(key))) errors.push("$: unexpected fields");
  if (value.version !== 2) errors.push("$.version: expected 2");
  if (!isText(value.summary) || (value.summary as string).length > 2048) errors.push("$.summary: expected 1–2048 characters");
  if (!Array.isArray(value.operations)) {
    errors.push("$.operations: expected list");
    return { errors, operations: [] as FragmentOperation[] };
  }
  const fragmentMap = run.snapshot.preparation.resources.fragmentMaps?.[stage] ?? [];
  const fragmentIds = new Set(fragmentMap.map(fragment => fragment.id));
  const fragmentsById = new Map(fragmentMap.map(fragment => [fragment.id, fragment]));
  const base = run.snapshot.preparation.memory[stage === "field_guide" ? "fieldGuide" : "viewerNotes"].content;
  const plannedPromotionTexts = new Set<string>();
  const promotionKeys = new Set(task.promotions.map(item => item.key));
  const maintenanceIds = new Map(task.maintenance.map(item => [item.id, item]));
  const seenPromotions = new Set<string>();
  const seenMaintenance = new Set<string>();
  const operations: FragmentOperation[] = [];
  value.operations.forEach((entry, index) => {
    const path = `$.operations[${index}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) { errors.push(`${path}: expected object`); return; }
    const item = entry as Record<string, unknown>;
    if (item.op === "insertPromotion" || item.op === "defer") {
      const allowed = item.op === "insertPromotion" ? ["op", "key", "after"] : ["op", "key", "cause"];
      if (Object.keys(item).some(key => !allowed.includes(key))) errors.push(`${path}: unexpected fields`);
      if (typeof item.key !== "string" || !promotionKeys.has(item.key)) errors.push(`${path}.key: unknown approved promotion key`);
      else if (seenPromotions.has(item.key)) errors.push(`${path}.key: duplicate promotion result`);
      else seenPromotions.add(item.key);
      if (item.op === "insertPromotion") {
        if (item.after !== null && (typeof item.after !== "string" || !fragmentIds.has(item.after))) errors.push(`${path}.after: expected frozen fragment ID or null`);
        if (item.after === null && fragmentIds.size) errors.push(`${path}.after: null is allowed only for an empty document`);
        const promotion = typeof item.key === "string" ? task.promotions.find(entry => entry.key === item.key) : undefined;
        if (promotion) plannedPromotionTexts.add(promotion.text);
        operations.push({ op: "insertPromotion", key: item.key as string, after: item.after as string | null });
      } else {
        if (!deferralCauses.includes(item.cause as typeof deferralCauses[number])) errors.push(`${path}.cause: expected ${deferralCauses.join("|")}`);
        const promotion = typeof item.key === "string" ? task.promotions.find(entry => entry.key === item.key) : undefined;
        if (item.cause === "already_present" && promotion && !hasLineBoundedExactText(base, promotion.text) && !plannedPromotionTexts.has(promotion.text)) {
          errors.push(`${path}.cause: already_present is not valid because the exact approved promotion text is not present as its own stored text`);
        }
        operations.push({ op: "defer", key: item.key as string, cause: item.cause as typeof deferralCauses[number] });
      }
      return;
    }
    if (item.op === "replaceMaintenance" || item.op === "deferMaintenance") {
      const allowed = item.op === "replaceMaintenance" ? ["op", "id", "fragmentId", "text"] : ["op", "id", "cause"];
      if (Object.keys(item).some(key => !allowed.includes(key))) errors.push(`${path}: unexpected fields`);
      const taskItem = typeof item.id === "string" ? maintenanceIds.get(item.id) : undefined;
      if (!taskItem) errors.push(`${path}.id: unknown maintenance ID`);
      else if (seenMaintenance.has(taskItem.id)) errors.push(`${path}.id: duplicate maintenance result`);
      else seenMaintenance.add(taskItem.id);
      if (item.op === "replaceMaintenance") {
        if (typeof item.fragmentId !== "string" || !fragmentIds.has(item.fragmentId)) errors.push(`${path}.fragmentId: expected frozen fragment ID`);
        if (taskItem?.fragmentId && item.fragmentId !== taskItem.fragmentId) errors.push(`${path}.fragmentId: maintenance must target its approved fragment`);
        const target = typeof item.fragmentId === "string" ? fragmentsById.get(item.fragmentId) : undefined;
        if (target && !base.slice(0, target.start).trim() && !base.slice(target.end).trim()) {
          errors.push(`${path}.fragmentId: maintenance cannot replace a fragment spanning the complete frozen document`);
        }
        if (target && isText(item.text) && item.text !== base.slice(target.start, target.end)) {
          const substantive = fragmentMap.filter(fragment => fragment.kind !== "heading" && base.slice(fragment.start, fragment.end).trim());
          if (target.kind !== "heading" && substantive.length === 1 && substantive[0].id === target.id) {
            errors.push(`${path}.fragmentId: maintenance cannot freely replace the document's only substantive content while leaving only headings`);
          }
        }
        if (!isText(item.text) || Array.from(item.text as string).length > 1200) errors.push(`${path}.text: expected 1–1200 Unicode characters`);
        operations.push({ op: "replaceMaintenance", id: item.id as string, fragmentId: item.fragmentId as string, text: item.text as string });
      } else {
        if (!deferralCauses.includes(item.cause as typeof deferralCauses[number])) errors.push(`${path}.cause: expected ${deferralCauses.join("|")}`);
        if (item.cause === "already_present") errors.push(`${path}.cause: maintenance already_present must be proven by replaceMaintenance with unchanged text`);
        operations.push({ op: "deferMaintenance", id: item.id as string, cause: item.cause as typeof deferralCauses[number] });
      }
      return;
    }
    errors.push(`${path}.op: expected insertPromotion|defer|replaceMaintenance|deferMaintenance`);
  });
  for (const key of promotionKeys) if (!seenPromotions.has(key)) errors.push(`$.operations: missing result for promotion ${key}`);
  for (const id of maintenanceIds.keys()) if (!seenMaintenance.has(id)) errors.push(`$.operations: missing result for maintenance ${id}`);
  return { errors, operations };
}

function fragmentOperationIdentity(entry: unknown) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return undefined;
  const item = entry as Record<string, unknown>;
  if ((item.op === "insertPromotion" || item.op === "defer") && typeof item.key === "string") return `p:${item.key}`;
  if ((item.op === "replaceMaintenance" || item.op === "deferMaintenance") && typeof item.id === "string") return `m:${item.id}`;
  return undefined;
}

/**
 * Merge a scoped repair with operations that were already valid in the first attempt.
 * The model may return only the broken operation(s). Previously accepted operations are
 * restored by Harness in their original positions and cannot be changed or reordered.
 */
function mergeAcceptedFragmentDraft(run: DreamingV2Run, stage: DreamingV2MemoryStage, task: DreamingV2DocumentTask,
  current: Record<string, unknown>, firstRejected: string | undefined) {
  const errors: string[] = [];
  if (!firstRejected || !Array.isArray(current.operations)) return { value: current, errors };
  try {
    // Validate identities before indexing: a Map would hide duplicate or malformed repairs.
    const seen = new Set<string>();
    current.operations.forEach((entry, index) => {
      const key = fragmentOperationIdentity(entry);
      if (!key) errors.push(`$.operations[${index}]: malformed or unknown repair operation`);
      else if (seen.has(key)) errors.push(`$.operations[${index}]: duplicate repair operation`);
      else seen.add(key);
    });
    if (errors.length) return { value: current, errors };
    const priorDecoded = decodeDreamingV2Json(firstRejected);
    const priorInspection = inspectFragmentOperations(run, stage, task, priorDecoded.value);
    const prior = Array.isArray(priorDecoded.value.operations) ? priorDecoded.value.operations : [];
    const now = current.operations;
    const accepted = new Map<string, { entry: unknown; index: number }>();
    prior.forEach((entry, index) => {
      const path = `$.operations[${index}]`;
      if (priorInspection.errors.some(error => error.startsWith(path))) return;
      const key = fragmentOperationIdentity(entry);
      if (key && prior.filter(item => fragmentOperationIdentity(item) === key).length === 1) accepted.set(key, { entry, index });
    });

    // If the repair repeats an already accepted operation, it must be byte-for-byte
    // canonical-equivalent. Omission is allowed and means "keep the accepted one".
    const repeatedAccepted: Array<{ key: string; currentIndex: number }> = [];
    now.forEach((entry, currentIndex) => {
      const key = fragmentOperationIdentity(entry);
      if (!key) return;
      const checkpoint = accepted.get(key);
      if (!checkpoint) return;
      repeatedAccepted.push({ key, currentIndex });
      if (canonicalDreamingJson(entry) !== canonicalDreamingJson(checkpoint.entry)) {
        errors.push(`$.operations[${currentIndex}]: accepted operation changed outside the reported repair scope`);
      }
    });
    const repeatedPositions = repeatedAccepted.map(item => accepted.get(item.key)!.index);
    if (repeatedPositions.some((position, index) => index > 0 && position < repeatedPositions[index - 1])) {
      errors.push("$.operations: accepted operation order changed during repair");
    }
    if (errors.length) return { value: current, errors };

    const repairByIdentity = new Map<string, unknown>();
    const unpositioned: unknown[] = [];
    for (const entry of now) {
      const key = fragmentOperationIdentity(entry);
      if (!key || accepted.has(key)) continue;
      repairByIdentity.set(key, entry);
      if (!prior.some(item => fragmentOperationIdentity(item) === key)) unpositioned.push(entry);
    }

    // Rebuild using the first attempt as the ordering skeleton. Valid entries are kept;
    // invalid entries are replaced by the corresponding repaired entry when supplied.
    const merged: unknown[] = [];
    const consumed = new Set<string>();
    prior.forEach((entry, index) => {
      const key = fragmentOperationIdentity(entry);
      if (!key || consumed.has(key)) return;
      const checkpoint = accepted.get(key);
      if (checkpoint && checkpoint.index === index) {
        merged.push(checkpoint.entry);
        consumed.add(key);
        return;
      }
      const repaired = repairByIdentity.get(key);
      if (repaired !== undefined) {
        merged.push(repaired);
        consumed.add(key);
      }
    });
    // A first attempt may have omitted a required result entirely. Such a repaired item
    // has no previous slot, so append it in the order returned by the repair response.
    for (const entry of unpositioned) {
      const key = fragmentOperationIdentity(entry);
      if (key && !consumed.has(key)) { merged.push(entry); consumed.add(key); }
    }

    // Nonnegative references select the repair, negative ones select the first receipt.
    const refs = merged.map(entry => now.includes(entry) ? now.indexOf(entry) : -1 - prior.indexOf(entry));
    return { value: { ...current, operations: merged }, errors, refs };
  } catch {
    // Invalid JSON has no safe operation checkpoint; validate the repair as a full reply.
    return { value: current, errors };
  }
}

async function materializeFragmentOperations(run: DreamingV2Run, stage: DreamingV2MemoryStage, task: DreamingV2DocumentTask,
  operations: FragmentOperation[]) {
  const memory = run.snapshot.preparation.memory[stage === "field_guide" ? "fieldGuide" : "viewerNotes"];
  const base = memory.content;
  const baseSha256 = memory.sha256;
  const fragments = run.snapshot.preparation.resources.fragmentMaps?.[stage] ?? [];
  const byId = new Map(fragments.map(fragment => [fragment.id, fragment]));
  const promotions = new Map(task.promotions.map(item => [item.key, item]));
  const maintenance = new Map(task.maintenance.map(item => [item.id, item]));
  const patches: DreamingDocumentPatch[] = [];
  const promotedKeys: string[] = [];
  const sourceIds = new Set<string>();
  const deferred: DreamingV2DeferredChange[] = [];
  const alreadyPresent: DreamingV2DeferredChange[] = [];
  const replacementRanges: Array<{ start: number; end: number }> = [];
  const appliedMaintenance = new Set<string>();
  let order = 0;
  const addDeferred = (kind: "promotion" | "maintenance", key: string, cause: DreamingV2DeferralCause) => {
    deferred.push({ kind, key, cause, destination: stage, baseSha256 });
  };
  const addAlreadyPresent = (kind: "promotion" | "maintenance", key: string) => {
    alreadyPresent.push({ kind, key, cause: "already_present", destination: stage, baseSha256 });
  };
  for (const operation of operations) {
    order++;
    if (operation.op === "defer") {
      if (operation.cause === "already_present") addAlreadyPresent("promotion", operation.key);
      else addDeferred("promotion", operation.key, operation.cause);
      continue;
    }
    if (operation.op === "deferMaintenance") { addDeferred("maintenance", operation.id, operation.cause); continue; }
    if (operation.op === "insertPromotion") {
      const promotion = promotions.get(operation.key)!;
      const current = applyDreamingPatches(base, patches);
      if (hasLineBoundedExactText(current, promotion.text)) { addAlreadyPresent("promotion", operation.key); continue; }
      const offset = operation.after === null ? 0 : byId.get(operation.after)!.end;
      const patch: DreamingDocumentPatch = { start: offset, end: offset, text: insertionText(base || current, base ? offset : current.length, promotion.text), order };
      const candidate = applyDreamingPatches(base, [...patches, patch]);
      if (!fitsDocument(run, stage, candidate).fits) { addDeferred("promotion", operation.key, "capacity"); continue; }
      patches.push(patch);
      promotedKeys.push(operation.key);
      for (const id of promotion.sourceIds ?? []) sourceIds.add(id);
      continue;
    }
    const item = maintenance.get(operation.id)!;
    const fragment = byId.get(operation.fragmentId)!;
    if (replacementRanges.some(range => fragment.start < range.end && fragment.end > range.start)) {
      addDeferred("maintenance", operation.id, "overlap");
      continue;
    }
    const original = base.slice(fragment.start, fragment.end);
    if (operation.text === original) { addAlreadyPresent("maintenance", operation.id); continue; }
    const patch: DreamingDocumentPatch = { start: fragment.start, end: fragment.end, text: operation.text, order };
    const candidate = applyDreamingPatches(base, [...patches, patch]);
    if (!fitsDocument(run, stage, candidate).fits) { addDeferred("maintenance", operation.id, "capacity"); continue; }
    patches.push(patch);
    replacementRanges.push({ start: fragment.start, end: fragment.end });
    appliedMaintenance.add(operation.id);
    for (const id of item.sourceIds) sourceIds.add(id);
  }
  const document = applyDreamingPatches(base, patches);
  const finalPromotedKeys = promotedKeys.filter(key => {
    const promotion = promotions.get(key);
    if (promotion && hasLineBoundedExactText(document, promotion.text)) return true;
    addDeferred("promotion", key, "invalidated");
    return false;
  });
  const finalAlreadyPresent = alreadyPresent.filter(item => {
    if (item.kind !== "promotion") return true;
    const promotion = promotions.get(item.key);
    if (promotion && hasLineBoundedExactText(document, promotion.text)) return true;
    addDeferred("promotion", item.key, "invalidated");
    return false;
  });
  // Recompute provenance from changes that truly survive in the final materialized document.
  sourceIds.clear();
  for (const key of finalPromotedKeys) for (const id of promotions.get(key)?.sourceIds ?? []) sourceIds.add(id);
  for (const id of appliedMaintenance) for (const sourceId of maintenance.get(id)?.sourceIds ?? []) sourceIds.add(sourceId);
  return { document, documentSha256: await sha256Text(document), estimatedTokens: measuredTokens(stage, document),
    promotedKeys: finalPromotedKeys, sourceIds: [...sourceIds], deferred, alreadyPresent: finalAlreadyPresent,
    changeSummary: `Applied ${patches.length} fragment operation${patches.length === 1 ? "" : "s"}; already present ${finalAlreadyPresent.length}; deferred ${deferred.length}.` };
}

async function validateFragmentDocument(run: DreamingV2Run, stage: DreamingV2MemoryStage, task: DreamingV2DocumentTask, raw: string, firstRejected?: string) {
  const reject = (reason: "invalid_json" | "invalid_schema", diagnostic: string) =>
    ({ validation: { kind: "rejected", reason, diagnostic } satisfies DreamingV2Validation } as const);
  let decoded;
  try { decoded = decodeDreamingV2Json(raw); }
  catch { return reject("invalid_json", "Expected one complete unambiguous JSON object."); }
  const merged = mergeAcceptedFragmentDraft(run, stage, task, decoded.value, firstRejected);
  const inspected = inspectFragmentOperations(run, stage, task, merged.value);
  inspected.errors.push(...merged.errors);
  if (inspected.errors.length) return reject("invalid_schema", formatDreamingV2Diagnostic(run.snapshot.language, [], inspected.errors));
  const canonical = canonicalDreamingJson(merged.value);
  const acceptedSha256 = await sha256Text(canonical);
  const canonicalSha256 = await sha256Text(canonicalDreamingJson(decoded.value));
  const repair = acceptedSha256 !== canonicalSha256 && firstRejected && "refs" in merged && merged.refs
    ? { firstRawSha256: await sha256Text(firstRejected), refs: merged.refs } : undefined;
  const materialized = await materializeFragmentOperations(run, stage, task, inspected.operations);
  const validation: DreamingV2Validation = { kind: "accepted", acceptedSha256, ...(repair ? { repair } : {}), normalization: {
    version: DREAMING_V2_NORMALIZER_VERSION, operations: decoded.operations, rawSha256: await sha256Text(raw), canonicalSha256,
  } };
  return { validation, value: { canonical, ...materialized } } as const;
}

export async function validateDreamingV2Document(run: DreamingV2Run, stage: DreamingV2MemoryStage, task: DreamingV2DocumentTask,
  raw: string, firstRejected?: string) {
  if (run.snapshot.preparation.resources.consolidationProtocol === DREAMING_V2_CONSOLIDATION_PROTOCOL) {
    return validateFragmentDocument(run, stage, task, raw, firstRejected);
  }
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
  const { errors, capacity } = inspectLegacyDocument(run, stage, task, value, previous?.description);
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
    canonical, document, documentSha256: document === null ? null : await sha256Text(document),
    estimatedTokens: document === null ? 0 : measuredTokens(stage, document), changeSummary: value.changeSummary as string,
    sourceIds: value.sourceIds as string[], promotedKeys: keys as string[], deferred: [] as DreamingV2DeferredChange[],
  } };
}

export function promotedHypothesis(old: HypothesisRevision): HypothesisRevision {
  return { ...old, lifecycle: "promoted", revision: old.revision + 1 };
}
