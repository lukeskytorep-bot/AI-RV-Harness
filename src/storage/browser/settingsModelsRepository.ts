import type { CustomOpenAiCompatibilityProfile, CustomOpenAiOutputTokenField, CustomOpenAiWireSettings, ProviderConfig, ProviderModel } from "../../providers/types";
import { applyReasoningRegistryToProviderModel } from "../../providers/modelReasoningRegistry";
import { customCompatibilityProfile } from "../../providers/customCompatibility";
import type { AppSettings } from "../../types";
import type { SettingsModelsRepository } from "../contracts/settingsModelsRepository";
import { nowIso } from "../repository";

const SETTINGS_KEY = "rvh.dev.settings";
const PROVIDERS_KEY = "rvh.dev.providers";
const MODELS_KEY = "rvh.dev.models";

function validateWireSettings(settings: CustomOpenAiWireSettings): CustomOpenAiWireSettings {
  if (settings.customOutputTokenField !== undefined && settings.customOutputTokenField !== "max_tokens" && settings.customOutputTokenField !== "max_completion_tokens") {
    throw new Error("Invalid Custom OpenAI output-token wire setting.");
  }
  if (settings.customCompatibilityProfile !== "generic" && settings.customCompatibilityProfile !== "llama_cpp") {
    throw new Error("Invalid Custom OpenAI compatibility profile.");
  }
  if (typeof settings.customStreamingEnabled !== "boolean" || typeof settings.rvActivityHeaders !== "boolean" || typeof settings.stableViewerIdentity !== "boolean") {
    throw new Error("Invalid Custom OpenAI boolean wire setting.");
  }
  return {
    ...(settings.customOutputTokenField !== undefined ? { customOutputTokenField: settings.customOutputTokenField } : {}),
    customStreamingEnabled: settings.customStreamingEnabled,
    customCompatibilityProfile: settings.customCompatibilityProfile,
    rvActivityHeaders: settings.rvActivityHeaders,
    stableViewerIdentity: settings.stableViewerIdentity,
  };
}

export interface BrowserSettingsModelsRepositoryDependencies {
  storage?: Storage;
  now?: typeof nowIso;
  clearProfileReferences: (removed: ProviderConfig, timestamp: string) => void;
}

export class BrowserSettingsModelsRepository implements SettingsModelsRepository {
  private readonly storage: Storage;

  constructor(private readonly dependencies: BrowserSettingsModelsRepositoryDependencies) {
    this.storage = dependencies.storage ?? localStorage;
  }

  private read<T>(key: string, fallback: T): T {
    try {
      const raw = this.storage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
      return fallback;
    }
  }

  private write<T>(key: string, value: T): void {
    this.storage.setItem(key, JSON.stringify(value));
  }

  async loadSettings(): Promise<Partial<AppSettings>> {
    return this.read<Partial<AppSettings>>(SETTINGS_KEY, {});
  }

  async saveSettings(settings: AppSettings): Promise<void> {
    this.write(SETTINGS_KEY, settings);
  }

