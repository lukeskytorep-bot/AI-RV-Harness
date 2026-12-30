export const CONTINUATION_CONTRACT_VERSION = 1 as const;

export const CONTINUATION_LIMITS_V1 = Object.freeze({
  maxBlocksPerMessage: 64,
  maxBlockBytes: 512 * 1024,
  maxStateBytes: 2 * 1024 * 1024,
  maxRequestStateBytes: 8 * 1024 * 1024,
  maxIdentifierChars: 512,
  maxEndpointChars: 2048,
  maxTraversalDepth: 128,
  maxTraversalNodes: 10_000,
});

export type ProviderContinuationTransport = "openrouter" | "google-native" | "anthropic-native" | "mistral-native" | "ollama-cloud" | "custom-openai" | "zai-direct";

export type OpenRouterReasoningFormat =
  | "unknown"
  | "openai-responses-v1"
  | "azure-openai-responses-v1"
  | "bedrock-openai-responses-v1"
  | "bedrock-xai-responses-v1"
  | "xai-responses-v1"
  | "meta-responses-v1"
  | "anthropic-claude-v1"
  | "google-gemini-v1";

export interface ProviderReplayFingerprint {
  transport: ProviderContinuationTransport;
  normalizedEndpoint: string;
  providerConfigId: string;
  credentialId: string;
  requestedModelId: string;
  actualModelId?: string;
  stateFormat: string;
  stateFormatVersion: number;
}

interface OpenRouterReasoningCommon {
  id?: string | null;
  format?: OpenRouterReasoningFormat | null;
  index?: number;
}

export interface OpenRouterReasoningSummary extends OpenRouterReasoningCommon {
  type: "reasoning.summary";
  summary: string;
}

export interface OpenRouterReasoningEncrypted extends OpenRouterReasoningCommon {
  type: "reasoning.encrypted";
  data: string;
}

export interface OpenRouterReasoningText extends OpenRouterReasoningCommon {
  type: "reasoning.text";
  text?: string | null;
  signature?: string | null;
}

export type OpenRouterReasoningDetail =
  | OpenRouterReasoningSummary
  | OpenRouterReasoningEncrypted
  | OpenRouterReasoningText;

/**
 * ProviderMessage v1 contracts only REST generateContent text/thought parts.
 * Function/tool parts remain outside the v1 message model; GOOGLE-CONTINUITY-1
 * activates replay only for this verified text/thought subset.
 */
export interface GoogleThoughtPart {
  text: string;
  thought?: boolean;
  thoughtSignature?: string;
}

export type AnthropicThinkingBlock =
  | { type: "thinking"; thinking: string; signature: string }
  | { type: "redacted_thinking"; data: string };

export type MistralThinkingText = { type: "text"; text: string };
export type MistralAssistantContentChunk =
  | { type: "thinking"; thinking: MistralThinkingText[] }
  | { type: "text"; text: string };

export type ProviderContinuationState =
  | {
      schemaVersion: typeof CONTINUATION_CONTRACT_VERSION;
      transport: "openrouter";
      format: "openrouter-reasoning-details";
      replayFingerprint: ProviderReplayFingerprint;
      reasoningDetails: OpenRouterReasoningDetail[];
    }
  | {
      schemaVersion: typeof CONTINUATION_CONTRACT_VERSION;
      transport: "google-native";
      format: "google-thought-parts";
      replayFingerprint: ProviderReplayFingerprint;
      parts: GoogleThoughtPart[];
    }
  | {
      schemaVersion: typeof CONTINUATION_CONTRACT_VERSION;
      transport: "anthropic-native";
      format: "anthropic-thinking-blocks";
      replayFingerprint: ProviderReplayFingerprint;
      blocks: AnthropicThinkingBlock[];
    }
  | {
      schemaVersion: typeof CONTINUATION_CONTRACT_VERSION;
      transport: "mistral-native";
      format: "mistral-assistant-content";
      replayFingerprint: ProviderReplayFingerprint;
      content: MistralAssistantContentChunk[];
    }
  | {
      schemaVersion: typeof CONTINUATION_CONTRACT_VERSION;
      transport: "custom-openai";
      format: "custom-reasoning-content";
      replayFingerprint: ProviderReplayFingerprint;
      reasoningContent: string;
      visibleContent: string;
    }
  | {
      schemaVersion: typeof CONTINUATION_CONTRACT_VERSION;
      transport: "zai-direct";
      format: "zai-reasoning-content";
      replayFingerprint: ProviderReplayFingerprint;
      reasoningContent: string;
      visibleContent: string;
    }
  | {
      schemaVersion: typeof CONTINUATION_CONTRACT_VERSION;
      transport: "ollama-cloud";
      format: "ollama-thinking-content";
      replayFingerprint: ProviderReplayFingerprint;
      content: MistralAssistantContentChunk[];
    };

