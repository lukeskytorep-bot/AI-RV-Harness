import { beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke, Channel: class {} }));
vi.mock("../storage", () => ({ isTauriRuntime: () => true }));
vi.mock("./debug", () => ({ recordProviderDebug: vi.fn(), detailedProviderDiagnosticsEnabled: () => false }));

import { getCopy } from "../i18n";
import { buildProfileAiConfiguration } from "../features/profiles/profileAiConfiguration";
import { profileGenerationDefaults, reasoningEffortForModel } from "../profileViewerDefaults";
import { assertResearchSamplingSupported } from "../research/samplingPolicy";
import type { Profile } from "../types";
import { normalizeModelDiscovery, resolveGenerationSettings } from "./capabilities";
import { providerChatAttempt } from "./native";
import { validateOpenRouterSamplingForProvider } from "./openRouterSamplingSettings";
import type { ProviderConfig, ReasoningEffort } from "./types";

const config: ProviderConfig = {
  id: "zai", provider: "zai", label: "Z.AI", credentialId: "key", enabled: true,
  createdAt: "now", updatedAt: "now",
};

const model = normalizeModelDiscovery(config, { data: [{ id: "glm-5.2" }] })[0];
const unknown = normalizeModelDiscovery(config, { data: [{ id: "glm-latest" }] })[0];
const context = { provider: "zai" } as const;

beforeEach(() => {
  bridge.invoke.mockReset();
  bridge.invoke.mockResolvedValue({ content: "ok", finish_reason: "stop", usage: {} });
});

async function send(settings: Parameters<typeof providerChatAttempt>[0]["settings"]) {
  await providerChatAttempt({ config, modelId: model.modelId, settings, messages: [{ role: "user", content: "test" }] });
  return bridge.invoke.mock.calls.find(([command]) => command === "provider_chat")?.[1]?.request;
}

describe("Z.AI direct transport", () => {
  const aliases: Array<[ReasoningEffort, ReasoningEffort]> = [
    ["minimal", "none"], ["low", "high"], ["medium", "high"], ["xhigh", "max"],
  ];

  it.each(aliases)("preserves archived %s and sends canonical %s for new and frozen settings", async (saved, expected) => {
    const requested = { reasoningEffort: saved };
    const resolved = resolveGenerationSettings(model.capabilities, requested, context);
    expect(resolved.requested).toEqual(requested);
    expect(resolved.effective).toEqual({ reasoningEffort: expected });
    expect(resolved.omitted).toEqual([]);
    expect(reasoningEffortForModel(model, saved)).toBe(expected);
    expect(profileGenerationDefaults({
      id: "profile", name: "Viewer", defaultViewerModelId: model.modelId, defaultViewerReasoningEffort: saved,
    } as Profile, model).reasoningEffort).toBe(expected);
    expect(await send(resolved)).toMatchObject({ reasoningEffort: expected });

    bridge.invoke.mockClear();
    const frozen = Object.freeze({ requested, effective: Object.freeze({ ...requested }), omitted: [] });
    expect(await send(frozen)).toMatchObject({ reasoningEffort: expected });
    expect(frozen.effective).toEqual(requested);
  });

  it("rejects a frozen alias that was dropped by the old resolver before IPC", async () => {
    await expect(send({
      requested: { reasoningEffort: "minimal" }, effective: {}, omitted: ["reasoningEffort"],
    })).rejects.toMatchObject({ details: { code: "configuration", phase: "before_dispatch" } });
    expect(bridge.invoke).not.toHaveBeenCalled();
  });

  it.each([
    [{ reasoningEffort: "minimal" }, { reasoningEffort: "high" }],
    [{ reasoningEffort: "none" }, {}],
    [{ topP: 0.8 }, {}],
    [{ topP: 0.8 }, { topP: 0.7 }],
    [{}, { topP: 0.8 }],
  ] as const)("rejects inconsistent Z.AI settings before IPC (%j, %j)", async (requested, effective) => {
    await expect(send({ requested, effective, omitted: [] }))
      .rejects.toMatchObject({ details: { code: "configuration", phase: "before_dispatch" } });
    expect(bridge.invoke).not.toHaveBeenCalled();
  });

  it("sends manual top_p, keeps Auto omitted and retains maxOutputTokens", async () => {
    const requested = { topP: 0.01, maxOutputTokens: 32768 };
    const wire = await send(resolveGenerationSettings(model.capabilities, requested, context));
    expect(wire).toMatchObject({ topP: 0.01, maxOutputTokens: 32768 });
    expect(wire.reasoningEffort).toBeUndefined();
    expect(wire.topK).toBeUndefined();
    expect(wire.seed).toBeUndefined();
    bridge.invoke.mockClear();
    const auto = await send(resolveGenerationSettings(model.capabilities, { maxOutputTokens: 32768 }, context));
    expect(auto.topP).toBeUndefined();
    expect(auto.reasoningEffort).toBeUndefined();
  });

  it("gates top_p and streaming by exact model and never enables other samplers", () => {
    expect(model.capabilities.supportsStreaming).toBe(true);
    expect(unknown.capabilities.supportsStreaming).toBe(false);
    expect(resolveGenerationSettings(unknown.capabilities, { topP: 0.8 }, context).omitted).toEqual(["topP"]);
    expect(resolveGenerationSettings(model.capabilities, { topP: 0, topK: 1, seed: 1 }, context).omitted)
      .toEqual(["topP", "topK", "seed"]);
    expect(() => assertResearchSamplingSupported({ topP: 0.8 }, [model])).not.toThrow();
    expect(() => assertResearchSamplingSupported({ topP: 0 }, [model])).toThrow(/0.01/);
    expect(() => assertResearchSamplingSupported({ topP: 0.8 }, [unknown])).toThrow(/unknown/);
    expect(() => validateOpenRouterSamplingForProvider("zai", { enabled: true, seed: 1 })).toThrow(/only top_p/);
  });

  it("builds profile settings for the selected model and rejects out-of-range values", () => {
    const save = (topP: number, viewer = model) => buildProfileAiConfiguration(
      getCopy("en"), config, viewer, "", "", "", "", "", [config], [viewer], { enabled: true, topP },
    );
    expect(save(0.8).defaultViewerOpenRouterSampling).toEqual({ enabled: true, topP: 0.8 });
    expect(() => save(0)).toThrow(/0.01/);
    expect(() => save(0.8, unknown)).toThrow();
  });
});
