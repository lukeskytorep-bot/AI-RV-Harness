import { beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke, Channel: class { onmessage?: unknown } }));
vi.mock("../storage", () => ({ isTauriRuntime: () => true }));
vi.mock("./debug", () => ({ recordProviderDebug: vi.fn(), detailedProviderDiagnosticsEnabled: () => false }));

import { normalizeModelDiscovery, resolveGenerationSettings } from "./capabilities";
import { providerChatAttempt } from "./native";
import { profileGenerationDefaults } from "../profileViewerDefaults";
import type { Profile } from "../types";
import type { ProviderConfig, GenerationSettings } from "./types";

const config: ProviderConfig = {
  id: "deepseek-direct", provider: "deepseek", label: "DeepSeek", credentialId: "key", enabled: true,
  createdAt: "now", updatedAt: "now",
};
const models = normalizeModelDiscovery(config, { data: [{ id: "deepseek-flash" }, { id: "deepseek-v4-pro" }, { id: "deepseek-chat" }] });
const flash = models.find((model) => model.modelId === "deepseek-flash")!;
const pro = models.find((model) => model.modelId === "deepseek-v4-pro")!;
const unknown = models.find((model) => model.modelId === "deepseek-chat")!;
const context = { provider: "deepseek" } as const;

beforeEach(() => {
  bridge.invoke.mockReset();
  bridge.invoke.mockResolvedValue({ content: "final", finish_reason: "stop", usage: {} });
});

async function send(model: typeof flash, settings: GenerationSettings) {
  const resolved = resolveGenerationSettings(model.capabilities, settings, context);
  await providerChatAttempt({ config, modelId: model.modelId, messages: [{ role: "user", content: "test" }], settings: resolved });
  return bridge.invoke.mock.calls.slice().reverse().find(([command]) => command === "provider_chat")?.[1]?.request;
}

describe("DIRECT-5 DeepSeek direct contract", () => {
  it("sets only exact-model verified reasoning options, keeping older IDs untouched", () => {
    expect(flash.capabilities.reasoning.efforts).toEqual(["none", "low", "high", "max"]);
    expect(pro.capabilities.reasoning.defaultEffort).toBe("high");
    expect(unknown.capabilities.reasoning.efforts).toEqual([]);
    expect(unknown.capabilities.reasoning.registryStatus).toBe("unknown");
    expect(unknown.modelId).toBe("deepseek-chat");
    expect(flash.capabilities.contextTokens).toBe(1_048_576);
  });
  it("preserves provider-default thinking, never invents OFF and never injects temperature", async () => {
    const request = await send(flash, { maxOutputTokens: 32768 });
    expect(request.reasoningEffort).toBeUndefined();
    expect(request.reasoningTransportKind).toBeUndefined();
    expect(request.temperature).toBeUndefined();
  });
  it("sends explicit disabled thinking and supported efforts with dedicated transport", async () => {
    const off = await send(flash, { reasoningEffort: "none", temperature: 0.9 });
    expect(off).toMatchObject({ reasoningEffort: "none", reasoningTransportKind: "enabled_boolean", reasoningTransportValue: "false", temperature: 0.9 });
    bridge.invoke.mockClear();
    const on = await send(flash, { reasoningEffort: "max", topP: 0.96 });
    expect(on).toMatchObject({ reasoningEffort: "max", reasoningTransportKind: "effort", reasoningTransportValue: "max", topP: 0.96 });
  });
  it("applies top_p only to Flash ON and V4 Pro OFF", async () => {
    expect((await send(pro, { reasoningEffort: "none", topP: 0.7 })).topP).toBe(0.7);
    expect((await send(flash, { topP: 0.95 })).topP).toBe(0.95);
  });
  it.each([
    [flash, { temperature: 0.8 }, /temperature/i],
    [flash, { reasoningEffort: "high", temperature: 0.8 }, /temperature/i],
    [flash, { reasoningEffort: "none", topP: 0.96 }, /top_p/i],
    [flash, { topP: 0.3 }, /0.95/],
    [pro, { topP: 0.8 }, /top_p/i],
    [flash, { topK: 0 }, /top_k/i],
    [pro, { seed: 1 }, /seed/i],
    [flash, { reasoningMaxTokens: 8192 }, /reasoning token budget/i],
    [flash, { reasoningEffort: "xhigh" }, /only reasoning/i],
    [unknown, { reasoningEffort: "none" }, /not verified/i],
  ] as const)("rejects ineffective explicit settings before transport", (model, settings, message) => {
    expect(() => resolveGenerationSettings(model.capabilities, settings, context)).toThrow(message);
    expect(bridge.invoke).not.toHaveBeenCalled();
  });
  it("blocks stored invalid reasoning before IPC without replacing it with provider-default Auto", async () => {
    for (const [model, effort] of [[flash, "medium"], [unknown, "none"]] as const) {
      const saved: Profile = { id: "p", name: "p", defaultViewerModelId: model.modelId, defaultViewerReasoningEffort: effort, createdAt: "now", updatedAt: "now" };
      const requested = profileGenerationDefaults(saved, model);
      expect(requested.reasoningEffort).toBe(effort);
      expect(() => resolveGenerationSettings(model.capabilities, requested, context)).toThrow();
      expect(bridge.invoke).not.toHaveBeenCalled();
    }
  });
  it("rejects stale frozen settings before IPC instead of silently degrading", async () => {
    await expect(providerChatAttempt({ config, modelId: flash.modelId, messages: [{ role: "user", content: "test" }], settings: {
      requested: { reasoningEffort: "none", maxOutputTokens: 1000 },
      effective: { maxOutputTokens: 1000 }, omitted: ["reasoningEffort"],
    } })).rejects.toMatchObject({ details: { code: "configuration", phase: "before_dispatch" } });
    expect(bridge.invoke).not.toHaveBeenCalled();
  });
  it("does not borrow the OpenRouter transport or change non-DeepSeek models", () => {
    const openrouter = normalizeModelDiscovery({ ...config, provider: "openrouter" }, { data: [{ id: "deepseek/deepseek-v4-pro", supported_parameters: ["reasoning"] }] })[0];
    expect(openrouter.capabilities.reasoning.registryStatus).toBe("known");
    expect(resolveGenerationSettings(openrouter.capabilities, { reasoningEffort: "xhigh" }, { provider: "openrouter" }).effective.reasoningEffort).toBe("xhigh");
  });
});
