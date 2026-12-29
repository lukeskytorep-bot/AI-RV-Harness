import { saveNativeConnection } from "./nativeDiscovery";
import { freezeNativeConnection } from "./nativeConnectionIdentity";
import { activateOllamaCloud } from "./native";
import { notifyProviderRoutesChanged } from "./changes";
import type { AppRepository } from "../storage/repository";
import { createId } from "../storage/repository";
import { changeCustomOpenAiEndpoint, deleteCredentialSecret, discoverModels, hasCredentialSecret, providerBindingEndpoint, rebindCredentialSecret, storeCredentialSecret } from "./native";
import type { CustomOpenAiCompatibilityProfile, CustomOpenAiOutputTokenField, ProviderConfig, ProviderKind, ProviderModel } from "./types";

export const PROVIDER_MODEL_CACHE_LIMIT_PER_PROVIDER = 2000;

export function credentialHint(secret: string): string {
  const clean = secret.trim();
  const suffix = clean.slice(-3);
  if (clean.startsWith("sk-or-")) return `sk-or-••••••••${suffix}`;
  if (clean.startsWith("sk-")) return `sk-••••••••${suffix}`;
  return `••••••••${suffix}`;
}

export async function credentialFingerprint(secret: string): Promise<string> {
  const bytes = new TextEncoder().encode(secret.trim());
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("").slice(0, 16);
}

export async function addProvider(
  repository: AppRepository,
  input: { provider: ProviderKind; label: string; apiKey: string; baseUrl?: string; customOutputTokenField?: CustomOpenAiOutputTokenField; stableViewerIdentity?: boolean; keepThinking?: boolean; rvActivityHeaders?: boolean; customStreamingEnabled?: boolean },
): Promise<ProviderConfig> {
  const apiKey = input.apiKey.trim();
  const label = input.label.trim();
  if (!label) throw new Error("Provider label is required.");
  if (!apiKey) throw new Error("API key is required.");
  if (input.provider === "custom_openai" && !input.baseUrl?.trim()) throw new Error("Custom provider requires a base URL.");
  if (input.baseUrl?.trim() && input.provider !== "custom_openai" && input.provider !== "blackbox") throw new Error("Base URL override is available only for Blackbox and Custom OpenAI-compatible providers.");
  if (input.provider !== "custom_openai" && input.customOutputTokenField) throw new Error("Output-token wire override is available only for Custom OpenAI-compatible providers.");

  if (input.provider === "ollama_cloud" && label.includes(apiKey)) throw new Error("Connection metadata must not contain the API key.");
  if (input.provider === "ollama_cloud") {
    // Reuse native staged-secret transactions for both creation and activation.
    // If activation fails, the tested source account remains available to retry.
    const saved = await saveNativeConnection({ label, baseUrl: "https://ollama.com", authMode: "bearer", apiKey });
    const id = await activateOllamaCloud(freezeNativeConnection(saved.connection));
    const config = (await repository.listProviderConfigs()).find(item => item.id === id);
    if (!config) throw new Error("Cloud activation was not loaded; reopen settings before retrying.");
    notifyProviderRoutesChanged();
    return config;
  }
  const credentialId = createId("credential");
  const providerId = createId("provider");
  await storeCredentialSecret(credentialId, apiKey, input.provider, input.baseUrl?.trim() || undefined);
  try {
    const config = await repository.createProviderConfig({
      id: providerId,
      provider: input.provider,
      label,
      credentialId,
      credentialHint: credentialHint(apiKey),
      baseUrl: input.baseUrl?.trim() || undefined,
      ...(input.provider === "custom_openai" && input.customOutputTokenField ? { customOutputTokenField: input.customOutputTokenField } : {}),
      ...(input.provider === "custom_openai" ? { ...(input.stableViewerIdentity ? { stableViewerIdentity: true } : {}), ...(input.rvActivityHeaders ? { rvActivityHeaders: true } : {}), customStreamingEnabled: input.customStreamingEnabled ?? true } : {}),
      ...((input.provider === "custom_openai" || input.provider === "openrouter") ? {keepThinking:input.keepThinking ?? true} : {}),
      fingerprint: await credentialFingerprint(apiKey),
    });
    notifyProviderRoutesChanged();
    return config;
  } catch (error) {
    await deleteCredentialSecret(credentialId).catch(() => undefined);
    throw error;
  }
}


export function blackboxRouteNeedsManualModel(baseUrl?: string): boolean {
  const raw = baseUrl?.trim();
  if (!raw) return false;
  try {
    return new URL(raw).origin !== "https://api.blackbox.ai";
  } catch {
    return false;
  }
}

export async function blackboxRequiresManualModel(config: ProviderConfig): Promise<boolean> {
  if (config.provider !== "blackbox") return false;
  const endpoint = await providerBindingEndpoint(config);
  return endpoint !== "https://api.blackbox.ai";
}

