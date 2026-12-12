import type { AiIdentity } from "../aiCenter/types";
import type { FieldGuideBundle, FieldGuideLanguage } from "../aiCenter/fieldGuideTypes";
import type { SingleGuideBundle } from "../aiCenter/singleFieldGuideTypes";
import type { AppRepository } from "../storage/repository";
import type { Profile } from "../types";
import type { DreamingSourceCount } from "./sources";
import { prepareDreaming, type DreamingPreparationInput } from "./prepare";
import { prepareDreamingV2 } from "./prepareV2";
import { readSingleDreamingMemory } from "./singleDreamingMemory";

export type SingleDreaming053Blocker = "sources" | "legacy_guide" | "capacity" | "transport" | "snapshot_size" | "hypothesis_capacity";

export interface SingleDreaming053PreparationInput {
  repository: AppRepository;
  profile: Profile;
  identity: AiIdentity;
  language: "pl" | "en";
  version: 1 | 2;
  requestedSessions: DreamingSourceCount;
  lexiconMode: "full" | "concepts";
  timeoutMs: number;
}

export interface SingleDreaming053Preview {
  scope: { profileId: string; viewerId: string };
  selection: Awaited<ReturnType<typeof prepareDreaming>>["selection"];
  snapshot: Record<string, unknown>;
  blockers: SingleDreaming053Blocker[];
  /** diagnostics only; never used as the persisted identity of the live guide */
  diagnostics: {
    route: string;
    budgets: Array<Record<string, unknown>>;
    hypothesisContextTokens?: number;
  };
}

