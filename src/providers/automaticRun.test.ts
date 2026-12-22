import { beforeEach, expect, it, vi } from "vitest";
import { beginAutomaticRun } from "../application/automaticRun";
import { inheritAbortOwnership } from "../application/abortOwnership";
import { providerChatAttempt } from "./native";

const bridge = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke, Channel: class {} }));
vi.mock("../storage", () => ({ isTauriRuntime: () => true }));
vi.mock("./debug", () => ({ recordProviderDebug: vi.fn(), detailedProviderDiagnosticsEnabled: () => false }));

const url = "https://gateway.test/v1";
const idle = () => bridge.invoke.mock.calls.filter(([cmd]) => cmd === "provider_rv_idle");
beforeEach(() => {
  bridge.invoke.mockReset().mockResolvedValue({ content: "ok", finish_reason: "stop", usage: {} });
});
async function send(signal: AbortSignal, baseUrl = url, enabled = true, judge = false) {
  await providerChatAttempt({
    config: { provider: "custom_openai", id: "c", label: "gateway", enabled: true, baseUrl,
      credentialId: "key", createdAt: "now", updatedAt: "now", rvActivityHeaders: enabled },
    modelId: "test", settings: { requested: {}, effective: {}, omitted: [] },
    messages: [{ role: "user", content: "test" }], signal, rvActivity: judge ? undefined : "training",
  });
  return bridge.invoke.mock.calls.filter(([cmd]) => cmd === "provider_chat").at(-1)?.[1].request;
}
it("keeps overlapping loops busy through child requests, STOP and final review", async () => {
  const first = new AbortController(), second = new AbortController();
  const finish = beginAutomaticRun(first.signal), last = beginAutomaticRun(second.signal);
  const child = new AbortController();
  inheritAbortOwnership(child.signal, first.signal);
  for (let i = 0; i < 10; i++) expect(await send(child.signal)).toMatchObject({ rvRunBusy: true, rvTtt: "training" });
  expect(await send(second.signal, url + "/", true, true)).toMatchObject({ rvRunBusy: true, rvTtt: "unclassified" });
  first.abort();
  finish();
  expect(await send(second.signal)).toMatchObject({ rvRunBusy: true });
  expect(idle()).toHaveLength(0);
  last();
  last();
  await Promise.resolve();
  expect(idle()).toEqual([["provider_rv_idle", { credentialId: "key", baseUrl: url }]]);
});
it("leaves manual and opted-out connections alone", async () => {
  const controller = new AbortController();
  expect(await send(controller.signal)).not.toHaveProperty("rvRunBusy");
  const finish = beginAutomaticRun(controller.signal);
  const request = await send(controller.signal, url, false);
  expect(request).not.toHaveProperty("rvRunBusy");
  expect(request).not.toHaveProperty("rvTtt");
  finish();
  await Promise.resolve();
  expect(idle()).toHaveLength(0);
});
it("releases each server once and tolerates a failed idle before restart", async () => {
  const a = new AbortController(), b = new AbortController();
  const finish = beginAutomaticRun(a.signal);
  await send(a.signal);
  await send(a.signal, url + "/other");
  bridge.invoke.mockRejectedValueOnce(new Error("offline"));
  finish();
  const last = beginAutomaticRun(b.signal);
  expect(await send(b.signal)).toMatchObject({ rvRunBusy: true });
  expect(idle()).toHaveLength(2);
  last();
  await Promise.resolve();
  expect(idle()).toHaveLength(3);
});
