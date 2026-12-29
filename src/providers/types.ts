import type { ProviderResponseEvidence, ProviderAttemptOutcome } from "./responseEvidence";
import type { ProviderContinuationState } from "./continuationContract";

export const PROVIDER_KINDS = [
  "openrouter",
  "google",
  "openai",
  "anthropic",
  "zai",
  "deepseek",
  "mistral",
  "blackbox",
  "custom_openai",
  "ollama_cloud",
] as const;

export type ProviderKind = (typeof PROVIDER_KINDS)[number];
export type CustomOpenAiOutputTokenField = "max_tokens" | "max_completion_tokens";
export type CustomReasoningMode = "default" | "on" | "off";
export type CustomOpenAiCompatibilityProfile = "generic" | "llama_cpp";

export interface CustomOpenAiWireSettings {
  keepThinking?: boolean;
  customOutputTokenField?: CustomOpenAiOutputTokenField;
  customStreamingEnabled: boolean;
  customCompatibilityProfile: CustomOpenAiCompatibilityProfile;
  rvActivityHeaders: boolean;
  stableViewerIdentity: boolean;
}

export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type CapabilityConfidence = "provider_metadata" | "verified" | "unknown";
export type ReasoningOptionVerification = "registry" | "provider_metadata" | "unverified";
export type ReasoningTransportKind = "effort" | "enabled_boolean" | "thinking_level";

export interface ReasoningTransport {
  kind: ReasoningTransportKind;
  value: string;
}

export interface ReasoningOption {
  value: ReasoningEffort;
  label: string;
  verification: ReasoningOptionVerification;
  transport: ReasoningTransport;
}

