import type { AiIdentity } from "../aiCenter/types";
import type { FieldGuideBundle, FieldGuideLanguage } from "../aiCenter/fieldGuideTypes";
import type { SingleGuideBundle } from "../aiCenter/singleFieldGuideTypes";
import { sha256Text } from "../application/sha256";
import type { AppRepository } from "../storage/repository";
import { createId } from "../storage/repository";
import type { DreamingRunStore } from "../storage/contracts/dreamingRepository";
import { DreamingRuns } from "../storage/dreamingRuns";
import type { DreamingMemoryBases, DreamingMemoryStore, DreamingSettlementPlan, DreamingSettlementResult } from "../storage/dreamingSettlement";
import { DreamingV2Repository, type DreamingV2SettlementRow, type DreamingV2Store } from "../storage/dreamingV2";
import type { DreamingV2MemoryResult, DreamingV2MemoryWrite } from "../storage/dreamingV2Memory";
import type { SingleDreaming053Store, SingleDreamingProgress, SingleDreamingRecord, SingleDreamingScope } from "../storage/repository";
import type { DreamingRun, DreamingSnapshot } from "./run";
import { canonicalDreamingJson, type DreamingV2Run, type DreamingV2Snapshot, type HypothesisScope } from "./v2StorageContract";
import type { DreamingGuideEvidence } from "./preparationContract";

function legacyBundle(bundle: SingleGuideBundle | null, language: FieldGuideLanguage): FieldGuideBundle | null {
  if (!bundle) return null;
  return {
    identityId: bundle.identityId,
    language,
    settings: { ...bundle.settings, language },
    activeVersion: bundle.activeVersion ? { ...bundle.activeVersion, language } : undefined,
    versions: bundle.versions.map(version => ({ ...version, language })),
    activationEvents: bundle.activationEvents.map(event => ({ ...event, language })),
  };
}

/** A compatibility view exists only in memory. It never becomes persisted 053
 * snapshot JSON and therefore cannot recreate the historical PL/EN memory pair. */
export function dreaming053CompatibilitySnapshot(snapshot: Record<string, unknown>): Record<string, unknown> {
  const value = structuredClone(snapshot);
  const language = value.language === "pl" ? "pl" : "en";
  const preparation = value.preparation as { memory?: Record<string, unknown> } | undefined;
  const memory = preparation?.memory;
  if (memory) {
    const fieldGuide = memory.fieldGuide as { versionId?: unknown; sha256?: unknown } | undefined;
    const versionId = fieldGuide?.versionId ?? null;
    const sha256 = fieldGuide?.sha256 ?? null;
    memory.guideBases = { pl: versionId, en: versionId };
    memory.guideHashes = { pl: sha256, en: sha256 };
  }
  value.fieldGuideLanguage = language;
  return value;
}

function progressFromRun(run: DreamingRun | DreamingV2Run): SingleDreamingProgress {
  return {
    phase: run.phase,
    owner: run.owner,
    ownerEpoch: run.ownerEpoch,
    expiresAt: run.expiresAt,
    attempts: structuredClone(run.attempts),
    ...(run.memoryConflict === undefined ? {} : { memoryConflict: structuredClone(run.memoryConflict) }),
    ...("preflightRefusal" in run && run.preflightRefusal !== undefined ? { preflightRefusal: run.preflightRefusal } : {}),
  };
}

async function v1Run(record: SingleDreamingRecord): Promise<DreamingRun> {
  if (record.snapshot.version !== 1) throw Error("Dreaming V1 compatibility received a V2 run.");
  const canonical = record.snapshot.fieldGuideContractVersion === 2;
  const snapshot = (canonical ? dreaming053CompatibilitySnapshot(record.snapshot) : record.snapshot) as unknown as DreamingSnapshot;
  return {
    id: record.id, scope: structuredClone(record.scope), snapshot,
    snapshotSha256: canonical ? await sha256Text(JSON.stringify(snapshot)) : record.snapshotSha256,
    ...(canonical ? { persistedSnapshotSha256: record.snapshotSha256 } : {}), createdAt: record.createdAt,
    revision: record.revision, ownerEpoch: record.progress.ownerEpoch, owner: record.progress.owner,
    expiresAt: record.progress.expiresAt, phase: record.progress.phase,
    attempts: structuredClone(record.progress.attempts) as DreamingRun["attempts"],
    ...(record.progress.memoryConflict === undefined ? {} : { memoryConflict: structuredClone(record.progress.memoryConflict) as DreamingRun["memoryConflict"] }),
  };
}

