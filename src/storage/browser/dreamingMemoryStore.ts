import { sha256Text } from "../../application/sha256";
import type { ViewerNoteActivationEvent, ViewerNoteReflectionRun, ViewerNoteSettings, ViewerNoteSourceSnapshot, ViewerNoteVersion } from "../../aiCenter/types";
import type { DreamingRun, DreamingScope } from "../../dreaming/run";
import { dreamingGuideLanguage, type DreamingMemoryBases, type DreamingMemoryStage, type DreamingMemoryStore, type DreamingSettlementPlan, type DreamingSettlementResult } from "../dreamingSettlement";
import { createId, nowIso } from "../repository";
import { BrowserAiCenterRepository } from "./aiCenterRepository";
import { BrowserFieldGuideRepository } from "./fieldGuideRepository";
import { BrowserDreamingRunStore, dreamingRunStorageKey, withBrowserDreamingWrites } from "./dreamingRunStore";
import type { AtomicDreamingMemoryStorage } from "./dreamingMemoryStorage";

const NOTES_SETTINGS = "rvh.dev.ai_note_settings";
const NOTES_VERSIONS = "rvh.dev.ai_note_versions";
const NOTES_RUNS = "rvh.dev.ai_note_reflection_runs";
const NOTES_ACTIVATIONS = "rvh.dev.ai_note_activation_events";

function collection<T>(storage: Storage, key: string): T[] {
  return JSON.parse(storage.getItem(key) ?? "[]") as T[];
}

function add<T>(storage: Storage, key: string, value: T): void {
  storage.setItem(key, JSON.stringify([value, ...collection(storage, key)]));
}

export class BrowserDreamingMemoryStore implements DreamingMemoryStore {
  constructor(
    private readonly atomic: AtomicDreamingMemoryStorage,
    private readonly runs: BrowserDreamingRunStore,
    private readonly canExecute: (run: DreamingRun) => boolean,
  ) {}

  async result(scope: DreamingScope, id: string, stage: DreamingMemoryStage): Promise<DreamingSettlementResult | null> {
    return (await this.runs.get(scope, id))?.memorySettlements?.[stage] ?? null;
  }

  private async readBases(run: DreamingRun, storage: Storage) {
    const guide = await new BrowserFieldGuideRepository({ storage }).getExistingFieldGuideBundle(run.scope.viewerId, dreamingGuideLanguage(run));
    const notes = await new BrowserAiCenterRepository({ storage }).getExistingViewerNoteBundle(run.scope.viewerId);
    return {
      activeGuide: guide?.activeVersion, activeNotes: notes?.activeVersion,
      guideId: guide?.settings.activeVersionId ?? null, notesId: notes?.settings.activeVersionId ?? null,
      guideCapacity: guide?.settings.capacityTokens ?? 2048, notesCapacity: notes?.settings.capacityTokens ?? 1024,
    };
  }

  async bases(run: DreamingRun): Promise<DreamingMemoryBases> {
    return this.readBases(run, this.atomic.storage);
  }

  async settle(run: DreamingRun, plan: DreamingSettlementPlan): Promise<DreamingSettlementResult> {
    if (!globalThis.navigator?.locks) throw new Error("Dreaming requires cross-tab storage locking.");
    return withBrowserDreamingWrites(async () => {
      const current = await this.runs.getForWrite(run.scope, run.id);
      const committed = current?.memorySettlements?.[plan.stage];
      if (committed) return committed;
      if (!current || current.revision !== run.revision || !this.canExecute(current)
        || current.phase !== "running" || current.owner !== run.owner
        || current.ownerEpoch !== run.ownerEpoch || current.expiresAt <= Date.now()) {
        throw new Error("Dreaming settlement lost execution scope or receipt.");
      }
      return this.atomic.transaction(async storage => {
        const bases = await this.readBases(current, storage);
        const guide = plan.stage === "field_guide";
        const capacity = guide ? bases.guideCapacity : bases.notesCapacity;
        const stale = bases.guideId !== plan.expectedGuideId || (!guide && bases.notesId !== plan.expectedNotesId)
          || capacity !== plan.capacity;
        const active = guide ? bases.activeGuide : bases.activeNotes;
        const identical = plan.content !== null && active?.contentSha256 === plan.contentSha256
          && active.content === plan.content;
        let result: DreamingSettlementResult;
        if (stale) result = { status: "conflict", versionId: null };
        else if (plan.content === null || identical) result = { status: plan.mode === "preserve_exhausted" ? "preserved" : "no_change", versionId: guide ? bases.guideId : bases.notesId };
        else result = { status: "updated", versionId: await activateBrowserDreamingDocument(storage, current, plan, plan.content, plan.contentSha256!) };
        const next = { ...current, revision: current.revision + 1,
          memorySettlements: { ...current.memorySettlements, [plan.stage]: result } };
        const integrity = await sha256Text(JSON.stringify(next));
        if (current.expiresAt <= Date.now() || !this.canExecute(current)) throw new Error("Dreaming settlement lost execution scope.");
        storage.setItem(dreamingRunStorageKey(run.id), JSON.stringify({ ...next, integrity }));
        return result;
      });
    });
  }

}

