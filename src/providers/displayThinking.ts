import { saveThinking } from "./thinkingHistory";
// Display only. Never read continuation records or mutate provider messages.
const blocks = new Map<string, string>();
let size = 0;
const limit = 8 * 1024 * 1024;

export function rememberThinking(key: string, provider: string, response: {content:string; reasoningContent?:string}, owner?:string) {
  const text = response.reasoningContent;
  if (provider !== "custom_openai" || !text?.trim() || !response.content.trim() || text.length > limit) return;
  size -= blocks.get(key)?.length ?? 0;
  blocks.delete(key);
  blocks.set(key, text);
  size += text.length;
  while (size > limit || blocks.size > 256) {
    const first = blocks.keys().next().value!;
    size -= blocks.get(first)!.length;
    blocks.delete(first);
  }
  if (owner) return saveThinking(key, owner, text);
}

export function clearDisplayThinking() { blocks.clear(); size = 0; }

export function displayThinking(key?: string) {
  return key ? blocks.get(key) : undefined;
}

export type TranscriptRow = {id?: string; label:string; content:string};
export function thinkingTranscript(rows: TranscriptRow[], restored = new Map<string,string>()) {
  return rows.map(({id,label,content}) => {
    const block = displayThinking(id) ?? restored.get(id ?? "");
    return [label, ...(block ? ["[Thinking]", block, "[/Thinking]"] : []), content].join("\n");
  }).join("\n\n");
}