async function v2Run(record: SingleDreamingRecord, store: SingleDreaming053Store): Promise<DreamingV2Run> {
  if (record.snapshot.version !== 2) throw Error("Dreaming V2 compatibility received a V1 run.");
  const canonical = record.snapshot.fieldGuideContractVersion === 2;
  const snapshot = (canonical ? dreaming053CompatibilitySnapshot(record.snapshot) : record.snapshot) as unknown as DreamingV2Snapshot;
  const scope: HypothesisScope = {
    ...record.scope, modelRoute: String(record.snapshot.modelRoute ?? ""), language: record.snapshot.language as "pl" | "en",
  };
  const memoryV2: DreamingV2Run["memoryV2"] = {};
  for (const stage of ["field_guide", "viewer_notes"] as const) {
    const result = await store.v2MemoryResult(record.scope, record.id, stage);
    if (result) memoryV2[stage] = result as unknown as DreamingV2MemoryResult;
  }
  const history = await store.hypothesisHistory(scope);
  const settlement = history.find(row => row.runId === record.id && !row.stage);
  return {
    id: record.id, scope: record.scope, snapshot,
    snapshotSha256: canonical ? await sha256Text(canonicalDreamingJson(snapshot)) : record.snapshotSha256,
    ...(canonical ? { persistedSnapshotSha256: record.snapshotSha256 } : {}), createdAt: record.createdAt,
    revision: record.revision, ownerEpoch: record.progress.ownerEpoch, owner: record.progress.owner,
    expiresAt: record.progress.expiresAt, phase: record.progress.phase,
    attempts: structuredClone(record.progress.attempts) as DreamingV2Run["attempts"],
    ...(record.progress.memoryConflict === undefined ? {} : { memoryConflict: structuredClone(record.progress.memoryConflict) as DreamingV2Run["memoryConflict"] }),
    ...(record.progress.preflightRefusal === undefined ? {} : { preflightRefusal: record.progress.preflightRefusal as DreamingV2Run["preflightRefusal"] }),
    ...(settlement ? { settlementSha256: settlement.sha256 } : {}),
    ...(Object.keys(memoryV2).length ? { memoryV2 } : {}),
  };
}

class SingleV1RunStore implements DreamingRunStore {
  constructor(private readonly store: SingleDreaming053Store) {}
  commonGuideLanguage(): Promise<"pl" | "en" | null> { return Promise.resolve(null); }
  async listIds(scope: SingleDreamingScope) { return (await this.store.list(scope)).filter(row => row.snapshot.version === 1).map(row => row.id); }
  async get(scope: SingleDreamingScope, id: string) { const row = await this.store.read(scope, id); return row?.snapshot.version === 1 ? v1Run(row) : null; }
  async insert(_run: DreamingRun, _evidence?: DreamingGuideEvidence): Promise<boolean> { throw Error("Contract-2 Dreaming creation must use startSingleDreaming053."); }
  async replace(run: DreamingRun, expectedRevision: number): Promise<boolean> {
    if (run.revision !== expectedRevision + 1) return false;
    const scope = structuredClone(run.scope);
    const prior = await this.store.read(scope, run.id);
    if (!prior || prior.snapshot.version !== 1 || prior.revision !== expectedRevision) return false;
    try {
      if (run.phase === "running" && run.owner && run.ownerEpoch === prior.progress.ownerEpoch + 1) {
        // Includes crash recovery from an expired on-disk `running` lease.
        // SingleDreaming053Store.claim and native triggers are the final
        // authority for expiry, owner epoch and concurrent takeover races.
        const claimed = await this.store.claim(scope, run.id, run.owner, expectedRevision);
        return claimed.revision === run.revision;
      }
      if (prior.progress.phase === "running" && run.phase === "running" && run.owner === prior.progress.owner && run.ownerEpoch === prior.progress.ownerEpoch) {
        const saved = await this.store.commitOwnedProgress(scope, run.id, expectedRevision, run.owner!, run.ownerEpoch, progressFromRun(run));
        return saved.revision === run.revision;
      }
      if (prior.progress.phase === "running" && run.phase === "paused" && prior.progress.owner && run.owner === null) {
        const saved = await this.store.pause(scope, run.id, expectedRevision, prior.progress.owner, prior.progress.ownerEpoch);
        return saved.revision === run.revision;
      }
      if (run.phase === "cancelled" && prior.progress.phase !== "running") {
        const saved = await this.store.cancel(scope, run.id, expectedRevision);
        return saved.revision === run.revision;
      }
    } catch (error) {
      if (error instanceof Error && /STALE_DREAMING_REVISION|changed/i.test(error.message)) return false;
      throw error;
    }
    throw Error("Unsupported Dreaming V1 compatibility transition.");
  }
}