export async function registerManualBlackboxModel(
  repository: AppRepository,
  config: ProviderConfig,
  modelIdInput: string,
): Promise<ProviderModel> {
  if (config.provider !== "blackbox") throw new Error("Manual model registration is available only for Blackbox routes.");
  if (!await blackboxRequiresManualModel(config)) {
    throw new Error("Manual Blackbox model registration is reserved for routes without confirmed model discovery.");
  }
  const modelId = modelIdInput.trim();
  if (!modelId) throw new Error("Blackbox model ID is required when model discovery is unavailable.");
  if (modelId.length > 512 || /[\u0000-\u001f\u007f\s]/u.test(modelId)) {
    throw new Error("Blackbox model ID must be a single non-whitespace identifier of at most 512 characters.");
  }
  if (!await hasCredentialSecret(config.credentialId)) {
    throw new Error("API key is missing from secure storage. Remove this provider connection and add it again.");
  }

  const capturedAt = new Date().toISOString();
  const model: ProviderModel = {
    providerConfigId: config.id,
    provider: "blackbox",
    modelId,
    displayName: modelId,
    route: `blackbox:${modelId}`,
    capabilities: {
      inputModalities: ["text"],
      outputModalities: ["text"],
      supportsVision: false,
      supportsStreaming: false,
      reasoning: { supported: false, efforts: [], confidence: "unknown" },
      temperature: { supported: false, confidence: "unknown" },
      supportedParameters: [],
      source: "compatibility",
      capturedAt,
    },
    pricing: {},
    recommended: false,
    rawMetadata: {
      source: "manual_model_id",
      discoveryVerified: false,
      capabilitiesVerified: false,
    },
    refreshedAt: capturedAt,
  };

  const existing = await repository.listProviderModels(config.id);
  const next = [...existing.filter((item) => item.modelId !== modelId), model]
    .sort((left, right) => left.displayName.localeCompare(right.displayName));
  await repository.replaceProviderModels(config.id, next);
  notifyProviderRoutesChanged();
  return model;
}

export async function refreshProviderModels(repository: AppRepository, config: ProviderConfig): Promise<ProviderModel[]> {
  try {
    if (!await hasCredentialSecret(config.credentialId)) {
      throw new Error("API key is missing from secure storage. Remove this provider connection and add it again.");
    }
    const models = (await discoverModels(config)).slice(0, PROVIDER_MODEL_CACHE_LIMIT_PER_PROVIDER);
    await repository.replaceProviderModels(config.id, models);
    await repository.updateProviderConnectionStatus(config.id, "ok");
    notifyProviderRoutesChanged();
    return models;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await repository.updateProviderConnectionStatus(config.id, "error", message);
    notifyProviderRoutesChanged();
    throw error;
  }
}

export async function rebindProviderCredential(
  repository: AppRepository,
  config: ProviderConfig,
  apiKeyInput: string,
): Promise<void> {
  const apiKey = apiKeyInput.trim();
  if (!apiKey) throw new Error("API key is required.");
  await rebindCredentialSecret(config.credentialId, apiKey, config.provider, config.baseUrl);
  await repository.updateProviderCredentialMetadata(
    config.id,
    credentialHint(apiKey),
    await credentialFingerprint(apiKey),
  );
  notifyProviderRoutesChanged();
  await refreshProviderModels(repository, config);
}


export async function updateCustomOpenAiBaseUrl(config: ProviderConfig, destination: string, language: "en" | "pl"): Promise<string[] | null> {
  if (config.provider !== "custom_openai" || !config.baseUrl) {
    throw new Error("Base URL editing is available only for existing Custom OpenAI-compatible connections.");
  }
  const result = await changeCustomOpenAiEndpoint(config, destination, language);
  if (!result) return null;
  notifyProviderRoutesChanged();
  return result.missingModelIds;
}

export async function updateCustomOpenAiOutputTokenField(
  repository: AppRepository,
  config: ProviderConfig,
  field?: CustomOpenAiOutputTokenField,
): Promise<void> {
  if (config.provider !== "custom_openai") throw new Error("Output-token wire override is available only for Custom OpenAI-compatible providers.");
  await repository.updateProviderCustomOutputTokenField(config.id, field);
  notifyProviderRoutesChanged();
}

export async function updateCustomOpenAiStreamingEnabled(
  repository: AppRepository,
  config: ProviderConfig,
  enabled: boolean,
): Promise<void> {
  if (config.provider !== "custom_openai") throw new Error("Streaming transport setting is available only for Custom OpenAI-compatible providers.");
  await repository.updateProviderCustomStreamingEnabled(config.id, enabled);
  notifyProviderRoutesChanged();
}

export async function removeProvider(repository: AppRepository, config: ProviderConfig): Promise<void> {
  await deleteCredentialSecret(config.credentialId);
  await repository.deleteProviderConfig(config.id);
  notifyProviderRoutesChanged();
}

export async function updateCustomOpenAiCompatibilityProfile(repository: AppRepository, config: ProviderConfig, profile: CustomOpenAiCompatibilityProfile): Promise<void> {
  if (config.provider !== "custom_openai") throw new Error("Compatibility profile is available only for Custom OpenAI-compatible providers.");
  await repository.updateProviderCustomCompatibilityProfile(config.id, profile);
  notifyProviderRoutesChanged();
}

export async function updateCustomOpenAiWireSettings(
  repository: AppRepository,
  config: ProviderConfig,
  settings: import("./types").CustomOpenAiWireSettings,
): Promise<boolean> {
  if (config.provider !== "custom_openai") {
    throw new Error("Wire settings are available only for Custom OpenAI-compatible providers.");
  }
  if (settings.customOutputTokenField !== undefined && settings.customOutputTokenField !== "max_tokens" && settings.customOutputTokenField !== "max_completion_tokens") {
    throw new Error("Invalid Custom OpenAI output-token wire setting.");
  }
  if (settings.customCompatibilityProfile !== "generic" && settings.customCompatibilityProfile !== "llama_cpp") {
    throw new Error("Invalid Custom OpenAI compatibility profile.");
  }
  if (typeof settings.customStreamingEnabled !== "boolean" || typeof settings.rvActivityHeaders !== "boolean" || typeof settings.stableViewerIdentity !== "boolean") {
    throw new Error("Invalid Custom OpenAI boolean wire setting.");
  }
  const changed = await repository.updateProviderCustomWireSettings(config.id, settings);
  if (changed) notifyProviderRoutesChanged();
  return changed;
}
