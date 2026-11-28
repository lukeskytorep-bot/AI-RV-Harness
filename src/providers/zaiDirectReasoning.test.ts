import { describe, expect, it } from "vitest";
import { normalizeModelDiscovery, resolveGenerationSettings } from "./capabilities";
import { applyModelReasoningRegistry, applyReasoningRegistryToProviderModel } from "./modelReasoningRegistry";
import type { ProviderConfig, ReasoningCapability, ReasoningEffort } from "./types";

const config: ProviderConfig = {
  id: "zai-direct", provider: "zai", label: "Z.AI", credentialId: "key", enabled: true,
  createdAt: "now", updatedAt: "now",
};

const stale: ReasoningCapability = {
  supported: true,
  efforts: ["none", "high", "xhigh"],
  confidence: "verified",
  registryVersion: "2.1.0",
  options: [{
    value: "xhigh", label: "XHIGH", verification: "registry", transport: { kind: "effort", value: "xhigh" },
  }],
};

function discovered(id: string) {
  return normalizeModelDiscovery(config, { data: [{ id }] })[0];
}

describe("Z.AI direct reasoning", () => {
  const documented: Array<[string, ReasoningEffort[], boolean]> = [
    ["glm-4.6", ["none", "high"], false],
    ["glm-4.7", ["none", "high"], false],
    ["glm-5", ["none", "high"], false],
    ["glm-5.1", ["none", "high"], false],
    ["glm-5.2", ["none", "high", "max"], false],
    ["glm-5.3", ["low", "high", "max"], true],
    ["glm-5.3-flash", ["low", "high", "max"], true],
    ["glm-5.3-flashx", ["low", "high", "max"], true],
    ["glm-5.3-flashx-legal", ["low", "high", "max"], true],
  ];

  it.each(documented)("applies exact controls to discovery and cached %s", (id, efforts, mandatory) => {
    const model = discovered(id);
    expect(model.capabilities.reasoning).toMatchObject({ efforts, mandatory, registryStatus: "known" });
    const cached = applyReasoningRegistryToProviderModel({
      ...model,
      capabilities: { ...model.capabilities, reasoning: stale },
    });
    expect(cached.capabilities.reasoning).toEqual(model.capabilities.reasoning);
  });

  it.each(["glm-latest", "glm-5.3-unknown", "z-ai/glm-5.3", "glm-5.4"])(
    "keeps %s on Auto even with stale metadata",
    (id) => {
      expect(applyModelReasoningRegistry("zai", id, stale)).toMatchObject({ efforts: [], options: [], registryStatus: "unknown" });
    },
  );

  it("resolves explicit mode and effort while keeping Auto empty", () => {
    const toggle = discovered("glm-4.7").capabilities;
    const mandatory = discovered("glm-5.3-flash").capabilities;
    const context = { provider: "zai" } as const;
    expect(resolveGenerationSettings(toggle, { reasoningEffort: "high" }, context).reasoningResolution?.transport)
      .toEqual({ kind: "enabled_boolean", value: "true" });
    expect(resolveGenerationSettings(toggle, { reasoningEffort: "none" }, context).reasoningResolution?.transport)
      .toEqual({ kind: "enabled_boolean", value: "false" });
    expect(resolveGenerationSettings(mandatory, { reasoningEffort: "low" }, context).reasoningResolution?.transport)
      .toEqual({ kind: "effort", value: "low" });
    expect(resolveGenerationSettings(mandatory, { reasoningEffort: "none" }, context)).toMatchObject({
      effective: {}, omitted: ["reasoningEffort"],
    });
    expect(resolveGenerationSettings(mandatory, { maxOutputTokens: 32768 }, context)).toMatchObject({
      effective: { maxOutputTokens: 32768 }, omitted: [],
    });
  });

  it("keeps the separate OpenRouter GLM-5.2 contract", () => {
    expect(applyModelReasoningRegistry("openrouter", "z-ai/glm-5.2", stale).efforts)
      .toEqual(["none", "high", "xhigh"]);
  });
});
