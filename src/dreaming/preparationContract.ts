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
  diagnostic?: string;
  unconfirmedOutput?: true;
  unconfirmedContext?: true;
  checkAtDispatch?: true;
  settings: EffectiveGenerationSettings;
  timeout: ProviderTimeoutPolicy;
  routing?: OpenRouterProviderRouting;
}


export type DreamingSourceHistory = "new" | "repeated" | "changed";

export interface DreamingPreparation {
  notebook?: import("./notebook").Notebook;
  version: 1;
  route: {
    provider: ProviderKind;
    providerConfigId: string;
    credentialId: string;
    credentialFingerprint: string;
    normalizedBaseUrl: string | null;
    transportBaseUrl?: string;
    modelId: string;
    capabilities: ModelCapabilities;
    streamingMode: "streaming" | "non_streaming";
    customOutputTokenField: string | null;
  };
  memory: {
    fieldGuide: DreamingDocumentInput<FieldGuideCapacity>;
    viewerNotes: DreamingDocumentInput<ViewerNoteCapacity>;
  };
  // Only frozen pre-055 runs can contain a concepts snapshot. New reviews always use full.
  lexicon: { mode: "full" | "concepts"; id: string; version: string; sha256: string; content: string };
  resources: {
    fullSessionRead: false;
    reviewProtocol?: 1;
    promptVersion?: 2;
    lexiconIndexVersion?: 1;
    timeoutMs?: number;
    sourceHistory?: Record<string, DreamingSourceHistory>;
    maxReviewTurns: number;
    maxDispatches: number;
    maxReviewResultTokens: number;
    finalCompression?: true;
    shortSources?: true;
    slotsPerOperation: 2;
    sourceBatches: string[][];
    budgets: DreamingPathBudget[];
    controllerInstruction: string;
  };
}
