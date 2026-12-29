import type { CustomOpenAiCompatibilityProfile, CustomOpenAiOutputTokenField, CustomOpenAiWireSettings, ProviderConfig, ProviderKind, ProviderModel } from "../../providers/types";
import { applyReasoningRegistryToProviderModel } from "../../providers/modelReasoningRegistry";
import { customCompatibilityProfile } from "../../providers/customCompatibility";
import type { AppSettings } from "../../types";
import type { DatabaseTransactionStatement } from "../databaseNative";
import type { SettingsModelsRepository } from "../contracts/settingsModelsRepository";
import { nowIso } from "../repository";

type WriteResult = { rowsAffected: number };

const customOutputTokenFieldSettingKey = (providerConfigId: string) => `provider.customOutputTokenField.${providerConfigId}`;
const customStreamingEnabledSettingKey = (providerConfigId: string) => `provider.customStreamingEnabled.${providerConfigId}`;
const rvActivityHeadersSettingKey = (providerConfigId: string) => `provider.rvActivityHeaders.${providerConfigId}`;
const stableViewerIdentitySettingKey = (providerConfigId: string) => `provider.stableViewerIdentity.${providerConfigId}`;

type ProviderConfigRow = {
  id: string; provider: ProviderKind; label: string; credential_id: string; credential_hint: string | null;
  credential_fingerprint: string | null; base_url: string | null; custom_output_token_field: string | null; stable_viewer: string | null; rv_headers: string | null; custom_streaming_enabled: string | null; custom_compatibility_profile: string | null; enabled: number; last_tested_at: string | null;
  last_status: "ok" | "error" | null; last_error: string | null; created_at: string; updated_at: string;
};

type ProviderModelRow = {
  provider_config_id: string; provider: ProviderKind; model_id: string; display_name: string; route: string;
  capability_json: string; pricing_json: string; recommended: number; favorite: number; raw_metadata_json: string; refreshed_at: string;
};

export interface SqliteSettingsModelsRepositoryDependencies {
  select<T>(query: string, bindValues?: unknown[]): Promise<T>;
  executeWrite(query: string, bindValues?: unknown[]): Promise<WriteResult>;
  executeTransaction(statements: DatabaseTransactionStatement[]): Promise<unknown>;
  now?: typeof nowIso;
}

function parseCustomOutputTokenField(value: string | null | undefined): CustomOpenAiOutputTokenField | undefined {
  if (value == null) return undefined;
  if (value === "max_tokens" || value === "max_completion_tokens") return value;
  throw new Error("Invalid Custom OpenAI output-token wire setting.");
}

