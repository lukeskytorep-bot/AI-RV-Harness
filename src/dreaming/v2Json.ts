import { assertDreamingText } from "./run";

export const DREAMING_V2_NORMALIZER_VERSION = 1;
export type DreamingV2JsonOperation = "bom" | "outer_whitespace" | "fence" | "trailing_commas" | "document_alias" | "source_alias";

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

/** Recover the session-prefix substitution only when it names exactly one supplied event. */
export function decodeDreamingV2AnalysisJson(
  raw: string,
  stage: "reflection" | "reconsideration",
  sources: readonly { eventId: string; sessionId: string }[],
) {
  const decoded = decodeDreamingV2Json(raw);
  const knownEvents = new Set(sources.map(source => source.eventId));
  const entries = stage === "reflection" ? decoded.value.candidates : decoded.value.decisions;
  if (!Array.isArray(entries)) return decoded;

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
  return decoded;
}