export type ContinuationValidationCode =
  | "not_object"
  | "forbidden_sensitive_field"
  | "unknown_schema_version"
  | "unknown_transport"
  | "unknown_format"
  | "invalid_fingerprint"
  | "invalid_payload"
  | "too_many_blocks"
  | "block_too_large"
  | "state_too_large"
  | "request_state_too_large";

export type ContinuationValidationResult =
  | { ok: true; value: ProviderContinuationState; sizeBytes: number }
  | { ok: false; code: ContinuationValidationCode; message: string };

export type ContinuationBudgetValidationResult =
  | { ok: true; totalSizeBytes: number }
  | { ok: false; code: ContinuationValidationCode; message: string };

const OR_FORMATS = new Set<OpenRouterReasoningFormat>([
  "unknown",
  "openai-responses-v1",
  "azure-openai-responses-v1",
  "bedrock-openai-responses-v1",
  "bedrock-xai-responses-v1",
  "xai-responses-v1",
  "meta-responses-v1",
  "anthropic-claude-v1",
  "google-gemini-v1",
]);

const FORBIDDEN_KEYS = new Set([
  "authorization",
  "headers",
  "api_key",
  "apiKey",
  "secret",
  "requestHeaders",
  "responseHeaders",
  "rawResponse",
  "fullResponse",
  "debugPayload",
  "cookie",
  "setCookie",
]);

const safeUtf8Bytes = (value: unknown): number | null => {
  try {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) return null;
    return new TextEncoder().encode(encoded).byteLength;
  } catch {
    return null;
  }
};
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, allowed: readonly string[]): boolean => {
  const allowedSet = new Set(allowed);
  return Object.keys(value).every((key) => allowedSet.has(key));
};
const nonEmptyString = (value: unknown, max: number = CONTINUATION_LIMITS_V1.maxIdentifierChars): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;
const optionalString = (value: unknown, max: number = CONTINUATION_LIMITS_V1.maxIdentifierChars): value is string | undefined =>
  value === undefined || nonEmptyString(value, max);
const optionalIndex = (value: unknown): value is number | undefined => value === undefined || (Number.isInteger(value) && (value as number) >= 0);
const canonicalBase64 = (value: string): boolean => {
  if (value.length === 0 || value.length % 4 !== 0) return false;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return false;
  const paddingIndex = value.indexOf("=");
  return paddingIndex === -1 || paddingIndex >= value.length - 2;
};

function scanSensitiveStructure(value: unknown): "ok" | "forbidden" | "invalid" {
  type Frame =
    | { kind: "enter"; value: unknown; depth: number }
    | { kind: "leave"; value: object };

  const stack: Frame[] = [{ kind: "enter", value, depth: 0 }];
  const activePath = new WeakSet<object>();
  let visited = 0;

  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.kind === "leave") {
      activePath.delete(current.value);
      continue;
    }

    visited += 1;
    if (visited > CONTINUATION_LIMITS_V1.maxTraversalNodes || current.depth > CONTINUATION_LIMITS_V1.maxTraversalDepth) {
      return "invalid";
    }

    const candidate = current.value;
    if (typeof candidate !== "object" || candidate === null) continue;
    if (activePath.has(candidate)) return "invalid";
    activePath.add(candidate);
    stack.push({ kind: "leave", value: candidate });

    if (Array.isArray(candidate)) {
      for (let index = candidate.length - 1; index >= 0; index -= 1) {
        stack.push({ kind: "enter", value: candidate[index], depth: current.depth + 1 });
      }
      continue;
    }

    let entries: Array<[string, unknown]>;
    try {
      entries = Object.entries(candidate as Record<string, unknown>);
    } catch {
      return "invalid";
    }
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const [key, child] = entries[index];
      if (FORBIDDEN_KEYS.has(key)) return "forbidden";
      stack.push({ kind: "enter", value: child, depth: current.depth + 1 });
    }
  }
  return "ok";
}