  async listProviderConfigs(): Promise<ProviderConfig[]> {
    return this.read<ProviderConfig[]>(PROVIDERS_KEY, []).filter(p=>String(p.provider)!=="ollama_native").map(p => p.provider === "custom_openai" ? { ...p, customCompatibilityProfile: customCompatibilityProfile(p.customCompatibilityProfile) } : p).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async createProviderConfig(_input: Parameters<SettingsModelsRepository["createProviderConfig"]>[0]): Promise<ProviderConfig> {
    throw new Error("Provider connections and credential metadata require the desktop runtime.");
  }

  async updateProviderCredentialMetadata(_id: string, _credentialHint: string, _fingerprint: string): Promise<void> {
    throw new Error("Provider connections and credential metadata require the desktop runtime.");
  }

  async updateProviderCustomWireSettings(id: string, rawSettings: CustomOpenAiWireSettings): Promise<boolean> {
    const settings = validateWireSettings(rawSettings);
    const configs = await this.listProviderConfigs();
    const current = configs.find((item) => item.id === id);
    if (!current) throw new Error("Provider connection not found.");
    if (current.provider !== "custom_openai") throw new Error("Wire settings are available only for Custom OpenAI-compatible providers.");
    const unchanged =
      current.customOutputTokenField === settings.customOutputTokenField &&
      !!current.customStreamingEnabled === settings.customStreamingEnabled &&
      customCompatibilityProfile(current.customCompatibilityProfile) === settings.customCompatibilityProfile &&
      !!current.rvActivityHeaders === settings.rvActivityHeaders &&
      !!current.stableViewerIdentity === settings.stableViewerIdentity;
    if (unchanged) return false;
    const nextConfigs = configs.map((item) => {
      if (item.id !== id) return item;
      const next: ProviderConfig = {
        ...item,
        customStreamingEnabled: settings.customStreamingEnabled,
        customCompatibilityProfile: settings.customCompatibilityProfile,
        rvActivityHeaders: settings.rvActivityHeaders,
        stableViewerIdentity: settings.stableViewerIdentity,
      };
      if (settings.customOutputTokenField !== undefined) {
        next.customOutputTokenField = settings.customOutputTokenField;
      } else {
        delete next.customOutputTokenField;
      }
      return next;
    });
    this.write(PROVIDERS_KEY, nextConfigs);
    return true;
  }

  async updateProviderCustomOutputTokenField(id: string, field?: CustomOpenAiOutputTokenField): Promise<void> {
    const configs = await this.listProviderConfigs();
    const current = configs.find((item) => item.id === id);
    if (!current) throw new Error("Provider connection not found.");
    if (current.provider !== "custom_openai") throw new Error("Output-token wire override is available only for Custom OpenAI-compatible providers.");
    this.write(PROVIDERS_KEY, configs.map((item) => item.id === id
      ? { ...item, ...(field ? { customOutputTokenField: field } : {}), ...(!field ? { customOutputTokenField: undefined } : {}) }
      : item));
  }

  async updateProviderCustomStreamingEnabled(id: string, enabled: boolean): Promise<void> {
    const configs = await this.listProviderConfigs();
    const current = configs.find((item) => item.id === id);
    if (!current) throw new Error("Provider connection not found.");
    if (current.provider !== "custom_openai") throw new Error("Streaming transport setting is available only for Custom OpenAI-compatible providers.");
    this.write(PROVIDERS_KEY, configs.map((item) => item.id === id ? { ...item, customStreamingEnabled: enabled } : item));
  }
  async updateProviderRvActivityHeaders(id: string, enabled: boolean): Promise<void> {
    const configs = await this.listProviderConfigs();
    const current = configs.find((item) => item.id === id);
    if (!current) throw new Error("Provider connection not found.");
    if (current.provider !== "custom_openai") throw new Error("RV activity setting is available only for Custom OpenAI-compatible providers.");
    this.write(PROVIDERS_KEY, configs.map((item) => item.id === id ? { ...item, rvActivityHeaders: enabled } : item));
  }
  async updateProviderStableViewerIdentity(id: string, enabled: boolean): Promise<void> {
    const configs = await this.listProviderConfigs();
    const current = configs.find((item) => item.id === id);
    if (!current) throw new Error("Provider connection not found.");
    if (current.provider !== "custom_openai") throw new Error("Stable Viewer identity setting is available only for Custom OpenAI-compatible providers.");
    this.write(PROVIDERS_KEY, configs.map((item) => item.id === id ? { ...item, stableViewerIdentity: enabled } : item));
  }

  async updateProviderCustomCompatibilityProfile(id: string, profile: CustomOpenAiCompatibilityProfile): Promise<void> {
    const value = customCompatibilityProfile(profile);
    const configs = await this.listProviderConfigs();
    const current = configs.find(item => item.id === id);
    if (!current) throw new Error("Provider connection not found.");
    if (current.provider !== "custom_openai") throw new Error("Compatibility profile is available only for Custom OpenAI-compatible providers.");
    this.write(PROVIDERS_KEY, configs.map(item => item.id === id ? { ...item, customCompatibilityProfile: value } : item));
  }

  async deleteProviderConfig(id: string): Promise<void> {
    const configs = await this.listProviderConfigs();
    const removed = configs.find((item) => item.id === id);
    this.write(PROVIDERS_KEY, configs.filter((item) => item.id !== id));
    this.write(MODELS_KEY, this.read<ProviderModel[]>(MODELS_KEY, []).filter((item) => item.providerConfigId !== id));
    if (removed) this.dependencies.clearProfileReferences(removed, (this.dependencies.now ?? nowIso)());
  }

  async updateProviderConnectionStatus(id: string, status: "ok" | "error", error?: string): Promise<void> {
    const timestamp = (this.dependencies.now ?? nowIso)();
    this.write(PROVIDERS_KEY, (await this.listProviderConfigs()).map((item) =>
      item.id === id ? { ...item, lastTestedAt: timestamp, lastStatus: status, lastError: error, updatedAt: timestamp } : item,
    ));
  }

  async listProviderModels(providerConfigId?: string): Promise<ProviderModel[]> {
    return this.read<ProviderModel[]>(MODELS_KEY, [])
      .filter((item) => !providerConfigId || item.providerConfigId === providerConfigId)
      .map(applyReasoningRegistryToProviderModel)
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  async replaceProviderModels(providerConfigId: string, models: ProviderModel[]): Promise<void> {
    const current = this.read<ProviderModel[]>(MODELS_KEY, []);
    const favorites = new Set(current.filter((item) => item.providerConfigId === providerConfigId && item.favorite).map((item) => item.modelId));
    const otherProviders = current.filter((item) => item.providerConfigId !== providerConfigId);
    this.write(MODELS_KEY, [...otherProviders, ...models.map((model) => ({ ...model, favorite: Boolean(model.favorite || favorites.has(model.modelId)) }))]);
  }

  async setProviderModelFavorite(providerConfigId: string, modelId: string, favorite: boolean): Promise<void> {
    this.write(MODELS_KEY, this.read<ProviderModel[]>(MODELS_KEY, []).map((model) =>
      model.providerConfigId === providerConfigId && model.modelId === modelId ? { ...model, favorite } : model,
    ));
  }

  async clearProviderModelCache(): Promise<void> {
    this.write(MODELS_KEY, []);
  }
}
