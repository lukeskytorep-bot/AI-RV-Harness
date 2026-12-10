import type { Profile } from "../types";
import type { ProviderConfig, ProviderModel } from "../providers/types";

/** A Monitor profile selects only its connection and default Viewer model, never its memory or persona. */
export function resolveMonitorProfileRoute(profile: Profile, configs: ProviderConfig[], models: ProviderModel[]): {
  providerConfig: ProviderConfig | null;
  model: ProviderModel | null;
  unavailableReason?: "archived" | "missing_model" | "ambiguous_route";
} {
  if (profile.archivedAt) return { providerConfig: null, model: null, unavailableReason: "archived" };
  if (!profile.credentialId || !profile.defaultViewerModelId) return { providerConfig: null, model: null, unavailableReason: "missing_model" };
  const matching = models.flatMap((model) => {
    if (model.modelId !== profile.defaultViewerModelId) return [];
    const providerConfig = configs.find((config) => config.id === model.providerConfigId && config.credentialId === profile.credentialId && config.provider === model.provider && config.enabled);
    return providerConfig ? [{ model, providerConfig }] : [];
  });
  if (matching.length !== 1) return { providerConfig: null, model: null, unavailableReason: matching.length ? "ambiguous_route" : "missing_model" };
  return { ...matching[0] };
}