function validateFingerprint(
  value: unknown,
  expectedTransport: ProviderContinuationTransport,
  expectedFormat: string,
): ProviderReplayFingerprint | null {
  if (!isObject(value)) return null;
  if (!exactKeys(value, [
    "transport",
    "normalizedEndpoint",
    "providerConfigId",
    "credentialId",
    "requestedModelId",
    "actualModelId",
    "stateFormat",
    "stateFormatVersion",
  ])) return null;
  if (value.transport !== expectedTransport || value.stateFormat !== expectedFormat || value.stateFormatVersion !== 1) return null;
  if (!nonEmptyString(value.normalizedEndpoint, CONTINUATION_LIMITS_V1.maxEndpointChars)) return null;
  if (value.normalizedEndpoint.endsWith("/")) return null;
  let parsed: URL;
  try {
    parsed = new URL(value.normalizedEndpoint);
  } catch {
    return null;
  }
  const isLocalHttp = parsed.protocol === "http:" && ["localhost", "127.0.0.1", "::1", "[::1]"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !isLocalHttp) return null;
  if (parsed.username || parsed.password) return null;
  if (!nonEmptyString(value.providerConfigId) || !nonEmptyString(value.credentialId) || !nonEmptyString(value.requestedModelId)) return null;
  if (!optionalString(value.actualModelId)) return null;
  return {
    transport: expectedTransport,
    normalizedEndpoint: value.normalizedEndpoint,
    providerConfigId: value.providerConfigId,
    credentialId: value.credentialId,
    requestedModelId: value.requestedModelId,
    ...(value.actualModelId ? { actualModelId: value.actualModelId } : {}),
    stateFormat: expectedFormat,
    stateFormatVersion: 1,
  };
}

function validateBlockCountAndSize(blocks: unknown[]): ContinuationValidationResult | null {
  if (blocks.length > CONTINUATION_LIMITS_V1.maxBlocksPerMessage) {
    return { ok: false, code: "too_many_blocks", message: "continuation state exceeds the v1 block count limit" };
  }
  for (const block of blocks) {
    const blockBytes = safeUtf8Bytes(block);
    if (blockBytes === null) {
      return { ok: false, code: "invalid_payload", message: "continuation state contains a non-serializable block" };
    }
    if (blockBytes > CONTINUATION_LIMITS_V1.maxBlockBytes) {
      return { ok: false, code: "block_too_large", message: "continuation state contains an oversized block" };
    }
  }
  return null;
}

type OpenRouterDetailParseResult =
  | { ok: true; value: OpenRouterReasoningDetail }
  | { ok: false; message: string };

function openRouterDetailError(path: string, field: string | undefined, reason: string): OpenRouterDetailParseResult {
  return { ok: false, message: `${path}${field ? `.${field}` : ""} / ${reason}` };
}

