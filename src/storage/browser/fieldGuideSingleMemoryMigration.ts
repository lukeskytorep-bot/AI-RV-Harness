import { planFieldGuideSingleMemory, verifyFieldGuideMigrationHashes, type FieldGuideMigrationInput } from "../../aiCenter/fieldGuideMigrationSelection";
import type { FieldGuideSettings, FieldGuideVersion, FieldGuideActivationEvent } from "../../aiCenter/fieldGuideTypes";
import type { AtomicDreamingMemoryStorage } from "./dreamingMemoryStorage";
import { withBrowserDreamingWrites, DREAMING_GUIDE_PREFIX } from "./dreamingRunStore";

// Candidate FG-2. Do not invoke from the old BrowserRepository: its readers/writers
// still require the language-keyed format. Activation must be coordinated with FG-3/4.
export const FIELD_GUIDE_FORMAT_KEY = "rvh.dev.field_guide_format";
export const FIELD_GUIDE_SETTINGS_KEY = "rvh.dev.field_guide_settings";
export const FIELD_GUIDE_VERSIONS_KEY = "rvh.dev.field_guide_versions";
export const FIELD_GUIDE_EVENTS_KEY = "rvh.dev.field_guide_activation_events";
export const FIELD_GUIDE_LEGACY_SETTINGS_KEY = "rvh.dev.field_guide_legacy_settings";
export const FIELD_GUIDE_LEGACY_PINS_KEY = "rvh.dev.field_guide_legacy_dreaming_pins";
const IDENTITIES = "rvh.dev.ai_identities";
const BASELINES = "rvh.dev.field_guide_legacy_baselines";
export const FIELD_GUIDE_FORMAT = "2";
const FORMAT = FIELD_GUIDE_FORMAT;
const NEW_KEYS = [FIELD_GUIDE_LEGACY_SETTINGS_KEY, FIELD_GUIDE_LEGACY_PINS_KEY];
type LegacyBaseline = { id: string; profileId: string; resolutionStatus: string; resolvedAiIdentityId?: string; resolvedLanguage?: string; resolvedVersionId?: string };
export type { SingleGuideSettings, SingleGuideVersion, SingleGuideActivation } from "../../aiCenter/singleFieldGuideTypes";
import type { SingleGuideSettings, SingleGuideVersion, SingleGuideActivation } from "../../aiCenter/singleFieldGuideTypes";
const fail = (why: string): never => { throw new Error(`FIELD_GUIDE_MIGRATION_INVALID: ${why}`); };
export function readGuideArray<T>(raw: string | null, key: string): T[] {
  if (raw === null) return [];
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value) || value.some(x => !x || typeof x !== "object" || Array.isArray(x))) return fail(`invalid array: ${key}`);
  return value as T[];
}
function snapshot(storage: Storage) {
  const keys = [IDENTITIES, FIELD_GUIDE_SETTINGS_KEY, FIELD_GUIDE_VERSIONS_KEY, FIELD_GUIDE_EVENTS_KEY, BASELINES, FIELD_GUIDE_FORMAT_KEY, ...NEW_KEYS];
  for (let i=0; i<storage.length; i++) {
    const k=storage.key(i); if(k?.startsWith(DREAMING_GUIDE_PREFIX)) keys.push(k);
  }
  return new Map([...new Set(keys)].sort().map(key=>[key, storage.getItem(key)]));
}
function unchanged(a: ReadonlyMap<string,string|null>, b: ReadonlyMap<string,string|null>) {
  return a.size===b.size && [...a].every(([key,value])=>b.has(key)&&b.get(key)===value);
}
function legacyReferences(input: FieldGuideMigrationInput, rows: LegacyBaseline[]) {
  const versions = new Map(input.versions.map(v=>[v.id,v]));
  const identities = new Map(input.identities.map(i=>[i.id,i as typeof i & {profileId?:string}]));
  const ids = new Set<string>(); const profiles = new Set<string>();
  for (const b of rows) {
    if (!b.id || !b.profileId || ids.has(b.id) || profiles.has(b.profileId) || !["unresolved","resolved","factory-equivalent"].includes(b.resolutionStatus)) fail("invalid legacy baseline");
    ids.add(b.id); profiles.add(b.profileId);
    // SQLite deletion may detach references. Any surviving reference must agree.
    if (b.resolvedVersionId != null) {
      const v=versions.get(b.resolvedVersionId); const i=identities.get(b.resolvedAiIdentityId??"");
      if (!v || !i || i.profileId!==b.profileId || i.role!=="viewer" || v.aiIdentityId!==i.id || v.language!==b.resolvedLanguage || b.resolutionStatus!=="resolved") fail("invalid legacy baseline reference");
    }
  }
}

/** Publishes the complete new format with one atomic memory setItem under the existing cross-tab write lock.
 * Old callers MUST be disabled before this function can be wired. Legacy pins move to proof only.
 * A failure in legacy-copy cleanup *after* publication can be retried: the format marker is authoritative.
 */
