import { beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke, Channel: class { onmessage?: unknown } }));
vi.mock("../storage", () => ({ isTauriRuntime: () => true }));
vi.mock("./debug", () => ({ recordProviderDebug: vi.fn(), detailedProviderDiagnosticsEnabled: () => false }));

import { normalizeModelDiscovery, resolveGenerationSettings } from "./capabilities";
import { executeProviderChat } from "./requestExecutor";
import { providerChatAttempt } from "./native";
import type { ProviderConfig, GenerationSettings } from "./types";

const config: ProviderConfig = {
  id: "openai-direct", provider: "openai", label: "OpenAI", credentialId: "key", enabled: true,
  createdAt: "now", updatedAt: "now",
};
import { streamingTransportMode } from "./effectiveRequestEnvelope";
const context = { provider: "openai" } as const;
const discover = (id: string) => normalizeModelDiscovery(config,{data:[{id}]})[0];
beforeEach(() => {
  bridge.invoke.mockReset();
  bridge.invoke.mockResolvedValue({ content: "final", finish_reason: "stop", usage: {} });
});

async function send(model: ReturnType<typeof discover>, settings: GenerationSettings) {
  const resolved = resolveGenerationSettings(model.capabilities, settings, context);
  await providerChatAttempt({ config, modelId: model.modelId, messages: [{ role: "user", content: "test" }], settings: resolved });
  return bridge.invoke.mock.calls.slice().reverse().find(([command]) => command === "provider_chat")?.[1]?.request;
}

describe("DIRECT-6 OpenAI Chat Completions", () => {
  it("uses Auto without inserting an effort or temperature and dispatches once", async () => {
    const req = await send(discover("gpt-5.4"), {topP:0.6});
    expect(req.topP).toBe(0.6);
    expect(req.temperature).toBeUndefined();
    expect(req.reasoningEffort).toBeUndefined();
    expect(bridge.invoke.mock.calls.filter(([cmd])=>cmd==="provider_chat")).toHaveLength(1);
  });
  it("keeps explicit none distinct from Auto",async()=>{
    expect(await send(discover("gpt-5.2"),{reasoningEffort:"none",temperature:0.4}))
      .toMatchObject({reasoningEffort:"none",temperature:0.4,reasoningTransportValue:"none"});
  });
  it("checks incompatible combinations before dispatch", async()=>{
    for (const settings of [{topK:1},{seed:2},{reasoningEffort:"minimal"},{reasoningEffort:"high",topP:0.7},{reasoningEffort:"low",temperature:0.4}] as GenerationSettings[])
      await expect(send(discover("gpt-5.4"),settings)).rejects.toThrow();
    expect(bridge.invoke).not.toHaveBeenCalled();
  });
  it("never guesses model suffixes or changes custom transport",()=>{
    expect(streamingTransportMode(config,"gpt-6.3-astra")).toBe("streaming");
    expect(streamingTransportMode(config,"gpt-5.4-other")).toBe("non_streaming");
    expect(streamingTransportMode({...config,provider:"custom_openai"},"gpt-5.4")).toBe("non_streaming");
    expect(discover("gpt-4.1").capabilities.maxOutputTokens).toBe(32768);
    expect(discover("gpt-4o").capabilities.reasoning.efforts).toEqual([]);
  });
  it("does not dispatch after STOP",async()=>{
    const m=discover("gpt-5.4");
    const controller=new AbortController();
    controller.abort();
    await expect(providerChatAttempt({config,modelId:m.modelId,signal:controller.signal,messages:[{role:"user",content:"test"}],settings:resolveGenerationSettings(m.capabilities,{},context)})).rejects.toThrow();
    expect(bridge.invoke).not.toHaveBeenCalled();
  });
});

import { profileGenerationDefaults } from "../profileViewerDefaults";
import { applyReasoningRegistryToProviderModel } from "./modelReasoningRegistry";
import type { Profile } from "../types";