export async function activateBrowserDreamingDocument(storage: Storage, run: Pick<DreamingRun, "scope" | "id" | "snapshotSha256"> & { snapshot: Pick<DreamingRun["snapshot"], "language" | "fieldGuideLanguage" | "modelRoute"> }, plan: Pick<DreamingSettlementPlan, "stage" | "contractSha256" | "responseSha256" | "expectedGuideId" | "expectedNotesId" | "estimatedTokens" | "changeSummary" | "slot" | "capacity">, content: string, contentSha256: string): Promise<string> {
  const dreamingSource = {
    dreamingRunId: run.id, dreamingSnapshotSha256: run.snapshotSha256,
    dreamingRequestSha256: plan.contractSha256, dreamingResponseSha256: plan.responseSha256 ?? undefined,
  };
  if (plan.stage === "field_guide") {
    const version = await new BrowserFieldGuideRepository({ storage }).createFieldGuideVersion({
      aiIdentityId: run.scope.viewerId, language: run.snapshot.fieldGuideLanguage ?? run.snapshot.language, content, contentSha256,
      estimatedTokens: plan.estimatedTokens, previousVersionId: plan.expectedGuideId ?? undefined,
      activationSource: "dreaming",
      sourceSnapshot: { schemaVersion: 1, sourceKind: "dreaming", profileId: run.scope.profileId, ...dreamingSource, capturedAt: nowIso(), changeSummary: plan.changeSummary },
    });
    return version.id;
  }

  const aiIdentityId = run.scope.viewerId;
  const createdAt = nowIso();
  const id = createId("dreaming_memory");
  const versions = collection<ViewerNoteVersion>(storage, NOTES_VERSIONS).filter(version => version.aiIdentityId === aiIdentityId);
  const base = versions.find(version => version.id === plan.expectedNotesId);
  const sourceSnapshot: ViewerNoteSourceSnapshot = {
    schemaVersion: 1, sourceKind: "dreaming", ...dreamingSource, profileId: run.scope.profileId,
    capturedAt: createdAt, sessionId: "", sessionCode: "", workspaceId: "",
    protocolId: "dreaming", protocolVersion: "", sessionRunType: "dreaming",
  };
  const provenance: ViewerNoteReflectionRun = {
    id, aiIdentityId, sourceSnapshot, noteType: "viewer_self_notes", baseVersionId: base?.id,
    baseContentSha256: base?.contentSha256, reflectionPacketSha256: plan.contractSha256,
    packetJson: "{}", attemptCount: plan.slot + 1, rawFinalResponseSha256: plan.responseSha256 ?? undefined,
    changeSummary: plan.changeSummary, status: "UPDATE", createdAt, completedAt: createdAt,
  };
  const version: ViewerNoteVersion = {
    id, aiIdentityId, versionNumber: Math.max(0, ...versions.map(version => version.versionNumber)) + 1,
    content, contentSha256, estimatedTokens: plan.estimatedTokens, estimatorVersion: "conservative-char-v1",
    capacityTokensAtCreation: plan.capacity as ViewerNoteSettings["capacityTokens"], sourceSnapshot,
    protocolId: "dreaming", sessionRunType: "dreaming", changeSummary: plan.changeSummary,
    baseVersionId: base?.id, baseContentSha256: base?.contentSha256, reflectionRunId: id,
    reflectionPacketSha256: plan.contractSha256, modelRouteSnapshot: run.snapshot.modelRoute,
    generationSettingsSnapshot: { requested: {}, effective: {}, omitted: [] }, createdAt,
  };
  const activation: ViewerNoteActivationEvent = { id, aiIdentityId, fromVersionId: base?.id, toVersionId: id, activationSource: "model_update", createdAt };
  const settings = collection<ViewerNoteSettings>(storage, NOTES_SETTINGS);
  const current = settings.find(item => item.aiIdentityId === aiIdentityId) ?? {
    aiIdentityId, noteType: "viewer_self_notes", capacityTokens: 1024, defaultEnabled: true, experimentalStatus: "experimental",
  } as const;
  storage.setItem(NOTES_SETTINGS, JSON.stringify([{ ...current, activeVersionId: id, updatedAt: createdAt }, ...settings.filter(item => item.aiIdentityId !== aiIdentityId)]));
  add(storage, NOTES_RUNS, provenance);
  add(storage, NOTES_VERSIONS, version);
  add(storage, NOTES_ACTIVATIONS, activation);
  return id;
}
