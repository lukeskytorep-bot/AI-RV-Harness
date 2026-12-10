import { describe, expect, it } from "vitest";
import type { ProviderConfig, ProviderModel } from "../providers/types";
import type { Profile } from "../types";
import { resolveMonitorProfileRoute } from "./monitorProfileRoute";

const now = "2026-12-10T00:00:00Z";
const config = (id: string, credentialId: string): ProviderConfig => ({ id, credentialId, provider: "openrouter", enabled: true, label: id, createdAt: now, updatedAt: now });
const model = (configId: string, modelId = "shared"): ProviderModel => ({
  providerConfigId: configId, provider: "openrouter", modelId, displayName: modelId, route: `openrouter:${modelId}`,
  pricing: {}, recommended: false, rawMetadata: {}, refreshedAt: now,
  capabilities: { inputModalities: ["text"], outputModalities: ["text"], supportsVision: false, supportsStreaming: true,
    reasoning: { supported: false, efforts: [], confidence: "unknown" }, temperature: { supported: false, confidence: "unknown" }, supportedParameters: [], source: "provider", capturedAt: now },
});
const profile = (id: string, credentialId: string): Profile => ({ id, name: id, credentialId, defaultViewerModelId: "shared", createdAt: now, updatedAt: now });

describe("Monitor profile route", () => {
  it("resolves the selected profile credential, even if the Viewer uses the same model on a different connection", () => {
    const providers = [config("viewer-conn", "viewer-secret"), config("monitor-conn", "monitor-secret")];
    const models = providers.map(p => model(p.id));
    expect(resolveMonitorProfileRoute(profile("monitor", "monitor-secret"), providers, models)).toEqual({ providerConfig: providers[1], model: models[1] });
    expect(resolveMonitorProfileRoute(profile("viewer", "viewer-secret"), providers, models)).toEqual({ providerConfig: providers[0], model: models[0] });
  });
  it("refuses an ambiguous duplicate model instead of choosing the first configuration", () => {
    const providers = [config("a", "shared-secret"), config("b", "shared-secret")];
    expect(resolveMonitorProfileRoute(profile("p", "shared-secret"), providers, providers.map(p => model(p.id))).unavailableReason).toBe("ambiguous_route");
  });
  it("refuses archived, disabled, missing, or foreign routes", () => {
    const provider = config("a", "secret");
    const p = profile("p", "secret");
    expect(resolveMonitorProfileRoute({ ...p, archivedAt: now }, [provider], [model("a")]).unavailableReason).toBe("archived");
    expect(resolveMonitorProfileRoute(p, [{ ...provider, enabled: false }], [model("a")]).unavailableReason).toBe("missing_model");
    expect(resolveMonitorProfileRoute(p, [provider], [model("foreign")]).unavailableReason).toBe("missing_model");
    expect(resolveMonitorProfileRoute({ ...p, defaultViewerModelId: undefined }, [provider], [model("a")]).unavailableReason).toBe("missing_model");
  });
});