function asLegacyBundle(bundle: SingleGuideBundle | null, language: FieldGuideLanguage): FieldGuideBundle | null {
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

function compatibilitySnapshot(snapshot: Record<string, unknown>): Record<string, unknown> {
  const clone = structuredClone(snapshot);
  const language = clone.language === "pl" ? "pl" : "en";
  const preparation = clone.preparation as { memory?: Record<string, unknown> } | undefined;
  const memory = preparation?.memory;
  if (memory) {
    const fieldGuide = memory.fieldGuide as { versionId?: unknown; sha256?: unknown } | undefined;
    const versionId = fieldGuide?.versionId ?? null;
    const sha256 = fieldGuide?.sha256 ?? null;
    memory.guideBases = { pl: versionId, en: versionId };
    memory.guideHashes = { pl: sha256, en: sha256 };
  }
  clone.fieldGuideLanguage = language;
  return clone;
}

/**
 * The mature 052 preparation code already owns source selection, provider
 * capacity forecasting and V2 hypothesis budgeting.  This read-only proxy lets
 * that code calculate a preview against the one canonical 053 document without
 * reopening the legacy writer.  No write method is redirected through it.
 */
async function preparationRepository(repository: AppRepository, identity: AiIdentity, language: "pl" | "en"): Promise<AppRepository> {
  if (!repository.singleFieldGuide || await repository.getFieldGuideStorageContractVersion?.() !== 2)
    throw Error("Single Dreaming preparation requires committed Field Guide contract 2.");
  const canonical = await repository.singleFieldGuide.getExistingFieldGuideBundle(identity.id);
  const bundle = (requested: FieldGuideLanguage) => asLegacyBundle(canonical, requested);
  const dreaming = new Proxy(repository.dreaming, {
    get(target, property) {
      if (property === "commonGuideLanguage") return async () => language;
      if (property === "list") return async (scope: { profileId: string; viewerId: string }) => {
        const rows = await repository.listSingleDreaming053?.(scope) ?? [];
        return rows.filter(row => row.snapshot.version === 1).map(row => ({
          id: row.id, scope: row.scope, revision: row.revision, createdAt: row.createdAt,
          snapshotSha256: row.snapshotSha256,
          snapshot: compatibilitySnapshot(row.snapshot),
          ownerEpoch: row.progress.ownerEpoch, owner: row.progress.owner, expiresAt: row.progress.expiresAt,
          phase: row.progress.phase, attempts: structuredClone(row.progress.attempts),
          ...(row.progress.memoryConflict === undefined ? {} : { memoryConflict: structuredClone(row.progress.memoryConflict) }),
        })) as never;
      };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const dreamingV2 = new Proxy(repository.dreamingV2, {
    get(target, property) {
      if (property === "list") return async (scope: { profileId: string; viewerId: string; modelRoute: string; language: "pl" | "en" }) => {
        const rows = await repository.listSingleDreaming053?.({ profileId: scope.profileId, viewerId: scope.viewerId }) ?? [];
        return rows.filter(row => row.snapshot.version === 2
          && row.snapshot.modelRoute === scope.modelRoute && row.snapshot.language === scope.language).map(row => ({
          id: row.id, scope, revision: row.revision, createdAt: row.createdAt,
          snapshotSha256: row.snapshotSha256,
          snapshot: compatibilitySnapshot(row.snapshot),
          ownerEpoch: row.progress.ownerEpoch, owner: row.progress.owner, expiresAt: row.progress.expiresAt,
          phase: row.progress.phase, attempts: structuredClone(row.progress.attempts),
        })) as never;
      };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return new Proxy(repository, {
    get(target, property) {
      if (property === "getFieldGuideStorageContractVersion") return async () => 1 as const;
      if (property === "getExistingFieldGuideBundle" || property === "getFieldGuideBundle")
        return async (_viewerId: string, requested: FieldGuideLanguage) => bundle(requested);
      if (property === "listFieldGuideLegacyBaselines")
        return (profileId: string) => repository.singleFieldGuide!.listFieldGuideLegacyBaselines(profileId);
      if (property === "dreaming") return dreaming;
      if (property === "dreamingV2") return dreamingV2;
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as AppRepository;
}

function routeBinding(route: Record<string, unknown>, identity: AiIdentity) {
  return {
    ...route,
    provider: identity.provider,
    providerConfigId: identity.providerConfigId,
    credentialFingerprint: identity.credentialFingerprint,
    normalizedBaseUrl: identity.normalizedBaseUrl ?? null,
    modelId: identity.modelId,
  };
}

async function contract2Snapshot(input: SingleDreaming053PreparationInput, legacy: Record<string, unknown>): Promise<Record<string, unknown>> {
  const proof = await readSingleDreamingMemory({
    repository: input.repository, profile: input.profile, identity: input.identity, language: input.language,
  });
  const snapshot = structuredClone(legacy);
  delete snapshot.fieldGuideLanguage;
  snapshot.fieldGuideContractVersion = 2;
  snapshot.fieldGuideVersionId = proof.fieldGuideVersionId;
  snapshot.viewerNotesVersionId = proof.viewerNotesVersionId;
  const preparation = (snapshot.preparation ?? {}) as Record<string, unknown>;
  const legacyRoute = preparation.route && typeof preparation.route === "object" ? preparation.route as Record<string, unknown> : {};
  preparation.route = routeBinding(legacyRoute, input.identity);
  preparation.memory = structuredClone(proof.preparation.memory);
  snapshot.preparation = preparation;
  return snapshot;
}

export async function prepareSingleDreaming053(input: SingleDreaming053PreparationInput): Promise<SingleDreaming053Preview> {
  const frozen = {
    ...input,
    profile: structuredClone(input.profile), identity: structuredClone(input.identity),
  };
  if (frozen.identity.profileId !== frozen.profile.id || frozen.identity.role !== "viewer")
    throw Error("Dreaming Viewer does not belong to the selected profile.");
  if (frozen.identity.routeStatus !== "available") throw Error("Dreaming Viewer route is unavailable.");
  const compat = await preparationRepository(frozen.repository, frozen.identity, frozen.language);
  const common: DreamingPreparationInput = {
    repository: compat, profile: frozen.profile, viewerId: frozen.identity.id,
    language: frozen.language, requestedSessions: frozen.requestedSessions,
    lexiconMode: frozen.lexiconMode, timeoutMs: frozen.timeoutMs,
  };
  if (frozen.version === 1) {
    const legacy = await prepareDreaming(common);
    const snapshot = await contract2Snapshot(frozen, legacy.snapshot as unknown as Record<string, unknown>);
    const blockers = legacy.blockers.filter(item => item !== "guide_choice") as SingleDreaming053Blocker[];
    return {
      scope: legacy.scope, selection: legacy.selection, snapshot, blockers,
      diagnostics: {
        route: String(snapshot.modelRoute ?? ""),
        budgets: structuredClone(((snapshot.preparation as {resources?:{budgets?:unknown[]}})?.resources?.budgets ?? []) as Array<Record<string, unknown>>),
      },
    };
  }
  const legacy = await prepareDreamingV2(common);
  const snapshot = await contract2Snapshot(frozen, legacy.snapshot as unknown as Record<string, unknown>);
  const blockers = legacy.blockers.filter(item => item !== "guide_choice") as SingleDreaming053Blocker[];
  return {
    scope: { profileId: frozen.profile.id, viewerId: frozen.identity.id }, selection: legacy.selection, snapshot, blockers,
    diagnostics: {
      route: String(snapshot.modelRoute ?? ""),
      budgets: structuredClone(((snapshot.preparation as {resources?:{budgets?:unknown[]}})?.resources?.budgets ?? []) as Array<Record<string, unknown>>),
      hypothesisContextTokens: legacy.hypothesisContextTokens,
    },
  };
}
