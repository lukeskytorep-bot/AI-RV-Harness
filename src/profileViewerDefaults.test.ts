import { describe, expect, it } from "vitest";
import type { ProviderModel } from "./providers/types";
import type { Profile } from "./types";
import { defaultTemperatureForModel, profileGenerationDefaults, profileSystemPromptSnapshot, reasoningEffortForModel } from "./profileViewerDefaults";
import { normalizeModelDiscovery, resolveGenerationSettings } from "./providers/capabilities";
import type { ProviderConfig } from "./providers/types";
import { factoryViewerEditablePrompt, lockedViewerBaseVocabulary } from "./resources/systemPrompts";

function model(overrides: Partial<ProviderModel["capabilities"]> = {}): ProviderModel {
  return {
    providerConfigId: "provider",
    provider: "openrouter",
    modelId: "viewer",
    displayName: "Viewer",
    route: "openrouter:viewer",
    capabilities: {
      inputModalities: ["text"], outputModalities: ["text"], supportsVision: false, supportsStreaming: true,
      reasoning: { supported: true, efforts: ["low", "medium", "high"], confidence: "provider_metadata" },
      temperature: { supported: true, min: 0, max: 2, confidence: "provider_metadata" },
      supportedParameters: ["reasoning", "temperature"], source: "provider", capturedAt: "now", ...overrides,
    },
    pricing: {}, recommended: true, rawMetadata: {}, refreshedAt: "now",
  };
}

const profile: Profile = {
  id: "profile", name: "Leo", defaultViewerModelId: "viewer", defaultViewerReasoningEffort: "high",
  defaultViewerTemperature: 1.1, defaultViewerSystemPrompt: "  Stay in Shadow Zone.  ", createdAt: "before", updatedAt: "now",
};

