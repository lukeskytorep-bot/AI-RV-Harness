import { sha256Text } from "../application/sha256";

export type DreamingFragmentMatchMethod = "exact" | "markdown_whitespace_v1";

export interface DreamingTextRange {
  start: number;
  end: number;
}

export interface DreamingResolvedFragment extends DreamingTextRange {
  text: string;
  method: DreamingFragmentMatchMethod;
}

interface NormalizedText {
  text: string;
  startMap: number[];
  endMap: number[];
}

function allMatches(haystack: string, needle: string) {
  if (!needle) return [] as number[];
  const result: number[] = [];
  let offset = 0;
  for (;;) {
    const index = haystack.indexOf(needle, offset);
    if (index < 0) return result;
    result.push(index);
    // Advance by one code unit so overlapping literal/normalized matches are
    // visible to the ambiguity check. Choosing the first non-overlapping hit
    // would make repeated text unsafe for maintenance targeting.
    offset = index + 1;
  }
}

function compatibilityMasks(input: string) {
  const masked = new Set<number>();
  const protectedPositions = new Set<number>();
  let inlineCode = false;
  let fencedCode: "```" | "~~~" | null = null;
  let linkTextDepth = 0;
  let linkTargetDepth = 0;
  let pendingLinkTarget = false;
  const open = new Map<string, number>();
  const word = (char: string | undefined) => !!char && /[\p{L}\p{N}_]/u.test(char);
  for (let i = 0; i < input.length; i++) {
    const fence = input.startsWith("```", i) ? "```" : input.startsWith("~~~", i) ? "~~~" : null;
    if (fence && (fencedCode === null || fencedCode === fence)) {
      protectedPositions.add(i); protectedPositions.add(i + 1); protectedPositions.add(i + 2);
      fencedCode = fencedCode === null ? fence : null;
      i += 2;
      continue;
    }
    const char = input[i];
    if (fencedCode) { protectedPositions.add(i); continue; }
    if (char === "`") {
      protectedPositions.add(i);
      inlineCode = !inlineCode;
      continue;
    }
    if (inlineCode) { protectedPositions.add(i); continue; }

    if (linkTargetDepth > 0) {
      protectedPositions.add(i);
      if (char === "(") linkTargetDepth++;
      else if (char === ")") linkTargetDepth--;
      continue;
    }
    if (pendingLinkTarget && char === "(") {
      protectedPositions.add(i);
      linkTargetDepth = 1;
      pendingLinkTarget = false;
      continue;
    }
    pendingLinkTarget = false;
    if (linkTextDepth > 0) {
      protectedPositions.add(i);
      if (char === "[") linkTextDepth++;
      else if (char === "]") {
        linkTextDepth--;
        if (linkTextDepth === 0 && input[i + 1] === "(") pendingLinkTarget = true;
      }
      continue;
    }
    if (char === "[") {
      protectedPositions.add(i);
      linkTextDepth = 1;
      continue;
    }

    const marker = input.startsWith("**", i) ? "**" : input.startsWith("__", i) ? "__" : undefined;
    if (!marker) continue;
    const prior = open.get(marker);
    if (prior === undefined) {
      // Do not interpret arithmetic/identifier-like runs as prose emphasis.
      if (!word(input[i - 1])) open.set(marker, i);
    } else {
      const inner = input.slice(prior + 2, i);
      const proseBoundary = !word(input[prior - 1]) && !word(input[i + 2]);
      if (i > prior + 2 && !inner.includes("\n") && /\p{L}/u.test(inner) && proseBoundary) {
        masked.add(prior); masked.add(prior + 1); masked.add(i); masked.add(i + 1);
        open.delete(marker);
      } else {
        open.delete(marker);
      }
    }
    i++;
  }
  return { masked, protectedPositions };
}

/**
 * A deliberately small compatibility view for historical literal quotes.
 * It only normalizes line endings, horizontal whitespace and paired Markdown
 * strong markers outside code/links. The returned offsets always point back
 * into the untouched source document.
 */