class SingleV1MemoryStore implements DreamingMemoryStore {
  constructor(private readonly store: SingleDreaming053Store) {}
  async result(scope: SingleDreamingScope, id: string, stage: "field_guide" | "viewer_notes"): Promise<DreamingSettlementResult | null> {
    const row = await this.store.memorySettlement(scope, id, stage);
    return row ? { status: row.status as DreamingSettlementResult["status"], versionId: row.versionId } : null;
  }
  bases(run: DreamingRun): Promise<DreamingMemoryBases> { return this.store.memoryBases(run.scope, run.id); }
  async settle(run: DreamingRun, plan: DreamingSettlementPlan): Promise<DreamingSettlementResult> {
    if (!run.owner || run.phase !== "running") throw Error("Dreaming settlement requires a live lease.");
    const versionId = plan.content === null ? null : createId("dreaming_memory");
    const result = await this.store.settleMemory(run.scope, run.id, run.revision, run.owner, run.ownerEpoch, plan.stage, plan as unknown as Record<string,unknown>, versionId);
    return { status: result.status as DreamingSettlementResult["status"], versionId: result.versionId };
  }
}

class SingleV2Store implements DreamingV2Store {
  constructor(private readonly base: AppRepository, private readonly store: SingleDreaming053Store) {}
  async authorize(scope: HypothesisScope): Promise<boolean> {
    const [profile, identities] = await Promise.all([
      this.base.listProfiles().then(rows => rows.find(item => item.id === scope.profileId)), this.base.listAiIdentities(scope.profileId),
    ]);
    const viewer = identities.find(item => item.id === scope.viewerId);
    return !!profile && !profile.archivedAt && !!viewer && viewer.role === "viewer" && viewer.routeStatus === "available"
      && viewer.modelRoute === scope.modelRoute && (scope.language === "pl" || scope.language === "en");
  }
  async listIds(scope: HypothesisScope) { return (await this.store.list(scope)).filter(row => row.snapshot.version === 2
    && row.snapshot.modelRoute === scope.modelRoute && row.snapshot.language === scope.language).map(row => row.id); }
  async get(scope: HypothesisScope, id: string) {
    const row = await this.store.read(scope, id);
    return row?.snapshot.version === 2 && row.snapshot.modelRoute === scope.modelRoute && row.snapshot.language === scope.language
      ? v2Run(row, this.store) : null;
  }
  history(scope: HypothesisScope): Promise<DreamingV2SettlementRow[]> { return this.store.hypothesisHistory(scope); }
  async insert(_run: DreamingV2Run, _evidence?: DreamingGuideEvidence): Promise<boolean> { throw Error("Contract-2 Dreaming creation must use startSingleDreaming053."); }
  async replace(run: DreamingV2Run, previous: DreamingV2Run): Promise<boolean> {
    if (run.revision !== previous.revision + 1) return false;
    const scope = structuredClone(previous.scope);
    const raw = await this.store.read(scope, run.id);
    if (!raw || raw.snapshot.version !== 2 || raw.revision !== previous.revision) return false;
    try {
      if (run.phase === "running" && run.owner && run.ownerEpoch === raw.progress.ownerEpoch + 1) {
        // V2 uses the same native expiry/CAS authority as V1; this permits a
        // new epoch after process death without taking over a live lease.
        const claimed = await this.store.claim(scope, run.id, run.owner, previous.revision);
        return claimed.revision === run.revision;
      }
      if (raw.progress.phase === "running" && run.phase === "running" && run.owner === raw.progress.owner && run.ownerEpoch === raw.progress.ownerEpoch) {
        const saved = await this.store.commitOwnedProgress(scope, run.id, previous.revision, run.owner!, run.ownerEpoch, progressFromRun(run));
        return saved.revision === run.revision;
      }
      if (raw.progress.phase === "running" && run.phase === "paused" && raw.progress.owner && run.owner === null) {
        const saved = await this.store.pause(scope, run.id, previous.revision, raw.progress.owner, raw.progress.ownerEpoch, run.preflightRefusal);
        return saved.revision === run.revision;
      }
      if (run.phase === "cancelled" && raw.progress.phase !== "running") {
        const saved = await this.store.cancel(scope, run.id, previous.revision);
        return saved.revision === run.revision;
      }
    } catch (error) {
      if (error instanceof Error && /STALE_DREAMING_REVISION|changed/i.test(error.message)) return false;
      throw error;
    }
    throw Error("Unsupported Dreaming V2 compatibility transition.");
  }
  async settle(run: DreamingV2Run, row: DreamingV2SettlementRow): Promise<boolean> {
    if (!run.owner || run.phase !== "running") throw Error("Dreaming V2 settlement requires a live lease.");
    await this.store.settleV2Analysis({ ...run.scope, modelRoute: run.snapshot.modelRoute, language: run.snapshot.language }, run.id,
      run.revision, run.owner, run.ownerEpoch, row);
    return true;
  }
  async settleMemory(run: DreamingV2Run, write: DreamingV2MemoryWrite): Promise<DreamingV2MemoryResult> {
    if (!run.owner || run.phase !== "running") throw Error("Dreaming V2 document settlement requires a live lease.");
    const plan = { ...structuredClone(write), v2: 1 } as unknown as Record<string, unknown>;
    const requested = createId("dreaming_memory");
    await this.store.settleMemory(run.scope, run.id, run.revision, run.owner, run.ownerEpoch, write.stage, plan, requested);
    const result = await this.store.v2MemoryResult(run.scope, run.id, write.stage);
    if (!result) throw Error("Dreaming V2 document settlement did not commit.");
    return result as unknown as DreamingV2MemoryResult;
  }
}

