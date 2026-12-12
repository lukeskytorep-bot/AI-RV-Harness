import { DREAMING_HYPOTHESES_PREFIX } from "./dreamingHypothesisKeys";
import { DREAMING_RUN_PREFIX } from "./dreamingRunStore";

const KEY = "rvh.dev.atomic_memory.v1";

function managed(key: string) {
  return key.startsWith(DREAMING_RUN_PREFIX) || key.startsWith(DREAMING_HYPOTHESES_PREFIX) || /^rvh\.dev\.(?:ai_note_|field_guide_)/.test(key);
}

type Records = Record<string, string | null>;

function read(storage: Storage): Records {
  const values: unknown = JSON.parse(storage.getItem(KEY) ?? "{}");
  if (!values || typeof values !== "object" || Array.isArray(values)
    || Object.entries(values).some(([key, value]) => !managed(key) || (typeof value !== "string" && value !== null))) {
    throw new Error("Invalid atomic browser memory.");
  }
  return values as Records;
}

export class AtomicDreamingMemoryStorage {
  constructor(private readonly base: Storage) {}

  private publish(records: Records): void {
    this.base.setItem(KEY, JSON.stringify(records));
    // Legacy values are fallbacks only. Remove their copies after publication.
    for (const key of Object.keys(records)) {
      if (this.base.getItem(key) !== null) this.base.removeItem(key);
    }
  }

  private view(staged?: Records) {
    const base = this.base;
    const records = () => staged ?? read(base);
    const keys = () => [...new Set([...Array.from({ length: base.length }, (_, i) => base.key(i)), ...Object.keys(records())])]
      .filter((key): key is string => key !== null && key !== KEY && records()[key] !== null);
    const update = (key: string, value: string | null) => {
      if (!managed(key)) {
        if (staged) throw new Error("Unexpected key in memory transaction.");
        if (value === null) base.removeItem(key);
        else base.setItem(key, value);
        return;
      }
      const next = records();
      next[key] = value;
      if (!staged) this.publish(next);
    };
    const view: Storage & { removeDreamingKeys: (keys: readonly string[]) => void } = {
      get length() { return keys().length; },
      key: (index) => keys()[index] ?? null,
      getItem: (key) => {
        const current = records();
        return Object.hasOwn(current, key) ? current[key] : base.getItem(key);
      },
      setItem: (key, value) => update(key, value),
      removeItem: (key) => update(key, null),
      removeDreamingKeys: keysToRemove => {
        if (keysToRemove.length === 0) return;
        const next = records();
        for (const key of keysToRemove) {
          if (!managed(key)) throw new Error("Unexpected key in Dreaming purge.");
          next[key] = null;
        }
        if (!staged) this.publish(next);
      },
      clear: () => { throw new Error("Use the existing profile deletion workflow."); },
    };
    return new Proxy(view, {
      ownKeys: () => Object.keys(base),
      getOwnPropertyDescriptor: () => ({ configurable: true, enumerable: true }),
    });
  }

  /** Finish an interrupted post-publication Field Guide migration cleanup.
   * Caller must hold the existing browser memory write lock. Does not republish
   * data, touch Viewer Notes, or remove values not covered by the envelope. */
  finishFieldGuideMigrationCleanup(): void {
    const records = read(this.base);
    if (records["rvh.dev.field_guide_format"] !== "2") throw new Error("Single Field Guide format is not durably published.");
    for (const key of Object.keys(records)) {
      if (key.startsWith("rvh.dev.field_guide_") && this.base.getItem(key) !== null) this.base.removeItem(key);
    }
  }

  /** Capture all managed keys from one publication, with the legacy fallback. */
  snapshot(): ReadonlyMap<string, string> {
    const records = read(this.base);
    const values = new Map<string, string>();
    for (let index = 0; index < this.base.length; index++) {
      const key = this.base.key(index);
      if (key === null || !managed(key) || Object.hasOwn(records, key)) continue;
      const value = this.base.getItem(key);
      if (value !== null) values.set(key, value);
    }
    for (const [key, value] of Object.entries(records)) {
      if (value !== null) values.set(key, value);
    }
    return values;
  }

  get storage() {
    return this.view();
  }

  /** Call while holding the browser memory write lock. One setItem publishes the batch. */
  async transaction<T>(change: (storage: Storage) => Promise<T>): Promise<T> {
    const staged = read(this.base);
    const result = await change(this.view(staged));
    this.publish(staged);
    return result;
  }
}
