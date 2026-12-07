import type { FieldGuideCapacity } from "../aiCenter/fieldGuideTypes";
import type { ViewerNoteCapacity } from "../aiCenter/types";
import type { EffectiveGenerationSettings, ModelCapabilities, OpenRouterProviderRouting, ProviderKind } from "../providers/types";
import type { ProviderTimeoutPolicy } from "../providers/streamingPolicy";
import type { DreamingOperation } from "./run";

export interface DreamingDocumentInput<Capacity extends number = number> {
  versionId: string | null;
  content: string;
  sha256: string;
  capacityTokens: Capacity;
}

export interface DreamingPathBudget {
  operation: DreamingOperation;
  slot: 0 | 1;
  inputTokens: number;
  requiredContext: number;
  requestedOutputTokens: number;
  effectiveOutputTokens: number | null;
  verified: boolean;
  unconfirmedOutput?: true;
  settings: EffectiveGenerationSettings;
  timeout: ProviderTimeoutPolicy;
  routing?: OpenRouterProviderRouting;
}

export type DreamingGuideEvidence = Record<"pl" | "en", { id: string; content: string } | null>;

export type DreamingSourceHistory = "new" | "repeated" | "changed";

export interface DreamingPreparation {
  version: 1;
  route: {
    provider: ProviderKind;
    providerConfigId: string;
    credentialId: string;
    credentialFingerprint: string;
    normalizedBaseUrl: string | null;
    modelId: string;
    capabilities: ModelCapabilities;
    streamingMode: "streaming" | "non_streaming";
    customOutputTokenField: string | null;
  };
  memory: {
    fieldGuide: DreamingDocumentInput<FieldGuideCapacity>;
    viewerNotes: DreamingDocumentInput<ViewerNoteCapacity>;
    guideBases: Record<"pl" | "en", string | null>;
    guideHashes?: Record<"pl" | "en", string | null>;
  };
  lexicon: { mode: "full" | "concepts"; id: string; version: string; sha256: string; content: string };
  resources: {
    fullSessionRead: false;
    reviewProtocol?: 1;
    lexiconIndexVersion?: 1;
    timeoutMs?: number;
    sourceHistory?: Record<string, DreamingSourceHistory>;
    maxReviewTurns: number;
    maxDispatches: number;
    maxReviewResultTokens: number;
    slotsPerOperation: 2;
    sourceBatches: string[][];
    budgets: DreamingPathBudget[];
    controllerInstruction: string;
  };
}
