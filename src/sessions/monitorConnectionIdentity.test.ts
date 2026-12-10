import { describe, expect, it } from "vitest";
import { assertCapturedMonitorConnection, monitorConnectionIdentity } from "./monitorConnectionIdentity";
import type { ProviderConfig, ProviderModel } from "../providers/types";

const config = {
  id: "custom-monitor", provider: "custom_openai", label: "Monitor", enabled: true,
  credentialId: "cred-1", credentialFingerprint: "fingerprint-1", baseUrl: "https://server.example/v1",
} as ProviderConfig;

describe("captured Monitor connection identity", () => {
  it("binds a new snapshot to the credential and endpoint without storing a key", async () => {
    const identity = await monitorConnectionIdentity(config);
    expect(identity).toMatch(/^[a-f0-9]{64}$/);
    expect(identity).not.toContain(config.baseUrl!);
    await expect(assertCapturedMonitorConnection({ connectionIdentitySha256: identity }, config)).resolves.toBeUndefined();
    await expect(assertCapturedMonitorConnection({ connectionIdentitySha256: identity }, { ...config, baseUrl: "https://changed.example/v1" })).rejects.toThrow("endpoint or credential has changed");
    await expect(assertCapturedMonitorConnection({ connectionIdentitySha256: identity }, { ...config, credentialId: "cred-2" })).rejects.toThrow("endpoint or credential has changed");
    await expect(assertCapturedMonitorConnection({ connectionIdentitySha256: identity }, { ...config, credentialFingerprint: "fingerprint-2" })).rejects.toThrow("endpoint or credential has changed");
  });

  it("keeps explicit legacy compatibility for snapshots without an identity hash", async () => {
    await expect(assertCapturedMonitorConnection({}, { ...config, baseUrl: "https://changed.example/v1" })).resolves.toBeUndefined();
  });
  it("compares the complete captured route and checks every available legacy field", async () => {
    const model = { providerConfigId: config.id, provider: config.provider, modelId: "model-a", route: "custom_openai:model-a" } as ProviderModel;
    const legacy = { providerConfigId: config.id, provider: config.provider, modelId: model.modelId, modelRoute: model.route };
    const captured = { ...legacy, connectionIdentitySha256: await monitorConnectionIdentity(config) };
    await expect(assertCapturedMonitorConnection(captured, config, model)).resolves.toBeUndefined();
    await expect(assertCapturedMonitorConnection(captured, config, { ...model, modelId: "model-b", route: "custom_openai:model-b" })).rejects.toThrow("Monitor route captured");
    await expect(assertCapturedMonitorConnection(captured, config, { ...model, route: "custom_openai:other" })).rejects.toThrow("Monitor route captured");
    await expect(assertCapturedMonitorConnection(captured, { ...config, enabled: false }, model)).rejects.toThrow("Monitor route captured");
    await expect(assertCapturedMonitorConnection(captured, { ...config, baseUrl: "https://different.example" }, model)).rejects.toThrow("endpoint or credential has changed");
    await expect(assertCapturedMonitorConnection(legacy, config, { ...model, modelId: "model-b" })).rejects.toThrow("Monitor route captured");
    await expect(assertCapturedMonitorConnection({ providerConfigId: config.id, modelId: model.modelId }, config, model)).resolves.toBeUndefined();
    await expect(assertCapturedMonitorConnection({ ...captured, modelRoute: undefined }, config, model)).rejects.toThrow("Monitor route captured");
  });
});
