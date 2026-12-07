import { expect, it } from "vitest";
import { normalizeModelDiscovery, resolveGenerationSettings } from "./capabilities";
import { preflightProviderCapacity } from "./capacityPreflight";
import type { ProviderConfig } from "./types";

const config: ProviderConfig = {
  id: "p", provider: "custom_openai", label: "Venice", credentialId: "test",
  baseUrl: "https://api.venice.ai/api/v1", enabled: true, createdAt: "t", updatedAt: "t",
};

it.each([
  { metadata: { model_spec: { availableContextTokens: 131072 } }, verified: false, unconfirmed: true },
  { metadata: { context_length: 131072, max_output_tokens: 65536 }, verified: true, unconfirmed: false },
  { metadata: { model_spec: { availableContextTokens: 8192 } }, verified: false, unconfirmed: false },
  { metadata: { context_length: 131072, max_output_tokens: 8192 }, verified: false, unconfirmed: false },
  { metadata: {}, verified: false, unconfirmed: false },
])("checks compatible model limits for $metadata", async ({ metadata, verified, unconfirmed }) => {
  const [model] = normalizeModelDiscovery(config, { data: [{ id: "test-model", ...metadata }] });
  const settings = resolveGenerationSettings(model.capabilities, { maxOutputTokens: 32768 }, { provider: config.provider });
  const result = await preflightProviderCapacity({ config, model, settings,
    inputTokens: 10000, requestedOutputTokens: 32768, credentialScope: "test", endpointScope: config.baseUrl ?? "",
  });
  expect(result.requiredContext).toBe(43792);
  expect(result.verified).toBe(verified);
  expect(result.unconfirmedOutput).toBe(unconfirmed ? true : undefined);
});

it("reads Venice-specific context metadata only on its official origin", () => {
  const payload = { data: [{ id: "test-model", model_spec: { availableContextTokens: 131072 } }] };
  expect(normalizeModelDiscovery(config, payload)[0].capabilities.contextTokens).toBe(131072);
  expect(normalizeModelDiscovery({ ...config, baseUrl: "https://api.venice.ai.example/v1" }, payload)[0].capabilities.contextTokens)
    .toBeUndefined();
});
