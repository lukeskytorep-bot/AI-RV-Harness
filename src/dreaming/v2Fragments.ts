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
  oversized?: boolean;
}

export const DREAMING_MAX_FRAGMENT_CHARS = 1200;
const DREAMING_SPLIT_TARGET_CHARS = 960;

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

function unicodeLength(text: string) {
  return Array.from(text).length;
}

/** Find safe split offsets inside a block (never inside code, Markdown links, URLs, words or surrogate pairs). */
function safeSplitOffsets(block: string): { lines: number[]; sentences: number[] } {
  const { protectedPositions } = compatibilityMasks(block);
  // Also protect bare http(s) URLs from being split mid-link.
  for (const match of block.matchAll(/https?:\/\/\S+/g)) {
    const start = match.index ?? 0;
    for (let i = start; i < start + match[0].length; i++) protectedPositions.add(i);
  }
  const lines: number[] = [];
  const sentences: number[] = [];
  for (let i = 0; i < block.length; i++) {
    const code = block.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF) { i++; continue; }
    if (protectedPositions.has(i)) continue;
    const ch = block[i];
    if (ch === "\n") {
      if (i > 0 && i + 1 < block.length) lines.push(i + 1);
      continue;
    }
    if ((ch === "." || ch === "!" || ch === "?" || ch === "…" || ch === ";")
      && i + 1 < block.length && (block[i + 1] === " " || block[i + 1] === "\t")
      && !protectedPositions.has(i + 1)) {
      let next = i + 1;
      while (next < block.length && (block[next] === " " || block[next] === "\t")) next++;
      if (next < block.length && !protectedPositions.has(next)) sentences.push(next);
    }
  }
  return { lines, sentences };
}

function splitLongSpan(content: string, start: number, end: number, kind: DreamingDocumentFragment["kind"]):
  Array<{ start: number; end: number; kind: DreamingDocumentFragment["kind"]; oversized?: boolean }> {
  const raw = content.slice(start, end);
  if (kind === "code" || kind === "heading" || unicodeLength(raw) <= DREAMING_SPLIT_TARGET_CHARS) {
    return [{ start, end, kind, ...(unicodeLength(raw) > DREAMING_MAX_FRAGMENT_CHARS ? { oversized: true } : {}) }];
  }
  const { lines, sentences } = safeSplitOffsets(raw);
  const candidates = [...new Set([...lines, ...sentences])].sort((a, b) => a - b);
  if (!candidates.length) {
    return [{ start, end, kind, ...(unicodeLength(raw) > DREAMING_MAX_FRAGMENT_CHARS ? { oversized: true } : {}) }];
  }
  const chunks: Array<{ start: number; end: number; kind: DreamingDocumentFragment["kind"]; oversized?: boolean }> = [];
  let cursor = 0;
  while (cursor < raw.length) {
    const remaining = raw.slice(cursor);
    if (unicodeLength(remaining) <= DREAMING_SPLIT_TARGET_CHARS) {
      let pieceEnd = raw.length;
      while (pieceEnd > cursor && (raw[pieceEnd - 1] === "\n" || raw[pieceEnd - 1] === "\r" || raw[pieceEnd - 1] === " " || raw[pieceEnd - 1] === "\t")) pieceEnd--;
      if (pieceEnd > cursor) chunks.push({ start: start + cursor, end: start + pieceEnd, kind });
      break;
    }
    // Prefer the latest safe boundary that keeps the chunk within target, or at least <= max.
    let chosen: number | undefined;
    for (const boundary of candidates) {
      if (boundary <= cursor) continue;
      const len = unicodeLength(raw.slice(cursor, boundary).trimEnd());
      if (len <= DREAMING_SPLIT_TARGET_CHARS) chosen = boundary;
      else if (chosen === undefined && len <= DREAMING_MAX_FRAGMENT_CHARS) chosen = boundary;
      else break;
    }
    if (chosen === undefined) {
      // No safe boundary within limit; keep indivisible tail as oversized rather than splitting mid-word/code/link.
      let pieceEnd = raw.length;
      while (pieceEnd > cursor && (raw[pieceEnd - 1] === "\n" || raw[pieceEnd - 1] === "\r")) pieceEnd--;
      if (pieceEnd > cursor) {
        const piece = raw.slice(cursor, pieceEnd);
        chunks.push({ start: start + cursor, end: start + pieceEnd, kind, ...(unicodeLength(piece) > DREAMING_MAX_FRAGMENT_CHARS ? { oversized: true } : {}) });
      }
      break;
    }
    let pieceEnd = chosen;
    while (pieceEnd > cursor && (raw[pieceEnd - 1] === "\n" || raw[pieceEnd - 1] === "\r" || raw[pieceEnd - 1] === " " || raw[pieceEnd - 1] === "\t")) pieceEnd--;
    if (pieceEnd > cursor) chunks.push({ start: start + cursor, end: start + pieceEnd, kind });
    cursor = chosen;
  }
  return chunks.length ? chunks : [{ start, end, kind, ...(unicodeLength(raw) > DREAMING_MAX_FRAGMENT_CHARS ? { oversized: true } : {}) }];
}

