export interface ThinkingHistory {
  setRetention?(id:string,value:boolean): Promise<void>;
  retention?(id:string): Promise<boolean>;
  list(): Promise<string[]>;
  read(id:string): Promise<string | undefined>;
  save(id:string, owner:string, text:string, connection:string): Promise<boolean | void>;
}

let storage: ThinkingHistory | undefined;

let revision = 0;
const listeners = new Set<()=>void>();
export const thinkingVersion = () => revision;
export function observeThinking(listener:()=>void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function changed() { revision++; listeners.forEach(fn=>fn()); }

export async function refreshThinkingIndex(current: ThinkingHistory) {
  const start = revision;
  const keys = await current.list();
  if (current !== storage || start !== revision) return;
  if (saved.size !== keys.length || keys.some(key=>!saved.has(key))) {
    saved = new Set(keys);
    changed();
  }
}
let saved = new Set<string>();
const failed = new Set<string>();

export async function connectThinkingHistory(next?: ThinkingHistory) {
  storage = next;
  saved = new Set();
  failed.clear();

  if (!next) return;
  const keys = await next.list().catch(() => { console.warn("Thinking history index unavailable"); return []; });
  if (storage === next) saved = new Set(keys);
}


export function hasSavedThinking(id?:string) { return !!id && saved.has(id); }
export function failedThinking(id?:string) { return !!id && failed.has(id); }
export async function loadThinking(id:string) {
  if (saved.has(id)) return storage?.read(id);
}

export async function saveThinking(id:string, owner:string, text:string, connection:string) {
  if (!connection || !storage || !text || !owner) return;
  const current = storage;
  try {
    const written = await current.save(id,owner,text,connection);
    if (written === false) return;
    if (storage === current) {
      saved.add(id);
      failed.delete(id);
      changed();
    }
  } catch {
    // A display-only write must never retry a completed model request.
    if (storage === current) failed.add(id);
  }
}