describe("DIRECT-6 FIX-1 saved profiles", () => {
  const model = discover("gpt-5.4");
  const saved: Profile = {id:"p",name:"P",createdAt:"t",updatedAt:"t",credentialId:"c",
    credentialProvider:"openai", defaultViewerModelId:model.modelId,
    defaultViewerTemperature:0.7,defaultViewerReasoningEffort:"high"};
  it("allows reading incompatible settings but blocks dispatch",()=>{
    const settings = profileGenerationDefaults(saved,model);
    expect(settings).toMatchObject({temperature:0.7,reasoningEffort:"high"});
    expect(()=>resolveGenerationSettings(model.capabilities,settings,context)).toThrow();
  });
  it("preserves unsupported effort for manual correction",()=>{
    expect(profileGenerationDefaults({...saved,defaultViewerReasoningEffort:"minimal"},model).reasoningEffort).toBe("minimal");
  });
  it("isolates matching model names and other models",()=>{
    expect(profileGenerationDefaults({...saved,credentialProvider:"custom_openai"},model)).toEqual({});
    expect(profileGenerationDefaults(saved,discover("gpt-5.2"))).toEqual({});
  });
  it("refreshes cached limits and streaming",()=>{
    const cached={...model,capabilities:{...model.capabilities,supportsStreaming:false,maxOutputTokens:123}};
    expect(applyReasoningRegistryToProviderModel(cached).capabilities).toMatchObject({supportsStreaming:true,maxOutputTokens:128000});
  });
});

describe("DIRECT-6.1 exact GPT-6 Chat Completions routes", () => {
  for (const id of ["gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"]) {
    const canDisable = id !== "gpt-6.2-sol";
    it(id + " refreshes limits and only streams on exact direct routes", () => {
      const model = discover(id);
      const refreshed = applyReasoningRegistryToProviderModel({
        ...model, capabilities: {...model.capabilities, contextTokens: 123, maxOutputTokens: 123, supportsStreaming: false},
      });
      expect(refreshed.capabilities).toMatchObject({
        contextTokens: 1050000, maxOutputTokens: 128000, supportsStreaming: true,
        reasoning: { mandatory: !canDisable, efforts: [...(canDisable ? ["none"] : []), "low", "medium", "high", "xhigh"] },
      });
      expect(streamingTransportMode(config,id)).toBe("streaming");
      expect(streamingTransportMode(config,id+"-other")).toBe("non_streaming");
      expect(streamingTransportMode({...config,provider:"custom_openai"},id)).toBe("non_streaming");
    });
    it(id + " preserves Auto and explicit efforts", async () => {
      const model = discover(id);
      const auto = await send(model,{});
      expect(auto.reasoningEffort).toBeUndefined();
      expect(auto.topP).toBeUndefined();
      expect(auto.temperature).toBeUndefined();
      for (const effort of model.capabilities.reasoning.efforts) {
        expect(await send(model,{reasoningEffort:effort})).toMatchObject({
          reasoningEffort:effort, reasoningTransportValue:effort,
        });
      }
    });
    it(id + " rejects unregistered settings before native dispatch", async () => {
      const model = discover(id);
      const invalid: GenerationSettings[] = [{temperature:0.3},{topP:0.7},{topK:1},{seed:42},{reasoningEffort:"minimal"}];
      if (!canDisable) invalid.push({reasoningEffort:"none"});
      for (const settings of invalid) await expect(send(model,settings)).rejects.toThrow();
      expect(bridge.invoke).not.toHaveBeenCalled();
    });
  }
});

it.each([
  ["dreaming.review", true, "review"], ["dreaming.field_guide", true, "field_guide"],
  ["dreaming.viewer_notes", true, "viewer_notes"], ["dreaming.hypotheses_repair", true, "hypotheses_repair"],
  ["dreaming.review", false, undefined], ["dreaming.invalid", true, undefined],
  ["training.review", true, undefined], ["conversation", false, undefined],
] as const)("limits the OpenAI IPC marker to %s (advisory=%s)", async (operationId, dreamingAdvisory, expected) => {
  const maxOutputTokens = 49152;
  await executeProviderChat({ config, modelId: "gpt-4o", messages: [{ role: "user", content: "test" }],
    settings: { requested: { maxOutputTokens }, effective: { maxOutputTokens }, omitted: [] },
    operationId, dreamingAdvisory, configuredRetries: 0 });
  const calls = bridge.invoke.mock.calls.filter(([cmd]) => cmd === "provider_chat");
  expect(calls).toHaveLength(1);
  expect(calls[0][1].request.maxOutputTokens).toBe(maxOutputTokens);
  expect(calls[0][1].request.dreamingStage).toBe(expected);
});
