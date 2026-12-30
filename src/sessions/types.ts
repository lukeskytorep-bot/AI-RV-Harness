import type { FrozenAnalyticalOutputPolicy } from "../providers/outputRecovery";
import type { SessionFocusPlan } from "./sessionFocus";
import type { InterfaceLanguage } from "../types";
import type { GenerationSettings, EffectiveGenerationSettings, ProviderKind } from "../providers/types";
import type { ViewerNotesSessionSnapshot } from "../aiCenter/types";
import type { FieldGuideSessionSnapshot } from "../aiCenter/fieldGuideTypes";

export type RvSessionState =
  | "Draft"
  | "Preflight"
  | "BlindRunning"
  | "AwaitingReveal"
  | "Revealed"
  | "Completed"
  | "Interrupted"
  | "Failed";

export interface RvSession {
  id: string;
  workspaceId: string;
  profileId: string;
  sessionCode: string;
  state: RvSessionState;
  runType: "automatic" | "automatic_monitor" | "manual";
  preRevealTranscript: string;
  preRevealHash?: string;
  preRevealSealedAt?: string;
  postRevealTranscript: string;
  targetId?: string;
  researchProjectId?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  archivedAt?: string;
}

export interface CreateRvSessionInput {
  id: string;
  workspaceId: string;
  profileId: string;
  sessionCode: string;
  runType: "automatic" | "automatic_monitor" | "manual";
  targetId?: string;
  researchProjectId?: string;
}

export interface SessionEventInput {
  eventType: string;
  role?: "system" | "user" | "assistant" | "monitor" | "controller";
  content?: string;
  metadata?: Record<string, unknown>;
}

export interface SessionEventRecord extends SessionEventInput {
  id: string;
  sessionId: string;
  sequenceNumber: number;
  createdAt: string;
}

export interface SpecialTaskSnapshot {
  selectedOptions: string[];
  customText?: string;
  recipient: "viewer" | "monitor";
  injectAfter: "phase_4" | "rv_lite_step_3";
}

export interface LockedPromptBlockSnapshot {
  id: string;
  version: string;
  contentSha256: string;
  fullContent: string;
}

export type SessionContinuationRouteSnapshot =
  | {
      transport: "openrouter";
      normalizedEndpoint: string;
      providerConfigId: string;
      credentialId: string;
      requestedModelId: string;
      stateFormat: "openrouter-reasoning-details";
      stateFormatVersion: 1;
    }
  | {
      transport: "google-native";
      normalizedEndpoint: string;
      providerConfigId: string;
      credentialId: string;
      requestedModelId: string;
      stateFormat: "google-thought-parts";
      stateFormatVersion: 1;
    }
  | {
      transport: "anthropic-native";
      normalizedEndpoint: string;
      providerConfigId: string;
      credentialId: string;
      requestedModelId: string;
      stateFormat: "anthropic-thinking-blocks";
      stateFormatVersion: 1;
      prefixPolicy: "append-only";
    }
  | {
      transport: "mistral-native";
      normalizedEndpoint: string;
      providerConfigId: string;
      credentialId: string;
      requestedModelId: string;
      stateFormat: "mistral-assistant-content";
      stateFormatVersion: 1;
    }
  | {
      transport: "zai-direct";
      normalizedEndpoint: string;
      providerConfigId: string;
      credentialId: string;
      requestedModelId: string;
      stateFormat: "zai-reasoning-content";
      stateFormatVersion: 1;
    }
  | {
      transport: "ollama-cloud";
      normalizedEndpoint: string;
      providerConfigId: string;
      credentialId: string;
      requestedModelId: string;
      stateFormat: "ollama-thinking-content";
      stateFormatVersion: 1;
    };