export async function migrateBrowserFieldGuideSingleMemory(atomic: AtomicDreamingMemoryStorage, locks: LockManager | undefined = globalThis.navigator?.locks): Promise<"migrated"|"already-migrated"> {
  if (!locks) return fail("exclusive browser memory lock required for migration");
  return withBrowserDreamingWrites(async()=>{
    const current=atomic.storage;
    if (current.getItem(FIELD_GUIDE_FORMAT_KEY)===FORMAT) {
      assertSingleFormat(current);
      atomic.finishFieldGuideMigrationCleanup();
      return "already-migrated";
    }
    if (current.getItem(FIELD_GUIDE_FORMAT_KEY)!==null || NEW_KEYS.some(k=>current.getItem(k)!==null)) return fail("unknown or incomplete memory format");
    const before=snapshot(current);
    const input: FieldGuideMigrationInput={
      identities: readGuideArray(before.get(IDENTITIES)??null,IDENTITIES), settings: readGuideArray(before.get(FIELD_GUIDE_SETTINGS_KEY)??null,FIELD_GUIDE_SETTINGS_KEY),
      versions: readGuideArray(before.get(FIELD_GUIDE_VERSIONS_KEY)??null,FIELD_GUIDE_VERSIONS_KEY), activationEvents: readGuideArray(before.get(FIELD_GUIDE_EVENTS_KEY)??null,FIELD_GUIDE_EVENTS_KEY),
    };
    legacyReferences(input,readGuideArray(before.get(BASELINES)??null,BASELINES));
    const decisions=planFieldGuideSingleMemory(input);
    await verifyFieldGuideMigrationHashes(input.versions);
    const byLine=new Map(decisions.map(d=>[JSON.stringify([d.aiIdentityId,d.language]),d]));
    const decisionFor=(id:string,language:string)=>byLine.get(JSON.stringify([id,language]))??fail("missing decision");
    const settings=input.settings.filter(s=>decisionFor(s.aiIdentityId,s.language).selected).map(({language,...s})=>s);
    const versions=input.versions.map(({language,...v})=>({...v,legacyLanguage:language,isArchived:!decisionFor(v.aiIdentityId,language).selected}));
    const events=input.activationEvents.map(({language,...e})=>({...e,legacyLanguage:language,isArchived:!decisionFor(e.aiIdentityId,language).selected}));
    const oldSettings=input.settings.map(s=>({settings:s,decision:decisionFor(s.aiIdentityId,s.language)}));
    const pins=[...before].filter(([key,value])=>key.startsWith(DREAMING_GUIDE_PREFIX)&&value!==null).map(([key,value])=>({key,value}));
    // Recheck the live input after asynchronous SHA verification; no await occurs from
    // this check until the callback has staged every write. Lock covers publication.
    return atomic.transaction(async staged=>{
      if (!unchanged(before,snapshot(staged))) return fail("legacy data changed while preparing migration");
      staged.setItem(FIELD_GUIDE_SETTINGS_KEY,JSON.stringify(settings));
      staged.setItem(FIELD_GUIDE_VERSIONS_KEY,JSON.stringify(versions));
      staged.setItem(FIELD_GUIDE_EVENTS_KEY,JSON.stringify(events));
      staged.setItem(FIELD_GUIDE_LEGACY_SETTINGS_KEY,JSON.stringify(oldSettings));
      staged.setItem(FIELD_GUIDE_LEGACY_PINS_KEY,JSON.stringify(pins));
      for (const {key} of pins) staged.removeItem(key);
      staged.setItem(FIELD_GUIDE_FORMAT_KEY,FORMAT);
      return "migrated" as const;
    });
  },locks);
}

type Reader = Pick<Storage,"getItem">;
export function assertSingleFormat(storage: Reader) {
  if(storage.getItem(FIELD_GUIDE_FORMAT_KEY)!==FORMAT) return fail("single memory not migrated");
  for(const key of [FIELD_GUIDE_SETTINGS_KEY,FIELD_GUIDE_VERSIONS_KEY,FIELD_GUIDE_EVENTS_KEY,...NEW_KEYS]) {
    const raw=storage.getItem(key); if(raw===null) return fail("incomplete single memory format");
    readGuideArray(raw,key);
  }
}
/** Read-only new-format API. No language argument, no initialization and no archive in active history. */
export function readSingleFieldGuideBundle(storage: Reader, aiIdentityId: string) {
  assertSingleFormat(storage);
  const settings=readGuideArray<SingleGuideSettings>(storage.getItem(FIELD_GUIDE_SETTINGS_KEY),FIELD_GUIDE_SETTINGS_KEY).find(s=>s.aiIdentityId===aiIdentityId);
  if (!settings) return null;
  const versions=readGuideArray<SingleGuideVersion>(storage.getItem(FIELD_GUIDE_VERSIONS_KEY),FIELD_GUIDE_VERSIONS_KEY).filter(v=>v.aiIdentityId===aiIdentityId&&!v.isArchived).sort((a,b)=>b.versionNumber-a.versionNumber).map(({legacyLanguage,isArchived,...v})=>({...v,activationStatus:v.id===settings.activeVersionId?"active" as const:"historical" as const}));
  const activationEvents=readGuideArray<SingleGuideActivation>(storage.getItem(FIELD_GUIDE_EVENTS_KEY),FIELD_GUIDE_EVENTS_KEY).filter(e=>e.aiIdentityId===aiIdentityId&&!e.isArchived).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).map(({legacyLanguage,isArchived,...e})=>e);
  const activeVersion=versions.find(v=>v.id===settings.activeVersionId);
  if(settings.activeVersionId!=null&&!activeVersion) return fail("missing canonical active version");
  return {identityId:aiIdentityId,settings,versions,activationEvents,activeVersion};
}
/** Historic references resolve by exact version ID with owner validation, including archive. */
export function readSingleFieldGuideHistoricalVersion(storage: Reader, aiIdentityId: string, versionId:string):SingleGuideVersion|null {
  assertSingleFormat(storage);
  return readGuideArray<SingleGuideVersion>(storage.getItem(FIELD_GUIDE_VERSIONS_KEY),FIELD_GUIDE_VERSIONS_KEY).find(v=>v.aiIdentityId===aiIdentityId&&v.id===versionId)??null;
}
