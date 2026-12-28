import type { TargetCodeMode } from "./domain/targetCodeMode";
import type { FieldGuideSessionSnapshot } from "./aiCenter/fieldGuideTypes";
import type { CustomReasoningMode, ReasoningEffort } from "./providers/types";
import type { OpenRouterAdditionalSamplingSettings } from "./providers/openRouterSamplingSettings";

export type InterfaceLanguage = "pl" | "en";
export type SessionLanguageSetting = "same" | InterfaceLanguage;
export type Theme = "blue" | "aurora" | "light" | "dark" | "green";
export type ChatMode = "conversation" | "manual_rv";
export type CustomTemperatureMode = "provider_default" | "manual";

export interface ChatThread {
  id: string;
  workspaceId: string;
  mode: ChatMode;
  /** Legacy group reference from pre-UX-DATA-5 data. New records leave it undefined. */
  threadGroupId?: string;
  title: string;
  formalRvState?: "BLIND" | "REVEALED" | "INTERRUPTED" | "FAILED";
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
}

export type ChatAttachmentDeliveryState = "prepared" | "included_in_request" | "not_included" | "uncertain";

export interface ChatAttachmentAttemptMetadata {
  attemptNumber: number;
  createdAt: string;
  sources: Array<{ id: string; name: string; type: string; included: boolean }>;
  images: Array<{ name: string; mimeType?: string; state: ChatAttachmentDeliveryState }>;
}

export interface ChatResponseRecovery {
  state: "prepared" | "dispatched" | "stopped" | "uncertain" | "retry_approved" | "ended" | "complete";
  attempts: Array<{ id: string; startedAt: string; dispatched: boolean; outcome?: "stopped" | "uncertain" | "complete"; reason?: "user_stop" | "view_closed" | "cancelled" | "provider_failure"; lateResponse?: { content: string; usage: Record<string, unknown>; providerRequestId?: string; finishReason?: string } }>;
  endedAt?: string;
  retryApprovedAt?: string;
}

export interface ChatMessageMetadata {
  continuationCaptureInvalid?: true;
  responseRecovery?: ChatResponseRecovery;
  attachmentAttempts?: ChatAttachmentAttemptMetadata[];
  viewerOutputAttempts?: Array<Record<string, unknown>>;
  viewerOutputAccepted?: Record<string, unknown>;
}

export interface ChatMessage {
  id: string;
  threadId: string;
  role: "user" | "assistant";
  content: string;
  metadata?: ChatMessageMetadata;
  createdAt: string;
}

export interface AppSettings {
  retainThinking?: boolean;
  interfaceLanguage: InterfaceLanguage;
  sessionLanguage: SessionLanguageSetting;
  theme: Theme;
  requestTimeoutMs: number;
  maxRetries: number;
  defaultMaxOutputTokens: number;
  conversationMaxOutputTokens: number;
  /** One-time Conversation factory budget upgrade; later user choices survive. */
  conversationOutputBudgetVersion?: number;
  rvSessionMaxOutputTokens: number;
  maxSessionCostUsd: number;
  defaultRevealSource: "external" | "automatic";
  targetRepeatPolicy: "allow" | "avoid_profile";
  sessionCodePrefix: string;
  textScale: "small" | "normal" | "large";
  animations: boolean;
  trainingDirectory?: string;
  telepathicStarterPackVersion?: string;
  activeConversationWorkspaceId: string;
  activeRvWorkspaceId: string;
}

export interface Profile {
  cleanStart?: boolean;
  targetCodeMode?: TargetCodeMode;
  id: string;
  name: string;
  humanName?: string;
  note?: string;
  credentialId?: string;
  credentialProvider?: string;
  defaultViewerModelId?: string;
  defaultViewerReasoningEffort?: ReasoningEffort;
  defaultViewerTemperature?: number;
  defaultViewerCustomTemperatureMode?: CustomTemperatureMode;
  defaultViewerCustomReasoningMode?: CustomReasoningMode;
  defaultViewerOpenRouterSampling?: OpenRouterAdditionalSamplingSettings;
  defaultViewerSystemPrompt?: string;
  defaultMonitorSystemPrompt?: string;
  defaultMonitorProviderConfigId?: string;
  defaultMonitorModelId?: string;
  defaultJudgeProviderConfigId?: string;
  defaultJudgeModelId?: string;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
}

export interface ProfileAiConfigurationInput {
  credentialId?: string;
  credentialProvider?: string;
  defaultViewerModelId?: string;
  defaultViewerReasoningEffort?: ReasoningEffort;
  defaultViewerTemperature?: number;
  defaultViewerCustomTemperatureMode?: CustomTemperatureMode;
  defaultViewerCustomReasoningMode?: CustomReasoningMode;
  defaultViewerOpenRouterSampling?: OpenRouterAdditionalSamplingSettings;
  defaultViewerSystemPrompt?: string;
  defaultMonitorSystemPrompt?: string;
  defaultMonitorProviderConfigId?: string;
  defaultMonitorModelId?: string;
  defaultJudgeProviderConfigId?: string;
  defaultJudgeModelId?: string;
}

export interface ViewerSystemPromptSnapshot {
  baseVocabularyEnabled?: false;
  id: string;
  version: string;
  content: string;
  contentSha256: string;
  fieldGuide?: FieldGuideSessionSnapshot;
}

export type WorkspaceKind = "conversation" | "rv" | "legacy_combined";
export type NewWorkspaceKind = Exclude<WorkspaceKind, "legacy_combined">;

export interface Workspace {
  id: string;
  profileId: string;
  name: string;
  description?: string;
  kind: WorkspaceKind;
  createdAt: string;
  updatedAt: string;
  lastOpenedAt: string;
  archivedAt?: string;
}

export interface CreateProfileInput {
  cleanStart?: boolean;
  targetCodeMode?: TargetCodeMode;
  name: string;
  humanName?: string;
  note?: string;
  aiConfiguration?: ProfileAiConfigurationInput;
}

export interface UpdateProfileInput {
  targetCodeMode?: TargetCodeMode;
  name: string;
  humanName?: string;
  note?: string;
}

export interface CreateWorkspaceInput {
  profileId: string;
  name: string;
  description?: string;
  kind: NewWorkspaceKind;
}
