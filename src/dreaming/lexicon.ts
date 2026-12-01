import { estimateProviderInputTokens } from "../providers/inputTokenEstimate";
import type { DreamingPreparation } from "./preparationContract";

export const DREAMING_LEXICON_INDEX_VERSION = 1;
export const MAX_READ_IDS = 8;
export const MAX_READ_TOKENS = 4096;

interface LexiconFragment {
  id: string;
  section: string;
  label: string;
  text: string;
}

const indexes = new Map<string, LexiconFragment[]>();

/** Preserve the source byte-for-byte, including BOM, line endings and separators. */
export function indexDreamingLexicon(lexicon: DreamingPreparation["lexicon"], language: "pl" | "en") {
  const key = JSON.stringify([lexicon.id, language, lexicon.version, lexicon.sha256, DREAMING_LEXICON_INDEX_VERSION]);
  const cached = indexes.get(key);
  if (cached) return cached;
  const text = lexicon.content;
  const headings = [...text.matchAll(/^(?:={10,}|-{10,})[^\S\r\n]*\r?\n([^\r\n]+)\r?\n(?:={10,}|-{10,})[^\S\r\n]*\r?$/gm)];
  if (!headings.length) throw new Error("Unrecognized Dreaming lexicon structure.");
  const parts: LexiconFragment[] = [];
  function add(section: string, label: string, start: number, end: number) {
    let cursor = start;
    let part = 0;
    while (cursor < end) {
      let boundary = Math.min(end, cursor + 11_000);
      if (boundary < end) {
        const newline = text.lastIndexOf("\n", boundary - 1);
        if (newline > cursor) boundary = newline + 1;
        else if (/[\uD800-\uDBFF]/.test(text[boundary - 1])) boundary--;
      }
      parts.push({ id: `lex-${parts.length + 1}`, section, label: end - start > 11_000 ? `${label} (${++part})` : label,
        text: text.slice(cursor, boundary) });
      cursor = boundary;
    }
  }
  const general = language === "pl" ? "Zasady ogólne" : "General guidance";
  add(general, general, 0, headings[0].index);
  for (const [index, heading] of headings.entries()) {
    const end = headings[index + 1]?.index ?? text.length;
    const section = heading[1].trim();
    const start = heading.index;
    const entries = [...text.slice(start, end).matchAll(/^[A-Z]\.([^\r\n]+)\r?$/gm)];
    add(section, section, start, entries.length ? start + entries[0].index : end);
    for (const [entry, match] of entries.entries()) {
      add(section, match[0].trim(), start + match.index, start + (entries[entry + 1]?.index ?? end - start));
    }
  }
  if (indexes.size >= 8) indexes.delete(indexes.keys().next().value!);
  indexes.set(key, parts);
  return parts;
}

export type LexiconRead = { id: string; status: "read" | "already_read" | "unknown_id" | "too_large" };

export function readDreamingLexicon(index: LexiconFragment[], ids: string[], known: Set<string>): LexiconRead[] {
  let tokens = 0;
  return ids.map(id => {
    const fragment = index.find(part => part.id === id);
    if (!fragment) return { id, status: "unknown_id" };
    if (known.has(id)) return { id, status: "already_read" };
    const size = estimateProviderInputTokens([{ role: "user", content: fragment.text }]).estimatedInputTokens;
    if (tokens + size > MAX_READ_TOKENS) return { id, status: "too_large" };
    tokens += size;
    known.add(id);
    return { id, status: "read" };
  });
}
