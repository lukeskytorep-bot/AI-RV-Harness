import { saveThinking } from "./thinkingHistory";
// Display only. Never read continuation records or mutate provider messages.
const blocks = new Map<string, string>();
let size = 0;
const limit = 8 * 1024 * 1024;

export function rememberThinking(key: string, provider: string, response: {content:string; reasoningContent?:string; reasoningDetails?:unknown[]}, owner?:string, connection?:string) {
  const text = response.reasoningContent?.trim() ? response.reasoningContent :
    provider === "openrouter" ? response.reasoningDetails?.flatMap(item=>{
      if (!item || typeof item !== "object") return [];
      const part = item as Record<string,unknown>;
      if (part.type === "reasoning.text" && typeof part.text === "string") return [part.text];
      if (part.type === "reasoning.summary" && typeof part.summary === "string") return [part.summary];
      return [];
    }).join("\n") : undefined;
  if ((provider !== "custom_openai" && provider !== "openrouter") || !text?.trim() || !response.content.trim() || text.length > limit) return;
  size -= blocks.get(key)?.length ?? 0;
  blocks.delete(key);
  blocks.set(key, text);
  size += text.length;
  while (size > limit || blocks.size > 256) {
    const first = blocks.keys().next().value!;
    size -= blocks.get(first)!.length;
    blocks.delete(first);
  }
  if (owner && connection) return saveThinking(key, owner, text, connection);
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