function parseOpenRouterDetail(value: unknown, index: number): OpenRouterDetailParseResult {
  const path = `reasoningDetails[${index}]`;
  if (!isObject(value)) return openRouterDetailError(path, undefined, "unexpected_type");
  if (typeof value.type !== "string") return openRouterDetailError(path, "type", value.type === undefined ? "missing_required" : "unexpected_type");

  const kind = value.type;
  const allowed = kind === "reasoning.summary"
    ? ["type", "summary", "id", "format", "index"]
    : kind === "reasoning.encrypted"
      ? ["type", "data", "id", "format", "index"]
      : kind === "reasoning.text"
        ? ["type", "text", "signature", "id", "format", "index"]
        : null;
  if (!allowed) return openRouterDetailError(path, "type", "unexpected_value");
  if (!exactKeys(value, allowed)) return openRouterDetailError(path, undefined, "unexpected_field");

  const common: OpenRouterReasoningCommon = {};
  if (Object.prototype.hasOwnProperty.call(value, "id")) {
    if (value.id === null) common.id = null;
    else if (typeof value.id === "string") {
      if (value.id.length > CONTINUATION_LIMITS_V1.maxIdentifierChars) return openRouterDetailError(path, "id", "too_long");
      common.id = value.id;
    } else if (value.id !== undefined) return openRouterDetailError(path, "id", "unexpected_type");
  }
  if (Object.prototype.hasOwnProperty.call(value, "format")) {
    if (value.format === null) common.format = null;
    else if (typeof value.format === "string") {
      if (!OR_FORMATS.has(value.format as OpenRouterReasoningFormat)) return openRouterDetailError(path, "format", "unexpected_value");
      common.format = value.format as OpenRouterReasoningFormat;
    } else if (value.format !== undefined) return openRouterDetailError(path, "format", "unexpected_type");
  }
  if (!optionalIndex(value.index)) return openRouterDetailError(path, "index", "unexpected_type");
  if (value.index !== undefined) common.index = value.index as number;

  if (kind === "reasoning.summary") {
    if (typeof value.summary !== "string") return openRouterDetailError(path, "summary", value.summary === undefined ? "missing_required" : "unexpected_type");
    return { ok: true, value: { type: "reasoning.summary", summary: value.summary, ...common } };
  }
  if (kind === "reasoning.encrypted") {
    if (typeof value.data !== "string") return openRouterDetailError(path, "data", value.data === undefined ? "missing_required" : "unexpected_type");
    return { ok: true, value: { type: "reasoning.encrypted", data: value.data, ...common } };
  }

  let text: string | null | undefined;
  if (Object.prototype.hasOwnProperty.call(value, "text")) {
    if (value.text === null) text = null;
    else if (typeof value.text === "string") text = value.text;
    else if (value.text !== undefined) return openRouterDetailError(path, "text", "unexpected_type");
  }
  let signature: string | null | undefined;
  if (Object.prototype.hasOwnProperty.call(value, "signature")) {
    if (value.signature === null) signature = null;
    else if (typeof value.signature === "string") signature = value.signature;
    else if (value.signature !== undefined) return openRouterDetailError(path, "signature", "unexpected_type");
  }
  const hasReplayData = typeof text === "string" || (typeof signature === "string" && signature.length > 0);
  if (!hasReplayData) return openRouterDetailError(path, undefined, "missing_replay_data");
  return {
    ok: true,
    value: {
      type: "reasoning.text",
      ...(text === undefined ? {} : { text }),
      ...(signature === undefined ? {} : { signature }),
      ...common,
    },
  };
}

function parseGooglePart(value: unknown): GoogleThoughtPart | null {
  if (!isObject(value) || !exactKeys(value, ["text", "thought", "thoughtSignature"])) return null;
  if (typeof value.text !== "string") return null;
  if (value.thought !== undefined && typeof value.thought !== "boolean") return null;
  if (value.thoughtSignature !== undefined) {
    if (!nonEmptyString(value.thoughtSignature, CONTINUATION_LIMITS_V1.maxBlockBytes) || !canonicalBase64(value.thoughtSignature)) return null;
  }
  return {
    text: value.text,
    ...(value.thought === undefined ? {} : { thought: value.thought }),
    ...(value.thoughtSignature === undefined ? {} : { thoughtSignature: value.thoughtSignature }),
  };
}

function parseMistralChunk(value: unknown): MistralAssistantContentChunk | null {
  if (!isObject(value) || typeof value.type !== "string") return null;
  if (value.type === "text") {
    if (!exactKeys(value, ["type", "text"]) || typeof value.text !== "string") return null;
    return { type: "text", text: value.text };
  }
  if (value.type === "thinking") {
    if (!exactKeys(value, ["type", "thinking"]) || !Array.isArray(value.thinking) || value.thinking.length === 0) return null;
    const thinking: MistralThinkingText[] = [];
    for (const item of value.thinking) {
      if (!isObject(item) || !exactKeys(item, ["type", "text"]) || item.type !== "text" || typeof item.text !== "string") return null;
      thinking.push({ type: "text", text: item.text });
    }
    return { type: "thinking", thinking };
  }
  return null;
}

function parseAnthropicBlock(value: unknown): AnthropicThinkingBlock | null {
  if (!isObject(value) || typeof value.type !== "string") return null;
  if (value.type === "thinking") {
    if (!exactKeys(value, ["type", "thinking", "signature"]) || typeof value.thinking !== "string" || !nonEmptyString(value.signature, CONTINUATION_LIMITS_V1.maxBlockBytes)) return null;
    return { type: "thinking", thinking: value.thinking, signature: value.signature };
  }
  if (value.type === "redacted_thinking") {
    if (!exactKeys(value, ["type", "data"]) || !nonEmptyString(value.data, CONTINUATION_LIMITS_V1.maxBlockBytes)) return null;
    return { type: "redacted_thinking", data: value.data };
  }
  return null;
}

