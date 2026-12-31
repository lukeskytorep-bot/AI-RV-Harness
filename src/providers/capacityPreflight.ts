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
  dreaming?: boolean;
}) {
  const { config, model, inputTokens, settings, requestedOutputTokens } = input;
  const envelope = createOpenRouterCapacityEnvelope({ estimatedInputTokens: inputTokens, settings });
  const requiredContext = config.provider === "openrouter"
    ? envelope.effectiveRequiredContext : inputTokens + requestedOutputTokens + ANALYTICAL_CONTEXT_SAFETY_TOKENS;
  const acceptsText = model.capabilities.inputModalities.includes("text") && model.capabilities.outputModalities.includes("text");
  let diagnostic: string | undefined;
  let routing: OpenRouterProviderRouting | undefined;
  const custom = config.provider === "custom_openai";
  const { contextTokens, maxOutputTokens, source } = model.capabilities;
  const contextFits = contextTokens !== undefined && Number.isSafeInteger(contextTokens) && contextTokens >= requiredContext;
  const outputFits = maxOutputTokens !== undefined && Number.isSafeInteger(maxOutputTokens) && maxOutputTokens >= requestedOutputTokens;
  let verified = config.provider !== "ollama_cloud" && config.provider !== "openrouter" && acceptsText
    && (source === "provider" || (custom && source === "compatibility")) && contextFits && outputFits;

  if (config.provider === "openrouter" && input.discover && acceptsText) {
    const result = await resolveOpenRouterRoutingDecision({
      providerConfigId: config.id, modelId: model.modelId, credentialScope: input.credentialScope,
      endpointScope: input.endpointScope, forceCapacityProtection: true, envelope, discover: input.discover,
      existingRouting: input.existingRouting, requireFreshDiscovery: input.requireFreshDiscovery,
    });
    if (input.dreaming) {
      const reasons = new Set(result.endpoints.flatMap(endpoint => endpoint.reasons));
      diagnostic = [result.metadataSource, ...reasons].join(" · ");
    }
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
  const effectiveOutputTokens = config.provider === "openrouter" && !verified && !input.dreaming ? null : settings.effective.maxOutputTokens ?? null;
  // Compatible endpoints can advertise a context window without an output ceiling.
  // Keep the full output reserve and let the endpoint enforce its undisclosed maximum.
  const unconfirmedOutput = custom && acceptsText && contextFits && maxOutputTokens === undefined
    && (source === "provider" || source === "compatibility")
    && effectiveOutputTokens === requestedOutputTokens;
  const unconfirmedContext = input.dreaming && custom && acceptsText && contextTokens === undefined
    && (maxOutputTokens === undefined || outputFits) && effectiveOutputTokens === requestedOutputTokens;
  return { ...(diagnostic ? { diagnostic } : {}), ...(unconfirmedContext ? { unconfirmedContext: true as const } : {}), requiredContext, effectiveOutputTokens, verified: verified && effectiveOutputTokens === requestedOutputTokens,
    ...(unconfirmedOutput ? { unconfirmedOutput: true as const } : {}), ...(routing ? { routing } : {}) };
}
