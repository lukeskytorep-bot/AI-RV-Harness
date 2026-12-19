import type { CustomOpenAiCompatibilityProfile, CustomOpenAiOutputTokenField, CustomOpenAiWireSettings, ProviderConfig, ProviderModel, CreateProviderConfigInput } from "../../providers/types";
import type { AppSettings } from "../../types";

/** Internal persistence contract for application settings and the provider/model registry. */
export interface SettingsModelsRepository {
  loadSettings(): Promise<Partial<AppSettings>>;
  saveSettings(settings: AppSettings): Promise<void>;
  listProviderConfigs(): Promise<ProviderConfig[]>;
  createProviderConfig(input: CreateProviderConfigInput): Promise<ProviderConfig>;
  updateProviderCredentialMetadata(id: string, credentialHint: string, fingerprint: string): Promise<void>;
  updateProviderCustomWireSettings(id: string, settings: CustomOpenAiWireSettings): Promise<boolean>;
  updateProviderCustomOutputTokenField(id: string, field?: CustomOpenAiOutputTokenField): Promise<void>;
  updateProviderCustomStreamingEnabled(id: string, enabled: boolean): Promise<void>;
  updateProviderRvActivityHeaders(id: string, enabled: boolean): Promise<void>;
  updateProviderStableViewerIdentity(id: string, enabled: boolean): Promise<void>;
  updateProviderCustomCompatibilityProfile(id: string, profile: CustomOpenAiCompatibilityProfile): Promise<void>;
  deleteProviderConfig(id: string): Promise<void>;
  updateProviderConnectionStatus(id: string, status: "ok" | "error", error?: string): Promise<void>;
  listProviderModels(providerConfigId?: string): Promise<ProviderModel[]>;
  replaceProviderModels(providerConfigId: string, models: ProviderModel[]): Promise<void>;
  setProviderModelFavorite(providerConfigId: string, modelId: string, favorite: boolean): Promise<void>;
  clearProviderModelCache(): Promise<void>;
}