function validateProviderContinuationStateInternal(input: unknown): ContinuationValidationResult {
  if (!isObject(input)) return { ok: false, code: "not_object", message: "continuation state must be an object" };
  const structureScan = scanSensitiveStructure(input);
  if (structureScan === "forbidden") return { ok: false, code: "forbidden_sensitive_field", message: "continuation state contains a forbidden sensitive field" };
  if (structureScan === "invalid") return { ok: false, code: "invalid_payload", message: "continuation state contains a cyclic, excessively deep, or otherwise unsupported structure" };
  if (input.schemaVersion !== CONTINUATION_CONTRACT_VERSION) return { ok: false, code: "unknown_schema_version", message: "unsupported continuation state schema version" };
  if (input.transport !== "openrouter" && input.transport !== "google-native" && input.transport !== "anthropic-native" && input.transport !== "mistral-native" && input.transport !== "ollama-cloud" && input.transport !== "custom-openai" && input.transport !== "zai-direct") {
    return { ok: false, code: "unknown_transport", message: "unsupported continuation transport" };
  }

  let value: ProviderContinuationState | null = null;
  if (input.transport === "openrouter") {
    if (input.format !== "openrouter-reasoning-details") return { ok: false, code: "unknown_format", message: "unsupported OpenRouter continuation format" };
    if (!exactKeys(input, ["schemaVersion", "transport", "format", "replayFingerprint", "reasoningDetails"])) return { ok: false, code: "invalid_payload", message: "OpenRouter continuation state contains unapproved fields" };
    const fingerprint = validateFingerprint(input.replayFingerprint, "openrouter", input.format);
    if (!fingerprint) return { ok: false, code: "invalid_fingerprint", message: "invalid replay fingerprint" };
    if (!Array.isArray(input.reasoningDetails)) return { ok: false, code: "invalid_payload", message: "reasoningDetails must be an array" };
    const limitError = validateBlockCountAndSize(input.reasoningDetails); if (limitError) return limitError;
    const parsedDetails = input.reasoningDetails.map((detail, index) => parseOpenRouterDetail(detail, index));
    const invalidDetail = parsedDetails.find((item) => !item.ok);
    if (invalidDetail && !invalidDetail.ok) return { ok: false, code: "invalid_payload", message: `continuation_validation / ${invalidDetail.message}` };
    const reasoningDetails = parsedDetails.map((item) => {
      if (!item.ok) throw new Error("unreachable OpenRouter detail parse state");
      return item.value;
    });
    value = { schemaVersion: CONTINUATION_CONTRACT_VERSION, transport: "openrouter", format: "openrouter-reasoning-details", replayFingerprint: fingerprint, reasoningDetails };
  } else if (input.transport === "google-native") {
    if (input.format !== "google-thought-parts") return { ok: false, code: "unknown_format", message: "unsupported Google continuation format" };
    if (!exactKeys(input, ["schemaVersion", "transport", "format", "replayFingerprint", "parts"])) return { ok: false, code: "invalid_payload", message: "Google continuation state contains unapproved fields" };
    const fingerprint = validateFingerprint(input.replayFingerprint, "google-native", input.format);
    if (!fingerprint) return { ok: false, code: "invalid_fingerprint", message: "invalid replay fingerprint" };
    if (!Array.isArray(input.parts)) return { ok: false, code: "invalid_payload", message: "parts must be an array" };
    const limitError = validateBlockCountAndSize(input.parts); if (limitError) return limitError;
    const parts = input.parts.map(parseGooglePart);
    if (parts.some((item) => item === null)) return { ok: false, code: "invalid_payload", message: "invalid Google thought part" };
    const googleParts = parts as GoogleThoughtPart[];
    if (!googleParts.length || !googleParts.some((part) => part.thought === true || part.thoughtSignature !== undefined)) {
      return { ok: false, code: "invalid_payload", message: "Google continuation state contains no thought or thoughtSignature data" };
    }
    value = { schemaVersion: CONTINUATION_CONTRACT_VERSION, transport: "google-native", format: "google-thought-parts", replayFingerprint: fingerprint, parts: googleParts };
  } else if (input.transport === "anthropic-native") {
    if (input.format !== "anthropic-thinking-blocks") return { ok: false, code: "unknown_format", message: "unsupported Anthropic continuation format" };
    if (!exactKeys(input, ["schemaVersion", "transport", "format", "replayFingerprint", "blocks"])) return { ok: false, code: "invalid_payload", message: "Anthropic continuation state contains unapproved fields" };
    const fingerprint = validateFingerprint(input.replayFingerprint, "anthropic-native", input.format);
    if (!fingerprint) return { ok: false, code: "invalid_fingerprint", message: "invalid replay fingerprint" };
    if (!Array.isArray(input.blocks)) return { ok: false, code: "invalid_payload", message: "blocks must be an array" };
    const limitError = validateBlockCountAndSize(input.blocks); if (limitError) return limitError;
    const blocks = input.blocks.map(parseAnthropicBlock);
    if (!blocks.length || blocks.some((item) => item === null)) return { ok: false, code: "invalid_payload", message: "invalid Anthropic thinking block" };
    value = { schemaVersion: CONTINUATION_CONTRACT_VERSION, transport: "anthropic-native", format: "anthropic-thinking-blocks", replayFingerprint: fingerprint, blocks: blocks as AnthropicThinkingBlock[] };
  } else if (input.transport === "mistral-native") {
    if (input.format !== "mistral-assistant-content") return { ok: false, code: "unknown_format", message: "unsupported Mistral continuation format" };
    if (!exactKeys(input, ["schemaVersion", "transport", "format", "replayFingerprint", "content"])) return { ok: false, code: "invalid_payload", message: "Mistral continuation state contains unapproved fields" };
    const fingerprint = validateFingerprint(input.replayFingerprint, "mistral-native", input.format);
    if (!fingerprint) return { ok: false, code: "invalid_fingerprint", message: "invalid replay fingerprint" };
    if (!Array.isArray(input.content)) return { ok: false, code: "invalid_payload", message: "content must be an array" };
    const limitError = validateBlockCountAndSize(input.content); if (limitError) return limitError;
    const content = input.content.map(parseMistralChunk);
    if (!content.length || content.some((item) => item === null)) return { ok: false, code: "invalid_payload", message: "invalid Mistral assistant content chunk" };
    const mistralContent = content as MistralAssistantContentChunk[];
    if (!mistralContent.some((chunk) => chunk.type === "thinking") || !mistralContent.some((chunk) => chunk.type === "text")) {
      return { ok: false, code: "invalid_payload", message: "Mistral continuation state must preserve both thinking and visible text chunks" };
    }
    value = { schemaVersion: CONTINUATION_CONTRACT_VERSION, transport: "mistral-native", format: "mistral-assistant-content", replayFingerprint: fingerprint, content: mistralContent };
  } else if (input.transport === "custom-openai") {
    if (input.format !== "custom-reasoning-content") return { ok: false, code: "unknown_format", message: "unsupported Custom thinking format" };
    if (!exactKeys(input, ["schemaVersion", "transport", "format", "replayFingerprint", "reasoningContent", "visibleContent"])) return { ok: false, code: "invalid_payload", message: "unexpected Custom thinking fields" };
    const fingerprint = validateFingerprint(input.replayFingerprint, "custom-openai", input.format);
    if (!fingerprint) return { ok: false, code: "invalid_fingerprint", message: "invalid Custom replay fingerprint" };
    if (typeof input.reasoningContent !== "string" || !input.reasoningContent.trim() || typeof input.visibleContent !== "string") return { ok: false, code: "invalid_payload", message: "invalid Custom thinking text" };
    if (safeUtf8Bytes(input.reasoningContent)! > CONTINUATION_LIMITS_V1.maxBlockBytes) return { ok: false, code: "block_too_large", message: "Custom thinking exceeds block limit" };
    value = { schemaVersion: CONTINUATION_CONTRACT_VERSION, transport: "custom-openai", format: "custom-reasoning-content", replayFingerprint: fingerprint, reasoningContent: input.reasoningContent, visibleContent: input.visibleContent };
  } else if (input.transport === "zai-direct") {
    if (input.format !== "zai-reasoning-content") return { ok: false, code: "unknown_format", message: "Unsupported Z.AI reasoning format." };
    if (!exactKeys(input, ["schemaVersion", "transport", "format", "replayFingerprint", "reasoningContent", "visibleContent"])) return { ok: false, code: "invalid_payload", message: "Unexpected Z.AI reasoning fields." };
    const fingerprint = validateFingerprint(input.replayFingerprint, "zai-direct", input.format);
    if (!fingerprint) return { ok: false, code: "invalid_fingerprint", message: "Invalid Z.AI replay fingerprint." };
    if (typeof input.reasoningContent !== "string" || !input.reasoningContent.trim() || typeof input.visibleContent !== "string") return { ok: false, code: "invalid_payload", message: "Invalid Z.AI reasoning text." };
    if (new TextEncoder().encode(input.reasoningContent).length > CONTINUATION_LIMITS_V1.maxBlockBytes) return { ok: false, code: "block_too_large", message: "Z.AI reasoning exceeds the block limit." };
    value = { schemaVersion: CONTINUATION_CONTRACT_VERSION, transport: "zai-direct", format: "zai-reasoning-content", replayFingerprint: fingerprint, reasoningContent: input.reasoningContent, visibleContent: input.visibleContent };
  } else {
    if (input.format !== "ollama-thinking-content") return { ok: false, code: "unknown_format", message: "unsupported Ollama continuation format" };
    if (!exactKeys(input, ["schemaVersion", "transport", "format", "replayFingerprint", "content"])) return { ok: false, code: "invalid_payload", message: "Ollama continuation state contains unapproved fields" };
    const fingerprint = validateFingerprint(input.replayFingerprint, "ollama-cloud", input.format);
    if (!fingerprint) return { ok: false, code: "invalid_fingerprint", message: "invalid replay fingerprint" };
    if (!Array.isArray(input.content)) return { ok: false, code: "invalid_payload", message: "content must be an array" };
    const limitError = validateBlockCountAndSize(input.content); if (limitError) return limitError;
    const content = input.content.map(parseMistralChunk);
    if (!content.length || content.some((item) => item === null)) return { ok: false, code: "invalid_payload", message: "invalid Ollama assistant content chunk" };
    const mistralContent = content as MistralAssistantContentChunk[];
    if (!mistralContent.some((chunk) => chunk.type === "thinking") || !mistralContent.some((chunk) => chunk.type === "text")) {
      return { ok: false, code: "invalid_payload", message: "Ollama continuation state must preserve both thinking and visible text chunks" };
    }
    value = { schemaVersion: CONTINUATION_CONTRACT_VERSION, transport: "ollama-cloud", format: "ollama-thinking-content", replayFingerprint: fingerprint, content: mistralContent };
  }

  const sizeBytes = safeUtf8Bytes(value);
  if (sizeBytes === null) return { ok: false, code: "invalid_payload", message: "continuation state cannot be serialized safely" };
  if (sizeBytes > CONTINUATION_LIMITS_V1.maxStateBytes) return { ok: false, code: "state_too_large", message: "continuation state exceeds the per-message byte limit" };
  return { ok: true, value, sizeBytes };
}

export function validateProviderContinuationState(input: unknown): ContinuationValidationResult {
  try {
    return validateProviderContinuationStateInternal(input);
  } catch {
    return { ok: false, code: "invalid_payload", message: "continuation state validation failed closed" };
  }
}

export function validateContinuationRequestBudget(states: readonly ProviderContinuationState[]): ContinuationBudgetValidationResult {
  let total = 0;
  for (const state of states) {
    const checked = validateProviderContinuationState(state);
    if (!checked.ok) return checked;
    total += checked.sizeBytes;
    if (total > CONTINUATION_LIMITS_V1.maxRequestStateBytes) {
      return { ok: false, code: "request_state_too_large", message: "continuation states exceed the per-request byte limit" };
    }
  }
  return { ok: true, totalSizeBytes: total };
}

export function replayFingerprintsCompatible(a: ProviderReplayFingerprint, b: ProviderReplayFingerprint): boolean {
  return a.transport === b.transport
    && a.normalizedEndpoint === b.normalizedEndpoint
    && a.providerConfigId === b.providerConfigId
    && a.credentialId === b.credentialId
    && a.requestedModelId === b.requestedModelId
    && a.stateFormat === b.stateFormat
    && a.stateFormatVersion === b.stateFormatVersion;
}
