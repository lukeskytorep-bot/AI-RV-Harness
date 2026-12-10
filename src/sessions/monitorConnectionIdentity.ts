import { sha256Text } from "../application/sha256";
import type { ProviderConfig, ProviderModel } from "../providers/types";

/** A digest of the connection identity, not of its secret. Stored only for new sessions. */
export async function monitorConnectionIdentity(config: ProviderConfig): Promise<string> {
  return sha256Text(JSON.stringify({
    version: 1,
    providerConfigId: config.id,
    provider: config.provider,
    credentialId: config.credentialId,
    credentialFingerprint: config.credentialFingerprint ?? null,
    endpoint: config.baseUrl ?? null,
  }));
}

/**
 * Historic snapshots did not capture this digest. Preserve their original route-ID
 * compatibility policy; never pretend that the old endpoint can be verified.
 */
export async function assertCapturedMonitorConnection(
  captured: { connectionIdentitySha256?: string; providerConfigId?: string; provider?: ProviderConfig["provider"]; modelId?: string; modelRoute?: string },
  config: ProviderConfig,
  model?: ProviderModel,
): Promise<void> {
  // Legacy snapshots can lack some fields. Compare every captured field, but
  // never infer an absent historical endpoint or route from today's config.
  if (model && (
    (captured.connectionIdentitySha256 && (!captured.providerConfigId || !captured.provider || !captured.modelId || !captured.modelRoute)) ||
    (captured.providerConfigId !== undefined && captured.providerConfigId !== config.id) ||
    (captured.provider !== undefined && captured.provider !== config.provider) ||
    (captured.modelId !== undefined && captured.modelId !== model.modelId) ||
    (captured.modelRoute !== undefined && captured.modelRoute !== model.route) ||
    model.providerConfigId !== config.id || model.provider !== config.provider || !config.enabled
  )) {
    throw new Error("Resume must use the Monitor route captured in the Session Snapshot. Restore the original connection and model or start a new session.");
  }
  if (captured.connectionIdentitySha256 && captured.connectionIdentitySha256 !== await monitorConnectionIdentity(config)) {
    throw new Error("The captured Monitor endpoint or credential has changed. Restore the original connection or start a new session.");
  }
}