export interface SessionSnapshot {
  svgSketches?: true;
  /** Reserved B1 metadata contract; native generation remains unavailable. Legacy absence is unchanged. */
  nativeConnection?: import("../providers/nativeConnectionIdentity").NativeConnectionSnapshot;
  telepathicProfileTargetCode?: import("./telepathicTargetCode").TelepathicTargetCodeSnapshot;
  rcpProfileTargetCode?: import("./rcpTargetCode").RcpTargetCodeSnapshot;
  profileTargetCode?: { policy: import("../resources/rvLiteTargetCode").TargetCodePolicy; renderProfileName: string | null; renderedPrompts: { content: string; sha256: string }[] };
  researchTargetCode?: { policy: import("../resources/rvLiteTargetCode").TargetCodePolicy; renderedPrompts: { content: string; sha256: string }[] };
  schemaVersion: 1 | 2 | 3 | 4 | 5;
  targetCodeContract?: import("./targetCodeContract").SessionTargetCodeContract;
  sessionId: string;
  sessionCode: string;
  profileId: string;
  workspaceId: string;
  identities?: {
    aiIsBeDisplayName: string;
    humanIsBeDisplayName: string;
  };
  providerConfigId: string;
  credentialId: string;
  credentialHint?: string;
  provider: ProviderKind;
  modelId: string;
  modelRoute: string;
  continuationRoute?: SessionContinuationRouteSnapshot;
  capabilitySnapshot: Record<string, unknown>;
  capabilityCapturedAt: string;
  generationSettings: EffectiveGenerationSettings;
  viewerOutputPolicy?: { version: 1; initialTokens: number; recoveryTokens: number; preserveConfiguredBudget: boolean };
  postRevealOutputPolicy?: FrozenAnalyticalOutputPolicy;
  sessionLanguage: InterfaceLanguage;
  sessionFocus?: SessionFocusPlan;
  sessionFocusInstructionVersion?: 1;
  sessionFocusRoute?: {providerConfigId:string;provider:string;modelId:string;modelRoute:string;baseUrl:string;customOutputTokenField:string};
  protocol: {
    id: string;
    version: string;
    language: InterfaceLanguage;
    contentSha256: string;
    fullContent: string;
    variant?: "core" | "extended";
  };
  controllerPrompt: {
    id: string;
    version: string;
    language: InterfaceLanguage;
  };
  monitor?: {
    providerConfigId: string;
    provider: ProviderKind;
    modelId: string;
    modelRoute: string;
    /** New sessions bind the endpoint and credential identity without persisting the secret. Legacy snapshots omit it. */
    connectionIdentitySha256?: string;
    promptVersion: string;
    libraryVersion: string;
    maxInterventions: number;
    /** Absent in legacy snapshots: the Monitor also ran after phase 6. */
    lastBlindPhase?: 5;
    /** Optional provenance of a Monitor profile selection, never an instruction source. */
    selectionProfileId?: string;
    selectionProfileName?: string;
    generationSettings?: GenerationSettings;
    effectivePrompt?: string;
    effectivePromptSha256?: string;
    lockedBlocks?: LockedPromptBlockSnapshot[];
  };
  rvSystemPrompt?: {
    baseVocabularyEnabled?: false;
    id: string;
    version: string;
    language: InterfaceLanguage;
    contentSha256: string;
    fullContent: string;
    lockedBlocks?: LockedPromptBlockSnapshot[];
    fieldGuide?: FieldGuideSessionSnapshot;
  };
  viewerNotes?: ViewerNotesSessionSnapshot;
  researchConditionInstruction?: {
    id: string;
    version: string;
    language: InterfaceLanguage;
    contentSha256: string;
    fullContent: string;
  };
  /** Exact additional Viewer context frozen by Context & Instructions Research. */
  researchContext?: import("../research/contextRuntime").ResearchContextSessionEvidence;
  specialTask?: SpecialTaskSnapshot;
  telepathic?: {
    controllerStepCount: 9;
    step8QuestionMode: "predefined" | "manual" | "monitor";
    predefinedQuestions: string[];
    fixedDeepeningAfterSteps: readonly [3, 4, 5];
    stepMapping: ReadonlyArray<{ controllerStep: number; protocolSections: string[] }>;
    targetKind: "telepathic" | "external";
  };
  revealSource: "external" | "automatic";
  targetId?: string;
  automaticRevealHash?: string;
  researchProjectId?: string;
  applicationVersion: string;
  createdAt: string;
}

export interface RevealInput {
  source: "external_text" | "external_artifact" | "external_mixed" | "automatic_target";
  text?: string;
  artifactManifest?: RevealArtifactRecord[];
  hash: string;
}

export interface RevealArtifactRecord {
  artifactId: string;
  path: string;
  originalFileName: string;
  mimeType: string;
  size: number;
  sha256: string;
}

export interface TargetClarificationRecord {
  id: string;
  sessionId: string;
  content: string;
  createdAt: string;
}