export function normalizedDreamingQuoteView(input: string): NormalizedText {
  const { masked, protectedPositions } = compatibilityMasks(input);
  let text = "";
  const startMap: number[] = [];
  const endMap: number[] = [];
  let pendingMaskedStart: number | undefined;
  const append = (value: string, start: number, end: number) => {
    text += value;
    startMap.push(pendingMaskedStart ?? start);
    endMap.push(end);
    pendingMaskedStart = undefined;
  };
  for (let i = 0; i < input.length;) {
    if (masked.has(i)) {
      if (endMap.length) endMap[endMap.length - 1] = i + 1;
      else pendingMaskedStart ??= i;
      i++;
      continue;
    }
    const char = input[i];
    if (protectedPositions.has(i)) {
      append(char, i, i + 1);
      i++;
      continue;
    }
    if (char === "\r") {
      const end = input[i + 1] === "\n" && !protectedPositions.has(i + 1) ? i + 2 : i + 1;
      append("\n", i, end);
      i = end;
      continue;
    }
    if (char === " " || char === "\t") {
      const start = i;
      while (i < input.length && !masked.has(i) && !protectedPositions.has(i) && (input[i] === " " || input[i] === "\t")) i++;
      append(" ", start, i);
      continue;
    }
    append(char, i, i + 1);
    i++;
  }
  return { text, startMap, endMap };
}

export function resolveDreamingHistoricalQuote(base: string, quote: string):
  | { kind: "resolved"; match: DreamingResolvedFragment }
  | { kind: "missing" }
  | { kind: "ambiguous"; count: number } {
  const exact = allMatches(base, quote);
  if (exact.length === 1) {
    const start = exact[0];
    return { kind: "resolved", match: { start, end: start + quote.length, text: base.slice(start, start + quote.length), method: "exact" } };
  }
  if (exact.length > 1) return { kind: "ambiguous", count: exact.length };

  const normalizedBase = normalizedDreamingQuoteView(base);
  const normalizedQuote = normalizedDreamingQuoteView(quote).text;
  const matches = allMatches(normalizedBase.text, normalizedQuote);
  if (matches.length !== 1) return matches.length ? { kind: "ambiguous", count: matches.length } : { kind: "missing" };
  const normalizedStart = matches[0];
  const normalizedEnd = normalizedStart + normalizedQuote.length - 1;
  if (normalizedEnd < normalizedStart || normalizedStart >= normalizedBase.startMap.length || normalizedEnd >= normalizedBase.endMap.length) {
    return { kind: "missing" };
  }
  let start = normalizedBase.startMap[normalizedStart];
  let end = normalizedBase.endMap[normalizedEnd];
  let text = base.slice(start, end);
  if (normalizedDreamingQuoteView(text).text !== normalizedQuote) {
    // A normalized match can begin immediately after an opening emphasis marker
    // that was attributed to the preceding source character. Expand only across
    // adjacent Markdown emphasis bytes, never across semantic text.
    const candidates: Array<{ start: number; end: number; text: string }> = [];
    for (let candidateStart = Math.max(0, start - 4); candidateStart <= start; candidateStart++) {
      if (!/^[*_]*$/.test(base.slice(candidateStart, start))) continue;
      for (let candidateEnd = end; candidateEnd <= Math.min(base.length, end + 4); candidateEnd++) {
        if (!/^[*_]*$/.test(base.slice(end, candidateEnd))) continue;
        const candidateText = base.slice(candidateStart, candidateEnd);
        if (normalizedDreamingQuoteView(candidateText).text === normalizedQuote) candidates.push({ start: candidateStart, end: candidateEnd, text: candidateText });
      }
    }
    candidates.sort((a, b) => (a.end - a.start) - (b.end - b.start) || a.start - b.start);
    if (!candidates.length) return { kind: "missing" };
    ({ start, end, text } = candidates[0]);
  }
  return { kind: "resolved", match: { start, end, text, method: "markdown_whitespace_v1" } };
}

export interface DreamingDocumentFragment extends DreamingTextRange {
  id: string;
  text: string;
  sha256: string;
  kind: "heading" | "list_item" | "paragraph" | "code";
}