export interface ProviderConfig {
  id: string;
  provider: ProviderKind;
  label: string;
  credentialId: string;
  credentialHint?: string;
  credentialFingerprint?: string;
  baseUrl?: string;
  customOutputTokenField?: CustomOpenAiOutputTokenField;
  stableViewerIdentity?: boolean; rvActivityHeaders?: boolean; customStreamingEnabled?: boolean;
  customCompatibilityProfile?: CustomOpenAiCompatibilityProfile;
  enabled: boolean;
  lastTestedAt?: string;
  lastStatus?: "ok" | "error";
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProviderConfigInput {
  keepThinking?: boolean;
  id: string;
  provider: ProviderKind;
  label: string;
  credentialId: string;
  credentialHint?: string;
  baseUrl?: string;
  customOutputTokenField?: CustomOpenAiOutputTokenField;
  stableViewerIdentity?: boolean; rvActivityHeaders?: boolean; customStreamingEnabled?: boolean;
  customCompatibilityProfile?: CustomOpenAiCompatibilityProfile;
  fingerprint?: string;
}

export interface ReasoningCapability {
  supported: boolean;
  efforts: ReasoningEffort[];
  mandatory?: boolean;
  defaultEffort?: ReasoningEffort;
  confidence: CapabilityConfidence;
  options?: ReasoningOption[];
  registryStatus?: "known" | "unknown";
  registryModelId?: string;
  registryVersion?: string;
  verifiedAt?: string;
  verificationSource?: string;
  providerEfforts?: ReasoningEffort[];
  supportsMaxTokens?: boolean;
}

export interface TemperatureCapability {
  supported: boolean;
  min?: number;
  max?: number;
  default?: number;
  confidence: CapabilityConfidence;
}

export interface ModelCapabilities {
  contextTokens?: number;
  maxOutputTokens?: number;
  inputModalities: string[];
  outputModalities: string[];
  supportsVision: boolean;
  supportsStreaming: boolean;
  reasoning: ReasoningCapability;
  temperature: TemperatureCapability;
  supportedParameters: string[];
  source: "provider" | "compatibility";
  capturedAt: string;
}

export interface ModelPricing {
  promptPerToken?: number;
  completionPerToken?: number;
  currency?: "USD";
}

export interface ProviderModel {
  providerConfigId: string;
  provider: ProviderKind;
  modelId: string;
  displayName: string;
  route: string;
  capabilities: ModelCapabilities;
  pricing: ModelPricing;
  recommended: boolean;
  favorite?: boolean;
  rawMetadata: Record<string, unknown>;
  refreshedAt: string;
}

export interface GenerationSettings {
  /** Frozen wire dialect. Missing in legacy snapshots always means generic. */
  customCompatibilityProfile?: CustomOpenAiCompatibilityProfile;
  /** Custom OpenAI temperature intent. Missing preserves legacy capability-driven behavior. */
  customTemperatureMode?: "provider_default" | "manual";
  /** Optional Custom OpenAI wire override for reasoning.enabled. */
  customReasoningMode?: CustomReasoningMode;
  reasoningEffort?: ReasoningEffort;
  temperature?: number;
  topP?: number;
  topK?: number;
  seed?: number;
  maxOutputTokens?: number;
  reasoningMaxTokens?: number;
}

export interface EffectiveGenerationSettings {
  requested: GenerationSettings;
  effective: GenerationSettings;
  omitted: Array<"reasoningEffort" | "temperature" | "topP" | "topK" | "seed" | "maxOutputTokens" | "reasoningMaxTokens">;
  reasoningResolution?: {
    selected: ReasoningEffort;
    label: string;
    verification: ReasoningOptionVerification;
    transport: ReasoningTransport;
  };
}

export interface ProviderMessage {
  id?: string;
  role: "system" | "user" | "assistant";
  content: string;
  images?: ProviderImageInput[];
  continuationState?: ProviderContinuationState;
}

export interface ProviderImageInput {
  mimeType: string;
  dataBase64: string;
}

export interface OpenRouterProviderRouting {
  order?: string[];
  only?: string[];
  ignore?: string[];
  allowFallbacks?: boolean;
  requireParameters?: boolean;
}

export interface ProviderChatRequest {
  providerConfigId: string;
  provider: ProviderKind;
  credentialId: string;
  baseUrl?: string;
  modelId: string;
  messages: ProviderMessage[];
  settings: EffectiveGenerationSettings;
  providerRouting?: OpenRouterProviderRouting;
}

export interface ProviderUsage {
  nativeMetrics?: { cachedInputTokens?: number | null; totalDurationNs?: number | null; loadDurationNs?: number | null; promptEvalDurationNs?: number | null; evalDurationNs?: number | null };
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
  costUsd?: number;
}

export interface ProviderContinuationDiagnostics {
  transport: "openrouter";
  rawSseEvents: number;
  receivedReasoningDetailItems: number;
  logicalReasoningBlocks: number;
  reasoningDetailsPresent: boolean;
  continuationStateBytes?: number;
  blockLimit?: number;
  stateByteLimit?: number;
  rejectionStage?: "capture_validation";
  rejectionReason?: string;
}

export type ProviderStreamEvent =
  | { event: "started"; data: { providerRequestId?: string } }
  | { event: "contentDelta"; data: { content: string } }
  | { event: "finished"; data: { finishReason?: string } };

export interface ProviderChatResponse {
  finalCandidate?: import("./finalCandidate").ProviderFinalCandidate;
  transportRequestId?: string;
  responseEvidence?: ProviderResponseEvidence;
  content: string;
  reasoningContent?: string;
  /** Visible text paired with native Z.AI reasoning before later controller transformations. */
  zaiReasoningVisibleContent?: string;
  reasoningDetails?: unknown[];
  reasoningSource?: "openai_reasoning" | "openai_reasoning_content" | "openai_reasoning_details" | "openai_thinking" | "google_thought_parts" | "anthropic_thinking" | "tagged_content" | string;
  finishReason?: string;
  actualModel?: string;
  usage: ProviderUsage;
  providerRequestId?: string;
  actualProvider?: string;
  continuationDiagnostics?: ProviderContinuationDiagnostics;
  execution?: {
    operationId: string;
    logicalRequestId: string;
    physicalAttempts: number;
    elapsedMs: number;
    recoveredFrom?: string;
    ambiguousBillingAttempts: number;
    attemptOutcomes?: ProviderAttemptOutcome[];
  };
}

export interface ProviderConnectionResult {
  ok: boolean;
  modelCount: number;
  refreshedAt: string;
}