/** Build a compatibility repository for the already-audited mature V1/V2
 * protocol engines. All persistent Dreaming mutations still go through the
 * contract-2 fixed-operation store. Legacy Field Guide methods are read-only
 * projections of the one canonical document and can never publish PL/EN rows. */
export async function singleDreaming053ExecutionRepository(base: AppRepository, legacy?: {
  store: SingleDreaming053Store;
  scope: SingleDreamingScope;
  counterpartLanguage: FieldGuideLanguage;
  counterpart: FieldGuideBundle | null;
}): Promise<AppRepository> {
  if (!base.singleDreaming053 || !base.singleFieldGuide || await base.getFieldGuideStorageContractVersion?.() !== 2)
    throw Error("Dreaming 053 execution requires a workflow-owned contract-2 repository.");
  const store = legacy?.store ?? base.singleDreaming053;
  const dreaming = new DreamingRuns(new SingleV1RunStore(store), Date.now, new SingleV1MemoryStore(store));
  const dreamingV2 = new DreamingV2Repository(new SingleV2Store(base, store));
  return new Proxy(base, {
    get(target, property) {
      if (property === "dreaming") return dreaming;
      if (property === "dreamingV2") return dreamingV2;
      if (property === "getFieldGuideStorageContractVersion") return async () => 1 as const;
      if (property === "getExistingFieldGuideBundle" || property === "getFieldGuideBundle") return async (viewerId: string, language: FieldGuideLanguage) => {
        if (legacy && viewerId === legacy.scope.viewerId && language === legacy.counterpartLanguage) return legacy.counterpart;
        const bundle = await base.singleFieldGuide!.getExistingFieldGuideBundle(viewerId);
        return legacyBundle(bundle, language);
      };
      if (property === "listFieldGuideVersions") return async (viewerId: string, language: FieldGuideLanguage) => {
        const bundle = await base.singleFieldGuide!.getExistingFieldGuideBundle(viewerId);
        return (bundle?.versions ?? []).map(version => ({ ...version, language }));
      };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as AppRepository;
}

export async function requireSingleDreamingViewer(base: AppRepository, profileId: string, viewerId: string): Promise<AiIdentity> {
  const identity = (await base.listAiIdentities(profileId)).find(item => item.id === viewerId);
  if (!identity || identity.role !== "viewer" || identity.routeStatus !== "available") throw Error("Dreaming Viewer route is unavailable.");
  return identity;
}