function lineRanges(content: string) {
  const result: Array<{ start: number; end: number; bodyEnd: number; text: string }> = [];
  let start = 0;
  while (start < content.length) {
    const newline = content.indexOf("\n", start);
    const end = newline < 0 ? content.length : newline + 1;
    let bodyEnd = newline < 0 ? content.length : newline;
    if (bodyEnd > start && content[bodyEnd - 1] === "\r") bodyEnd--;
    result.push({ start, end, bodyEnd, text: content.slice(start, bodyEnd) });
    start = end;
  }
  return result;
}

/** Split Markdown into stable editable blocks without injecting IDs into memory. */
export async function buildDreamingFragmentMap(content: string, prefix: "FG" | "VN") {
  const lines = lineRanges(content);
  const spans: Array<{ start: number; end: number; kind: DreamingDocumentFragment["kind"] }> = [];
  let paragraphStart: number | undefined;
  let paragraphEnd: number | undefined;
  let paragraphKind: DreamingDocumentFragment["kind"] = "paragraph";
  let fenceStart: number | undefined;

  const flush = () => {
    if (paragraphStart !== undefined && paragraphEnd !== undefined && paragraphEnd > paragraphStart) {
      spans.push({ start: paragraphStart, end: paragraphEnd, kind: paragraphKind });
    }
    paragraphStart = paragraphEnd = undefined;
    paragraphKind = "paragraph";
  };

  for (const line of lines) {
    const trimmed = line.text.trim();
    const fence = /^\s*```/.test(line.text);
    if (fenceStart !== undefined) {
      if (fence) {
        spans.push({ start: fenceStart, end: line.bodyEnd, kind: "code" });
        fenceStart = undefined;
      }
      continue;
    }
    if (fence) {
      flush();
      fenceStart = line.start;
      continue;
    }
    if (!trimmed) { flush(); continue; }
    const heading = /^\s{0,3}#{1,6}\s+/.test(line.text);
    const list = /^\s*(?:[-+*]|\d+[.)])\s+/.test(line.text);
    if (heading) {
      flush();
      spans.push({ start: line.start, end: line.bodyEnd, kind: "heading" });
      continue;
    }
    if (list) {
      flush();
      paragraphStart = line.start;
      paragraphEnd = line.bodyEnd;
      paragraphKind = "list_item";
      continue;
    }
    if (paragraphStart === undefined) paragraphStart = line.start;
    paragraphEnd = line.bodyEnd;
  }
  flush();
  if (fenceStart !== undefined) spans.push({ start: fenceStart, end: content.length, kind: "code" });

  const fragments: DreamingDocumentFragment[] = [];
  for (let index = 0; index < spans.length; index++) {
    const span = spans[index];
    const text = content.slice(span.start, span.end);
    fragments.push({ id: `${prefix}-${String(index + 1).padStart(3, "0")}`, ...span, text, sha256: await sha256Text(text) });
  }
  return fragments;
}

export function insertionText(base: string, offset: number, text: string) {
  if (!base.length) return text;
  const before = base.slice(0, offset);
  const after = base.slice(offset);
  const leading = before.endsWith("\n") || before.endsWith("\r") ? "" : "\n";
  const trailing = after.length && !after.startsWith("\n") && !after.startsWith("\r") ? "\n" : "";
  return `${leading}${text}${trailing}`;
}

export interface DreamingDocumentPatch extends DreamingTextRange {
  text: string;
  order: number;
}

export function applyDreamingPatches(base: string, patches: DreamingDocumentPatch[]) {
  const replacements = patches.filter(patch => patch.start !== patch.end).sort((a, b) => a.start - b.start || a.end - b.end);
  for (let index = 1; index < replacements.length; index++) {
    if (replacements[index].start < replacements[index - 1].end) throw new Error("Overlapping Dreaming fragment replacements.");
  }
  const sorted = [...patches].sort((a, b) => b.start - a.start || b.end - a.end || b.order - a.order);
  let result = base;
  for (const patch of sorted) result = result.slice(0, patch.start) + patch.text + result.slice(patch.end);
  return result;
}
