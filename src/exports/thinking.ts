import { displayThinking } from "../providers/displayThinking";
import { hasSavedThinking, loadThinking } from "../providers/thinkingHistory";

export type ThinkingRef = {svg?:boolean; id?: string; label: string};
export function availableThinking(rows: ThinkingRef[]) {
  return rows.some(({id}) => displayThinking(id) || hasSavedThinking(id));
}

// Resolve only IDs selected by the same visibility rules as the document.
export async function thinkingAppendix(rows: ThinkingRef[], pl: boolean) {
  const sections: string[] = [];
  const seen = new Set<string>();
  for (const {id,label} of rows) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const text = displayThinking(id) ?? (hasSavedThinking(id) ? await loadThinking(id) : undefined);
    if (!text) continue;
    const fence = "`".repeat((text.match(/`+/g) ?? []).reduce((n,m)=>Math.max(n,m.length+1),3));
    sections.push("### " + label.replace(/[\r\n]/g," ") + "\n\n" + fence + "text\n" + text + "\n" + fence);
  }
  if (!sections.length) throw new Error(pl ? "Brak dostępnych bloków Thinking." : "No Thinking blocks available.");
  const note = pl ? "Tylko dostępne bloki. Nie każda odpowiedź musi mieć zapisany blok." :
    "Available blocks only. Some responses may have no recorded block.";
  return "\n\n## Thinking (" + sections.length + "/" + seen.size + ")\n\n" + note + "\n\n" + sections.join("\n\n") + "\n";
}