/** Split Markdown into stable editable blocks without injecting IDs into memory. */
export async function buildDreamingFragmentMap(content: string, prefix: "FG" | "VN", version: 1 | 2 = 2) {
  const lines = lineRanges(content);
  const spans: Array<{ start: number; end: number; kind: DreamingDocumentFragment["kind"]; oversized?: boolean }> = [];
  let paragraphStart: number | undefined;
  let paragraphEnd: number | undefined;
  let paragraphKind: DreamingDocumentFragment["kind"] = "paragraph";
  let fenceMarker: "```" | "~~~" | undefined;
  let fenceStart: number | undefined;

  const flush = () => {
    if (paragraphStart !== undefined && paragraphEnd !== undefined && paragraphEnd > paragraphStart) {
      if (version === 2) spans.push(...splitLongSpan(content, paragraphStart, paragraphEnd, paragraphKind));
      else spans.push({ start: paragraphStart, end: paragraphEnd, kind: paragraphKind });
    }
    paragraphStart = paragraphEnd = undefined;
    paragraphKind = "paragraph";
  };

  const listPattern = version === 2
    ? /^\s*(?:[•●▪◦\-+*]|\d+[.)])\s+/
    : /^\s*(?:[-+*]|\d+[.)])\s+/;

  for (const line of lines) {
    const trimmed = line.text.trim();
    const fenceMatch = version === 2 ? /^\s*(```|~~~)/.exec(line.text) : /^\s*(```)/.exec(line.text);
    const marker = fenceMatch?.[1] as "```" | "~~~" | undefined;
    if (fenceStart !== undefined) {
      if (marker && marker === fenceMarker) {
        const text = content.slice(fenceStart, line.bodyEnd);
        spans.push({ start: fenceStart, end: line.bodyEnd, kind: "code",
          ...(version === 2 && unicodeLength(text) > DREAMING_MAX_FRAGMENT_CHARS ? { oversized: true } : {}) });
        fenceStart = undefined;
        fenceMarker = undefined;
      }
      continue;
    }
    if (marker) {
      flush();
      fenceStart = line.start;
      fenceMarker = marker;
      continue;
    }
    if (!trimmed) { flush(); continue; }
    const heading = /^\s{0,3}#{1,6}\s+/.test(line.text);
    const list = listPattern.test(line.text);
    if (heading) {
      flush();
      const text = content.slice(line.start, line.bodyEnd);
      spans.push({ start: line.start, end: line.bodyEnd, kind: "heading",
        ...(version === 2 && unicodeLength(text) > DREAMING_MAX_FRAGMENT_CHARS ? { oversized: true } : {}) });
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
  if (fenceStart !== undefined) {
    const text = content.slice(fenceStart, content.length);
    spans.push({ start: fenceStart, end: content.length, kind: "code",
      ...(version === 2 && unicodeLength(text) > DREAMING_MAX_FRAGMENT_CHARS ? { oversized: true } : {}) });
  }

  const fragments: DreamingDocumentFragment[] = [];
  for (let index = 0; index < spans.length; index++) {
    const span = spans[index];
    const text = content.slice(span.start, span.end);
    fragments.push({
      id: `${prefix}-${String(index + 1).padStart(3, "0")}`,
      start: span.start, end: span.end, kind: span.kind,
      ...(span.oversized ? { oversized: true } : {}),
      text, sha256: await sha256Text(text),
    });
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

/** Compute the exact removal range (including one adjacent line separator) for a merged-away fragment. */
export function removalRangeForMergedFragment(base: string, start: number, end: number): DreamingTextRange {
  if (end < base.length && base[end] === "\r" && base[end + 1] === "\n") return { start, end: end + 2 };
  if (end < base.length && base[end] === "\n") return { start, end: end + 1 };
  if (start >= 2 && base[start - 2] === "\r" && base[start - 1] === "\n") return { start: start - 2, end };
  if (start >= 1 && base[start - 1] === "\n") return { start: start - 1, end };
  return { start, end };
}

/**
 * Coalesce overlapping or touching removal ranges (e.g. adjacent trailing fragments
 * whose separator ranges share the newline before the last fragment) so they never
 * collide during patch application.
 */
export function mergeDreamingRemovalRanges(ranges: readonly DreamingTextRange[]): DreamingTextRange[] {
  if (ranges.length <= 1) return ranges.map(range => ({ start: range.start, end: range.end }));
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: DreamingTextRange[] = [{ start: sorted[0].start, end: sorted[0].end }];
  for (let index = 1; index < sorted.length; index++) {
    const current = sorted[index];
    const previous = merged[merged.length - 1];
    if (current.start <= previous.end) previous.end = Math.max(previous.end, current.end);
    else merged.push({ start: current.start, end: current.end });
  }
  return merged;
}