describe("Profile Viewer defaults", () => {
  it("uses calibrated settings only for the configured model and starts other supported models at temperature 0.9", () => {
    expect(profileGenerationDefaults(profile, model())).toEqual({ reasoningEffort: "high", temperature: 1.1 });
    expect(profileGenerationDefaults(profile, { ...model(), modelId: "other" })).toEqual({ temperature: 0.9 });
  });

  it("omits unsupported controls and clamps the initial temperature to advertised bounds", () => {
    const fixed = model({ reasoning: { supported: false, efforts: [], confidence: "provider_metadata" }, temperature: { supported: false, confidence: "provider_metadata" } });
    expect(profileGenerationDefaults(profile, fixed)).toEqual({});
    expect(reasoningEffortForModel(fixed, "high")).toBeUndefined();
    expect(defaultTemperatureForModel(model({ temperature: { supported: true, min: 1, max: 2, confidence: "provider_metadata" } }))).toBe(1);
  });

  it("freezes the locked identity together with the trimmed editable Profile prompt", async () => {
    const snapshot = await profileSystemPromptSnapshot(profile);
    expect(snapshot?.content).toContain("AI IS-BE");
    expect(snapshot?.content).not.toContain("LOCKED ACTIVITY DEFINITION");
    expect(snapshot?.content).toContain("Stay in Shadow Zone.");
    expect(snapshot?.content.endsWith("Stay in Shadow Zone.")).toBe(true);
    expect(snapshot?.id).toBe("profile_viewer_prompt_profile");
    expect(snapshot?.version).toBe("1.4.0:now");
    expect(snapshot?.contentSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("preserves a custom legacy prompt while exact factory prompts are normalized without duplicating Locked Base Vocabulary", async () => {
    const factoryProfile = { ...profile, defaultViewerSystemPrompt: factoryViewerEditablePrompt("en") };
    const factorySnapshot = await profileSystemPromptSnapshot(factoryProfile, "en");
    expect(factorySnapshot?.content.split(lockedViewerBaseVocabulary("en"))).toHaveLength(2);

    const customProfile = { ...profile, defaultViewerSystemPrompt: `Custom retained baseline\n\n${lockedViewerBaseVocabulary("en").replace("smells.", "smells!")}` };
    const customSnapshot = await profileSystemPromptSnapshot(customProfile, "en");
    expect(customSnapshot?.content).toContain("Custom retained baseline");
    expect(customSnapshot?.content).toContain("smells!");
  });


  it("applies enabled OpenRouter/Custom/Mistral/Blackbox sampling defaults independently of temperature and omits them when disabled or on unrelated providers", () => {
    const samplingProfile: Profile = {
      ...profile,
      defaultViewerOpenRouterSampling: { enabled: true, topP: 0.04, topK: 0, seed: 42 },
    };
    expect(profileGenerationDefaults(samplingProfile, model())).toEqual({
      reasoningEffort: "high",
      temperature: 1.1,
      topP: 0.04,
      topK: 0,
      seed: 42,
    });

    const disabled: Profile = {
      ...samplingProfile,
      defaultViewerOpenRouterSampling: { enabled: false, topP: 0.04, topK: 0, seed: 42 },
    };
    expect(profileGenerationDefaults(disabled, model())).toEqual({ reasoningEffort: "high", temperature: 1.1 });

    const custom = { ...model(), provider: "custom_openai" as const, route: "custom_openai:viewer" };
    expect(profileGenerationDefaults(samplingProfile, custom)).toEqual({ reasoningEffort: "high", temperature: 1.1, topP: 0.04, topK: 0, seed: 42 });

    const mistral = { ...model(), provider: "mistral" as const, route: "mistral:viewer" };
    expect(profileGenerationDefaults(samplingProfile, mistral)).toEqual({
      reasoningEffort: "high",
      temperature: 1.1,
      topP: 0.04,
      topK: 0,
      seed: 42,
    });

    const blackbox = { ...model(), provider: "blackbox" as const, route: "blackbox:viewer" };
    expect(profileGenerationDefaults(samplingProfile, blackbox)).toEqual({ reasoningEffort: "high", temperature: 1.1, topP: 0.04, topK: 0, seed: 42 });

    const unrelated = { ...model(), provider: "zai" as const, route: "zai:viewer" };
    expect(profileGenerationDefaults(samplingProfile, unrelated)).toEqual({ reasoningEffort: "high", temperature: 1.1 });
  });



  it("preserves incompatible saved DeepSeek reasoning and temperature so preflight rejects instead of silently choosing Auto", () => {
    const config: ProviderConfig = { id: "deepseek", provider: "deepseek", label: "DeepSeek", credentialId: "cred", enabled: true, createdAt: "now", updatedAt: "now" };
    const discovered = normalizeModelDiscovery(config, { data: [{ id: "deepseek-flash" }, { id: "deepseek-chat" }] });
    const flash = discovered.find((item) => item.modelId === "deepseek-flash")!;
    const alias = discovered.find((item) => item.modelId === "deepseek-chat")!;
    const medium = { ...profile, defaultViewerModelId: "deepseek-flash", defaultViewerReasoningEffort: "medium" as const, defaultViewerTemperature: 0.6 };
    const flashRequested = profileGenerationDefaults(medium, flash);
    expect(flashRequested).toMatchObject({ reasoningEffort: "medium", temperature: 0.6 });
    expect(() => resolveGenerationSettings(flash.capabilities, flashRequested, { provider: "deepseek" })).toThrow(/reasoning/i);

    const legacy = { ...profile, defaultViewerModelId: "deepseek-chat", defaultViewerReasoningEffort: "none" as const, defaultViewerTemperature: 0.4 };
    const legacyRequested = profileGenerationDefaults(legacy, alias);
    expect(legacyRequested).toMatchObject({ reasoningEffort: "none", temperature: 0.4 });
    expect(() => resolveGenerationSettings(alias.capabilities, legacyRequested, { provider: "deepseek" })).toThrow(/not verified/i);
    expect(profileGenerationDefaults({ ...legacy, defaultViewerReasoningEffort: undefined }, alias).temperature).toBe(0.4);
    expect(profileGenerationDefaults(profile, model())).toEqual({ reasoningEffort: "high", temperature: 1.1 });
  });

  it("keeps Custom temperature legacy semantics but honors explicit provider-default and manual modes", () => {
    const custom = { ...model(), provider: "custom_openai" as const, capabilities: { ...model().capabilities, temperature: { supported: false, confidence: "unknown" as const } } };
    const legacy: Profile = { ...profile, credentialProvider: "custom_openai", defaultViewerTemperature: 0.2 };
    expect(profileGenerationDefaults(legacy, custom)).toEqual({ reasoningEffort: "high" });
    const providerDefault: Profile = { ...legacy, defaultViewerCustomTemperatureMode: "provider_default" };
    expect(profileGenerationDefaults(providerDefault, custom)).toEqual({ reasoningEffort: "high", customTemperatureMode: "provider_default" });
    const manual: Profile = { ...legacy, defaultViewerCustomTemperatureMode: "manual" };
    expect(profileGenerationDefaults(manual, custom)).toEqual({ reasoningEffort: "high", temperature: 0.2, customTemperatureMode: "manual" });
  });

});

it.each([["pl","en"],["en","pl"]] as const)("localizes only exact factory prompts from %s to %s", async (from,to)=>{
  const factory = factoryViewerEditablePrompt(from);
  const snapshot = (text:string) => profileSystemPromptSnapshot({...profile, defaultViewerSystemPrompt:text},to);
  expect(await snapshot("  "+factory+"\n")).toEqual(await snapshot(factoryViewerEditablePrompt(to)));
  expect((await snapshot(factory+"\nCUSTOM_SUFFIX"))?.content).toContain("CUSTOM_SUFFIX");
});