function mapProviderConfig(row: ProviderConfigRow): ProviderConfig {
  return {
    id: row.id, provider: row.provider, label: row.label, credentialId: row.credential_id,
    credentialHint: row.credential_hint ?? undefined, credentialFingerprint: row.credential_fingerprint ?? undefined,
    baseUrl: row.base_url ?? undefined, customOutputTokenField: parseCustomOutputTokenField(row.custom_output_token_field), ...(row.provider === "custom_openai" ? { ...(row.stable_viewer === "true" ? { stableViewerIdentity: true } : {}), rvActivityHeaders: row.rv_headers === "true", customStreamingEnabled: row.custom_streaming_enabled === "true", customCompatibilityProfile: customCompatibilityProfile(row.custom_compatibility_profile) } : {}), enabled: row.enabled === 1, lastTestedAt: row.last_tested_at ?? undefined,
    lastStatus: row.last_status ?? undefined, lastError: row.last_error ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function mapProviderModel(row: ProviderModelRow): ProviderModel {
  return applyReasoningRegistryToProviderModel({
    providerConfigId: row.provider_config_id, provider: row.provider, modelId: row.model_id, displayName: row.display_name,
    route: row.route, capabilities: JSON.parse(row.capability_json) as ProviderModel["capabilities"],
    pricing: JSON.parse(row.pricing_json) as ProviderModel["pricing"], recommended: row.recommended === 1,
    favorite: row.favorite === 1, rawMetadata: JSON.parse(row.raw_metadata_json) as ProviderModel["rawMetadata"], refreshedAt: row.refreshed_at,
  });
}

export class SqliteSettingsModelsRepository implements SettingsModelsRepository {
  constructor(private readonly dependencies: SqliteSettingsModelsRepositoryDependencies) {}

  async loadSettings(): Promise<Partial<AppSettings>> {
    const rows = await this.dependencies.select<{ key: string; value: string }[]>("SELECT key, value FROM app_settings WHERE key NOT GLOB 'rvh.think.v1:*' AND substr(key,1,27) <> 'rvh.research.evaluation.v1:'");
    const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    return {

      ...(values.interfaceLanguage ? { interfaceLanguage: values.interfaceLanguage as AppSettings["interfaceLanguage"] } : {}),
      ...(values.sessionLanguage ? { sessionLanguage: values.sessionLanguage as AppSettings["sessionLanguage"] } : {}),
      ...(values.theme ? { theme: values.theme as AppSettings["theme"] } : {}),
      ...(values.requestTimeoutMs ? { requestTimeoutMs: Number(values.requestTimeoutMs) } : {}),
      ...(values.maxRetries ? { maxRetries: Number(values.maxRetries) } : {}),
      ...(values.defaultMaxOutputTokens ? { defaultMaxOutputTokens: Number(values.defaultMaxOutputTokens) } : {}),
      ...(values.conversationOutputBudgetVersion ? { conversationOutputBudgetVersion: Number(values.conversationOutputBudgetVersion) } : {}),
      ...(values.conversationMaxOutputTokens ? { conversationMaxOutputTokens: Number(values.conversationMaxOutputTokens) } : {}),
      ...(values.rvSessionMaxOutputTokens ? { rvSessionMaxOutputTokens: Number(values.rvSessionMaxOutputTokens) } : {}),
      ...(values.defaultRevealSource ? { defaultRevealSource: values.defaultRevealSource as AppSettings["defaultRevealSource"] } : {}),
      ...(values.targetRepeatPolicy ? { targetRepeatPolicy: values.targetRepeatPolicy as AppSettings["targetRepeatPolicy"] } : {}),
      ...(values.sessionCodePrefix ? { sessionCodePrefix: values.sessionCodePrefix } : {}),
      ...(values.textScale ? { textScale: values.textScale as AppSettings["textScale"] } : {}),
      ...(values.animations ? { animations: values.animations === "true" } : {}),
      ...(values.trainingDirectory !== undefined ? { trainingDirectory: values.trainingDirectory } : {}),
      ...(values.telepathicStarterPackVersion !== undefined ? { telepathicStarterPackVersion: values.telepathicStarterPackVersion } : {}),
      ...(values.activeConversationWorkspaceId !== undefined ? { activeConversationWorkspaceId: values.activeConversationWorkspaceId } : {}),
      ...(values.activeRvWorkspaceId !== undefined ? { activeRvWorkspaceId: values.activeRvWorkspaceId } : {}),
    };
  }

  async saveSettings(settings: AppSettings): Promise<void> {
    const timestamp = (this.dependencies.now ?? nowIso)();
    await this.dependencies.executeTransaction(Object.entries(settings).filter(([key, value]) => key !== "retainThinking" && value !== undefined).map(([key, value]) => ({
      query: `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      values: [key, String(value), timestamp],
    })));
  }

  async listProviderConfigs(): Promise<ProviderConfig[]> {
    const rows = await this.dependencies.select<ProviderConfigRow[]>(
      `SELECT pc.id, pc.provider, pc.label, pc.credential_id, pc.credential_hint,
              cm.fingerprint AS credential_fingerprint, pc.base_url, wire.value AS custom_output_token_field, stable.value AS stable_viewer, rv.value AS rv_headers, stream.value AS custom_streaming_enabled, compat.value AS custom_compatibility_profile, pc.enabled, pc.last_tested_at, pc.last_status, pc.last_error,
              pc.created_at, pc.updated_at FROM provider_configs pc
         LEFT JOIN credentials_metadata cm ON cm.id = pc.credential_id
         LEFT JOIN app_settings wire ON pc.provider = 'custom_openai'
           AND wire.key = 'provider.customOutputTokenField.' || pc.id
         LEFT JOIN app_settings stable ON pc.provider = 'custom_openai' AND stable.key = 'provider.stableViewerIdentity.' || pc.id
         LEFT JOIN app_settings rv ON pc.provider = 'custom_openai' AND rv.key = 'provider.rvActivityHeaders.' || pc.id
         LEFT JOIN app_settings stream ON pc.provider = 'custom_openai'
           AND stream.key = 'provider.customStreamingEnabled.' || pc.id
         LEFT JOIN app_settings compat ON pc.provider = 'custom_openai'
           AND compat.key = 'provider.customCompatibilityProfile.' || pc.id
         WHERE pc.provider <> 'ollama_native'
         ORDER BY pc.updated_at DESC`,
    );
    return rows.map(mapProviderConfig);
  }

  async createProviderConfig(input: Parameters<SettingsModelsRepository["createProviderConfig"]>[0]): Promise<ProviderConfig> {
    if (input.provider !== "custom_openai" && input.customOutputTokenField) throw new Error("Output-token wire override is available only for Custom OpenAI-compatible providers.");
    const timestamp = (this.dependencies.now ?? nowIso)();
    const config: ProviderConfig = {
      id: input.id, provider: input.provider, label: input.label.trim(), credentialId: input.credentialId,
      credentialHint: input.credentialHint, credentialFingerprint: input.fingerprint, baseUrl: input.baseUrl?.trim() || undefined,
      ...(input.provider === "custom_openai" && input.customOutputTokenField ? { customOutputTokenField: input.customOutputTokenField } : {}),
      ...(input.provider === "custom_openai" ? { ...(input.stableViewerIdentity ? { stableViewerIdentity: true } : {}), ...(input.rvActivityHeaders ? { rvActivityHeaders: true } : {}), customStreamingEnabled: input.customStreamingEnabled ?? true, customCompatibilityProfile: customCompatibilityProfile(input.customCompatibilityProfile) } : {}),
      enabled: true, createdAt: timestamp, updatedAt: timestamp,
    };
    const statements: DatabaseTransactionStatement[] = [
      { query: `INSERT INTO credentials_metadata (id, provider, label, fingerprint, created_at, updated_at)
                VALUES ($1, $2, $3, $4, $5, $5)`, values: [input.credentialId, input.provider, config.label, input.fingerprint ?? null, timestamp] },
      { query: `INSERT INTO provider_configs
                (id, provider, label, credential_id, credential_hint, base_url, enabled, created_at, updated_at)
                VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $7)`,
        values: [config.id, config.provider, config.label, config.credentialId, config.credentialHint ?? null, config.baseUrl ?? null, timestamp] },
    ];
    if (config.customOutputTokenField) statements.push({
      query: `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      values: [customOutputTokenFieldSettingKey(config.id), config.customOutputTokenField, timestamp],
    });
    if (config.customStreamingEnabled !== undefined) statements.push({
      query: `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      values: [customStreamingEnabledSettingKey(config.id), String(config.customStreamingEnabled), timestamp],
    });
    if (config.rvActivityHeaders !== undefined) statements.push({
      query: `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      values: [rvActivityHeadersSettingKey(config.id), String(config.rvActivityHeaders), timestamp],
    });
    if (config.stableViewerIdentity !== undefined) statements.push({
      query: `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      values: [stableViewerIdentitySettingKey(config.id), String(config.stableViewerIdentity), timestamp],
    });
    if (input.customCompatibilityProfile !== undefined) {
      if (input.provider !== "custom_openai") throw new Error("Compatibility profile is available only for Custom OpenAI-compatible providers.");
      config.customCompatibilityProfile = customCompatibilityProfile(input.customCompatibilityProfile);
      statements.push({ query: "INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at", values: [`provider.customCompatibilityProfile.${config.id}`, config.customCompatibilityProfile, timestamp] });
    }
    if ((input.provider === "openrouter" || input.provider === "custom_openai") && input.keepThinking !== undefined) {
      statements.push({query:"INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        values:["provider.keepThinking."+input.id,String(input.keepThinking),timestamp]});
    }
    await this.dependencies.executeTransaction(statements);
    return config;
  }

  async updateProviderCredentialMetadata(id: string, credentialHint: string, fingerprint: string): Promise<void> {
    const rows = await this.dependencies.select<{ credential_id: string }[]>("SELECT credential_id FROM provider_configs WHERE id = $1 LIMIT 1", [id]);
    const credentialId = rows[0]?.credential_id;
    if (!credentialId) throw new Error("Provider connection not found.");
    const timestamp = (this.dependencies.now ?? nowIso)();
    await this.dependencies.executeTransaction([
      { query: `UPDATE provider_configs SET credential_hint = $1, last_status = NULL, last_error = NULL,
                last_tested_at = NULL, updated_at = $2 WHERE id = $3`, values: [credentialHint, timestamp, id] },
      { query: "UPDATE credentials_metadata SET fingerprint = $1, updated_at = $2 WHERE id = $3", values: [fingerprint, timestamp, credentialId] },
    ]);
  }

  async updateProviderCustomWireSettings(id: string, settings: CustomOpenAiWireSettings): Promise<boolean> {
    if (settings.customOutputTokenField !== undefined && settings.customOutputTokenField !== "max_tokens" && settings.customOutputTokenField !== "max_completion_tokens") {
      throw new Error("Invalid Custom OpenAI output-token wire setting.");
    }
    if (settings.customCompatibilityProfile !== "generic" && settings.customCompatibilityProfile !== "llama_cpp") {
      throw new Error("Invalid Custom OpenAI compatibility profile.");
    }
    if (typeof settings.customStreamingEnabled !== "boolean" || typeof settings.rvActivityHeaders !== "boolean" || typeof settings.stableViewerIdentity !== "boolean") {
      throw new Error("Invalid Custom OpenAI boolean wire setting.");
    }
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
    if (unchanged && settings.keepThinking === undefined) return false;
    const timestamp = (this.dependencies.now ?? nowIso)();
    const upsertSql = `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`;
    const statements: DatabaseTransactionStatement[] = unchanged ? [] : [
      settings.customOutputTokenField !== undefined
        ? { query: upsertSql, values: [customOutputTokenFieldSettingKey(id), settings.customOutputTokenField, timestamp] }
        : { query: "DELETE FROM app_settings WHERE key = $1", values: [customOutputTokenFieldSettingKey(id)] },
      { query: upsertSql, values: [stableViewerIdentitySettingKey(id), settings.stableViewerIdentity ? "true" : "false", timestamp] },
      { query: upsertSql, values: [rvActivityHeadersSettingKey(id), settings.rvActivityHeaders ? "true" : "false", timestamp] },
      { query: upsertSql, values: [customStreamingEnabledSettingKey(id), settings.customStreamingEnabled ? "true" : "false", timestamp] },
      { query: upsertSql, values: [`provider.customCompatibilityProfile.${id}`, settings.customCompatibilityProfile, timestamp] },
    ];
    if (settings.keepThinking !== undefined) statements.push({
      query:upsertSql,values:["provider.keepThinking."+id,String(settings.keepThinking),timestamp],
    });
    await this.dependencies.executeTransaction(statements);
    return true;
  }

  async updateProviderCustomOutputTokenField(id: string, field?: CustomOpenAiOutputTokenField): Promise<void> {
    const rows = await this.dependencies.select<{ provider: ProviderKind }[]>("SELECT provider FROM provider_configs WHERE id = $1 LIMIT 1", [id]);
    if (!rows[0]) throw new Error("Provider connection not found.");
    if (rows[0].provider !== "custom_openai") throw new Error("Output-token wire override is available only for Custom OpenAI-compatible providers.");
    const timestamp = (this.dependencies.now ?? nowIso)();
    const statements: DatabaseTransactionStatement[] = [];
    if (field) {
      statements.push({
        query: `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        values: [customOutputTokenFieldSettingKey(id), field, timestamp],
      });
    } else {
      statements.push({ query: "DELETE FROM app_settings WHERE key = $1", values: [customOutputTokenFieldSettingKey(id)] });
    }
    await this.dependencies.executeTransaction(statements);
  }

  async updateProviderCustomStreamingEnabled(id: string, enabled: boolean): Promise<void> {
    const rows = await this.dependencies.select<{ provider: ProviderKind }[]>("SELECT provider FROM provider_configs WHERE id = $1 LIMIT 1", [id]);
    if (!rows[0]) throw new Error("Provider connection not found.");
    if (rows[0].provider !== "custom_openai") throw new Error("Streaming transport setting is available only for Custom OpenAI-compatible providers.");
    const timestamp = (this.dependencies.now ?? nowIso)();
    await this.dependencies.executeTransaction([{ query: `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, values: [customStreamingEnabledSettingKey(id), enabled ? "true" : "false", timestamp] }]);
  }
  async updateProviderRvActivityHeaders(id: string, enabled: boolean): Promise<void> {
    const rows = await this.dependencies.select<{ provider: ProviderKind }[]>("SELECT provider FROM provider_configs WHERE id = $1 LIMIT 1", [id]);
    if (!rows[0]) throw new Error("Provider connection not found.");
    if (rows[0].provider !== "custom_openai") throw new Error("RV activity setting is available only for Custom OpenAI-compatible providers.");
    const timestamp = (this.dependencies.now ?? nowIso)();
    await this.dependencies.executeTransaction([{ query: `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, values: [rvActivityHeadersSettingKey(id), enabled ? "true" : "false", timestamp] }]);
  }
  async updateProviderStableViewerIdentity(id: string, enabled: boolean): Promise<void> {
    const rows = await this.dependencies.select<{ provider: ProviderKind }[]>("SELECT provider FROM provider_configs WHERE id = $1 LIMIT 1", [id]);
    if (!rows[0]) throw new Error("Provider connection not found.");
    if (rows[0].provider !== "custom_openai") throw new Error("Stable Viewer identity setting is available only for Custom OpenAI-compatible providers.");
    const timestamp = (this.dependencies.now ?? nowIso)();
    await this.dependencies.executeTransaction([{ query: `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, values: [stableViewerIdentitySettingKey(id), enabled ? "true" : "false", timestamp] }]);
  }

  async updateProviderCustomCompatibilityProfile(id: string, profile: CustomOpenAiCompatibilityProfile): Promise<void> {
    const value = customCompatibilityProfile(profile);
    const rows = await this.dependencies.select<{ provider: ProviderKind }[]>("SELECT provider FROM provider_configs WHERE id = $1 LIMIT 1", [id]);
    if (!rows[0]) throw new Error("Provider connection not found.");
    if (rows[0].provider !== "custom_openai") throw new Error("Compatibility profile is available only for Custom OpenAI-compatible providers.");
    const timestamp = (this.dependencies.now ?? nowIso)();
    await this.dependencies.executeTransaction([{ query: `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, $3)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, values: [`provider.customCompatibilityProfile.${id}`, value, timestamp] }]);
  }

  async deleteProviderConfig(id: string): Promise<void> {
    const rows = await this.dependencies.select<{ credential_id: string }[]>("SELECT credential_id FROM provider_configs WHERE id = $1", [id]);
    const credentialId = rows[0]?.credential_id;
    const statements: DatabaseTransactionStatement[] = [];
    if (credentialId) {
      statements.push({
        query: `UPDATE profiles
              SET credential_id = CASE WHEN credential_id = $1 THEN NULL ELSE credential_id END,
                  default_viewer_model_id = CASE WHEN credential_id = $1 THEN NULL ELSE default_viewer_model_id END,
                  default_viewer_reasoning_effort = CASE WHEN credential_id = $1 THEN NULL ELSE default_viewer_reasoning_effort END,
                  default_viewer_temperature = CASE WHEN credential_id = $1 THEN NULL ELSE default_viewer_temperature END,
                  default_viewer_custom_temperature_mode = CASE WHEN credential_id = $1 THEN NULL ELSE default_viewer_custom_temperature_mode END,
                  default_viewer_custom_reasoning_mode = CASE WHEN credential_id = $1 THEN NULL ELSE default_viewer_custom_reasoning_mode END,
                  default_monitor_provider_config_id = CASE WHEN default_monitor_provider_config_id = $2 THEN NULL ELSE default_monitor_provider_config_id END,
                  default_monitor_model_id = CASE WHEN default_monitor_provider_config_id = $2 THEN NULL ELSE default_monitor_model_id END,
                  default_judge_provider_config_id = CASE WHEN default_judge_provider_config_id = $2 THEN NULL ELSE default_judge_provider_config_id END,
                  default_judge_model_id = CASE WHEN default_judge_provider_config_id = $2 THEN NULL ELSE default_judge_model_id END,
                  updated_at = $3
            WHERE credential_id = $1 OR default_monitor_provider_config_id = $2 OR default_judge_provider_config_id = $2`,
        values: [credentialId, id, (this.dependencies.now ?? nowIso)()],
      });
    }
    statements.push({ query: "DELETE FROM app_settings WHERE key = $1", values: [customOutputTokenFieldSettingKey(id)] });
    statements.push({ query: "DELETE FROM app_settings WHERE key = $1", values: [customStreamingEnabledSettingKey(id)] });
    statements.push({ query: "DELETE FROM app_settings WHERE key = $1", values: [rvActivityHeadersSettingKey(id)] });
    statements.push({query:"DELETE FROM app_settings WHERE key = $1",values:["provider.keepThinking."+id]});
    statements.push({ query: "DELETE FROM app_settings WHERE key = $1", values: [stableViewerIdentitySettingKey(id)] });
    statements.push({ query: "DELETE FROM app_settings WHERE key = $1", values: [`provider.customCompatibilityProfile.${id}`] });
    statements.push({ query: "DELETE FROM provider_configs WHERE id = $1", values: [id] });
    if (credentialId) statements.push({ query: "DELETE FROM credentials_metadata WHERE id = $1", values: [credentialId] });
    await this.dependencies.executeTransaction(statements);
  }

  async updateProviderConnectionStatus(id: string, status: "ok" | "error", error?: string): Promise<void> {
    const timestamp = (this.dependencies.now ?? nowIso)();
    await this.dependencies.executeWrite(
      `UPDATE provider_configs SET last_tested_at = $1, last_status = $2, last_error = $3, updated_at = $1 WHERE id = $4`,
      [timestamp, status, error ?? null, id],
    );
  }

  async listProviderModels(providerConfigId?: string): Promise<ProviderModel[]> {
    const query = `SELECT provider_config_id, provider, model_id, display_name, route, capability_json,
                  pricing_json, recommended, favorite, raw_metadata_json, refreshed_at
             FROM model_registry${providerConfigId ? " WHERE provider_config_id = $1" : ""} ORDER BY display_name`;
    const rows = await this.dependencies.select<ProviderModelRow[]>(query, providerConfigId ? [providerConfigId] : undefined);
    return rows.map(mapProviderModel);
  }

  async replaceProviderModels(providerConfigId: string, models: ProviderModel[]): Promise<void> {
    const favorites = new Set((await this.dependencies.select<{ model_id: string }[]>(
      "SELECT model_id FROM model_registry WHERE provider_config_id = $1 AND favorite = 1", [providerConfigId],
    )).map((row) => row.model_id));
    const statements: DatabaseTransactionStatement[] = [{ query: "DELETE FROM model_registry WHERE provider_config_id = $1", values: [providerConfigId] }];
    for (const model of models) statements.push({
      query: `INSERT INTO model_registry
              (provider_config_id, provider, model_id, display_name, route, capability_json, pricing_json,
               recommended, favorite, raw_metadata_json, refreshed_at)
              VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      values: [model.providerConfigId, model.provider, model.modelId, model.displayName, model.route, JSON.stringify(model.capabilities),
        JSON.stringify(model.pricing), model.recommended ? 1 : 0, (model.favorite || favorites.has(model.modelId)) ? 1 : 0,
        JSON.stringify(model.rawMetadata), model.refreshedAt],
    });
    await this.dependencies.executeTransaction(statements);
  }

  async setProviderModelFavorite(providerConfigId: string, modelId: string, favorite: boolean): Promise<void> {
    await this.dependencies.executeWrite("UPDATE model_registry SET favorite = $1 WHERE provider_config_id = $2 AND model_id = $3", [favorite ? 1 : 0, providerConfigId, modelId]);
  }

  async clearProviderModelCache(): Promise<void> {
    await this.dependencies.executeWrite("DELETE FROM model_registry");
  }
}
