import { streamingTransportMode } from "./effectiveRequestEnvelope";
import { createOpenRouterCapacityEnvelope, openRouterProviderSlugMatches, resolveOpenRouterRoutingDecision, type OpenRouterEndpointDiscovery } from "./openRouterEndpointCapability";
import { ANALYTICAL_CONTEXT_SAFETY_TOKENS } from "./outputRecovery";
import type { EffectiveGenerationSettings, OpenRouterProviderRouting, ProviderConfig, ProviderModel } from "./types";

export { streamingTransportMode };

/** Read-only capacity forecast. Actual dispatch still resolves the assembled request. */
export async function preflightProviderCapacity(input: {
  config: ProviderConfig;
  model: ProviderModel;
  settings: EffectiveGenerationSettings;
  inputTokens: number;
  requestedOutputTokens: number;
  credentialScope: string;
  endpointScope: string;
  discover?: OpenRouterEndpointDiscovery;
  existingRouting?: OpenRouterProviderRouting;
  requireFreshDiscovery?: boolean;
}) {
  const { config, model, inputTokens, settings, requestedOutputTokens } = input;
  const envelope = createOpenRouterCapacityEnvelope({ estimatedInputTokens: inputTokens, settings });
  const requiredContext = config.provider === "openrouter"
    ? envelope.effectiveRequiredContext : inputTokens + requestedOutputTokens + ANALYTICAL_CONTEXT_SAFETY_TOKENS;
  const acceptsText = model.capabilities.inputModalities.includes("text") && model.capabilities.outputModalities.includes("text");
  let routing: OpenRouterProviderRouting | undefined;
  let verified = config.provider !== "ollama_cloud" && config.provider !== "openrouter" && acceptsText
    && model.capabilities.source === "provider" && (model.capabilities.contextTokens ?? 0) >= requiredContext
    && (model.capabilities.maxOutputTokens ?? 0) >= requestedOutputTokens;

  if (config.provider === "openrouter" && input.discover && acceptsText) {
    const result = await resolveOpenRouterRoutingDecision({
      providerConfigId: config.id, modelId: model.modelId, credentialScope: input.credentialScope,
      endpointScope: input.endpointScope, forceCapacityProtection: true, envelope, discover: input.discover,
      existingRouting: input.existingRouting, requireFreshDiscovery: input.requireFreshDiscovery,
    });
    const selectors = result.mode === "normal"
      ? result.providerRouting?.only ?? result.endpoints.flatMap(endpoint => endpoint.routeTag ? [endpoint.routeTag] : [])
      : result.mode === "verified_fit" ? result.providerRouting?.only ?? [] : [];
    const only = [...new Set(selectors)].filter(selector => {
      const covered = result.endpoints.filter(endpoint => endpoint.routeTag && openRouterProviderSlugMatches(selector, endpoint.routeTag));
      return covered.length > 0 && covered.every(endpoint => endpoint.capacityState === "PROVEN_FIT");
    });
    routing = { ...result.providerRouting, only, allowFallbacks: true };
    verified = only.length > 0;
  }
  const effectiveOutputTokens = config.provider === "openrouter" && !verified ? null : settings.effective.maxOutputTokens ?? null;
  return { requiredContext, effectiveOutputTokens, verified: verified && effectiveOutputTokens === requestedOutputTokens, ...(routing ? { routing } : {}) };
}
