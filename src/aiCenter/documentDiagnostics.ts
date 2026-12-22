import { estimateViewerNoteTokens } from "./memoryValidation";

export type DocumentField = "fieldGuide" | "notes";

// Only flat document envelopes and source ID arrays. Never edit a quoted value,
// infer a missing value, complete a string or discard surrounding commentary.
export function repairEnvelope(text: string): string {
  const clean = text.trim();
  const raw = /^\x60\x60\x60(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60\x60\x60$/i.exec(clean)?.[1]?.trim() ?? clean;
  if (!raw.startsWith("{") || raw.length > 1_000_000) return text;
  try { JSON.parse(raw); return text; } catch { /* punctuation only */ }
  const tokens: string[] = [];
  const lex = /"(?:\\.|[^"\\\x00-\x1f])*"|null|true|false|[{}[\],:]|\\[nrt]|\s+/gy;
  for (let pos = 0; pos < raw.length;) {
    const token = lex.exec(raw)?.[0];
    if (!token || tokens.length > 512) return text;
    pos += token.length;
    if (token.trim() && !token.startsWith("\\")) tokens.push(token);
  }
  const keys = new Set<string>();
  let array = false;
  const output: string[] = [];
  for (const [i, token] of tokens.entries()) {
    const prev = tokens[i - 1], next = tokens[i + 1];
    if (i && token === "{") return text;
    if (token === "[") {
      if (array || prev !== ":") return text;
      array = true;
    }
    if (token === "]") array = false;
    if (token.startsWith('"') && next === ":") {
      let key: string;
      try { key = JSON.parse(token); } catch { return text; }
      if (keys.has(key)) return text;
      keys.add(key);
      if (!array && (prev?.startsWith('"') || prev === "]" || prev === "null")) output.push(",");
    }
    if (token === "," && (next === "}" || next === "]") && (prev?.startsWith('"') || prev === "]" || prev === "null")) continue;
    if (token === "}" && array && prev?.startsWith('"')) { output.push("]"); array = false; }
    output.push(token);
  }
  if (array && tokens.at(-1)?.startsWith('"')) output.push("]");
  if (output.at(-1) !== "}") output.push("}");
  const candidate = output.join("");
  try { JSON.parse(candidate); return candidate; } catch { return text; }
}

// Diagnostic only. A complete quoted field can still be measured if the
// remaining envelope is broken. Never pass this projection to settlement.
export function diagnosticFields(text: string): Record<string, unknown> {
  const fields: Record<string, unknown> = Object.create(null);
  for (const match of text.matchAll(/"(fieldGuide|notes|decision|changeSummary|content|sourceIds)"\s*:\s*("(?:\\.|[^"\\])*"|\[[^\[\]]*\]|null)/g)) {
    try { fields[match[1]] = JSON.parse(match[2]); } catch { /* incomplete */ }
  }
  return fields;
}

export function documentIssues(field: DocumentField, body: string, limit: number) {
  const tokens = estimateViewerNoteTokens(body);
  const bytes = new TextEncoder().encode(body).length;
  const reserved = field === "fieldGuide" ? /\[(?:END FIELD GUIDE DATA|SYSTEM|DEVELOPER|BEGIN DATA:|END DATA:)/i : /\[(?:END VIEWER NOTES DATA|SYSTEM|DEVELOPER)\]/i;
  const problems: string[] = [];
  if (tokens > limit) problems.push(field + " token limit exceeded (" + tokens + "/" + limit + ", +" + (tokens-limit) + "). Target " + Math.floor(limit * 0.9) + ".");
  if (bytes > limit * 5) problems.push(field + " UTF-8 bytes " + bytes + "/" + limit * 5 + ".");
  if (reserved.test(body)) problems.push(field + " contains a reserved control delimiter.");
  return { problems, oversized: tokens > limit || bytes > limit * 5 };
}

// Used only after a training proposal failed the existing parser or validator.
export function trainingDiagnostics(text: string, field: DocumentField, limit: number) {
  const clean = repairEnvelope(text).trim();
  let value: Record<string, unknown>;
  const issues: string[] = [];
  try {
    value = JSON.parse(clean.slice(clean.indexOf("{"), clean.lastIndexOf("}") + 1));
  } catch {
    value = diagnosticFields(clean);
    issues.push("Invalid JSON.");
  }
  if (value.decision !== "UPDATE" && value.decision !== "NO_CHANGE") issues.push("Invalid decision.");
  if (typeof value.changeSummary !== "string" || !value.changeSummary.trim()) issues.push("Missing changeSummary.");
  if (value.decision === "NO_CHANGE" && value[field] !== null) issues.push(field + " must be null.");
  const body = value[field];
  const check = documentIssues(field, typeof body === "string" ? body.trim() : "", limit);
  if (typeof body === "string" && body.trim()) issues.push(...check.problems);
  else if (value.decision !== "NO_CHANGE") issues.push("Missing " + field + " document.");
  return { issues, oversized: check.oversized };
}
