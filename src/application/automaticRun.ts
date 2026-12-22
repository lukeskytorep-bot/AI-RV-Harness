// One scope per outer automatic action. Child request signals may be replaced
// by workflow ownership, streaming guards, leases and retries.
type Idle = () => Promise<void>;
type Run = { closed: boolean; endpoints: Set<string> };
const scopes = new WeakMap<AbortSignal, Run>();
const active = new Map<string, { runs: Set<Run>; idle: Idle }>();
const closing = new Map<string, Promise<void>>();

export function inheritAutomaticRun(signal: AbortSignal, ...parents: (AbortSignal | undefined)[]) {
  for (const parent of parents) {
    const run = parent && scopes.get(parent);
    if (run) { scopes.set(signal, run); return; }
  }
}

export function beginAutomaticRun(signal: AbortSignal) {
  const run: Run = { closed: false, endpoints: new Set() };
  scopes.set(signal, run);
  // Close after the loop unwinds, including STOP. A cancelled request's signal
  // must never cancel the independent best-effort notification.
  return () => {
    if (run.closed) return;
    run.closed = true;
    for (const key of run.endpoints) {
      const entry = active.get(key);
      if (!entry || !entry.runs.delete(run) || entry.runs.size) continue;
      active.delete(key);
      const pending = Promise.resolve().then(entry.idle).catch(() => undefined)
        .finally(() => { closing.delete(key); });
      closing.set(key, pending);
    }
    run.endpoints.clear();
  };
}

export async function registerAutomaticEndpoint(signal: AbortSignal | undefined, base: string, idle: Idle) {
  const run = signal && scopes.get(signal);
  if (!run || !signal || run.closed || signal.aborted) return false;
  const key = new URL(base.trim()).href.replace(/\/+$/, "");
  // A quick restart cannot overtake the preceding idle POST.
  while (closing.has(key)) await closing.get(key);
  if (run.closed || signal.aborted) return false;
  const entry = active.get(key) ?? { runs: new Set<Run>(), idle };
  entry.runs.add(run);
  entry.idle = idle;
  active.set(key, entry);
  run.endpoints.add(key);
  return true;
}
