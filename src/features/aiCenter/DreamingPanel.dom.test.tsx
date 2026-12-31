// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { AiIdentity } from "../../aiCenter/types";
import { prepareDreaming, startPreparedDreaming } from "../../dreaming/prepare";
import * as dreamingHistory from "../../dreaming/history";
import * as reviewExecution from "../../dreaming/reviewExecution";
import type { DreamingRun } from "../../dreaming/run";
import type { AppRepository } from "../../storage/repository";
import { DreamingPanel } from "./DreamingPanel";

vi.mock("../../dreaming/prepare", () => ({
  prepareDreaming: vi.fn(),
  startPreparedDreaming: vi.fn(),
}));

it("requires a fresh dry run after a changed guide without asking for a language", async () => {
  const host = document.createElement("div");
  const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(host);
  let guideHash = "original";
  const persist = vi.fn();
  vi.mocked(prepareDreaming).mockImplementation(async () => ({
    blockers: [],
    selection: { selected: ["source"], excluded: [] },
    snapshot: { modelRoute: "provider/model" },
    preparation: {
      route: { provider: "custom_openai", streamingMode: "non_streaming" },
      memory: { fieldGuide: { capacityTokens: 2048, sha256: guideHash }, viewerNotes: { capacityTokens: 1024 } },
      resources: { sourceBatches: [], budgets: [{
        operation: "review", slot: 0, inputTokens: 4096, requiredContext: 16384,
        requestedOutputTokens: 8192, effectiveOutputTokens: 8192,
        verified: false, unconfirmedOutput: true,
        timeout: {
          timeoutClass: "analytical", firstEventTimeoutMs: 120_000, idleTimeoutMs: 120_000,
          absoluteEmergencyTimeoutMs: 1_800_000, nonStreamingTimeoutMs: 120_000,
        },
      }], maxReviewTurns: 4, maxDispatches: 12 },
    },
  }) as unknown as Awaited<ReturnType<typeof prepareDreaming>>);
  vi.mocked(startPreparedDreaming).mockImplementation(async (_input, preview) => {
    if (preview && preview.preparation.memory.fieldGuide.sha256 !== guideHash) throw new Error("Run inputs changed");
    persist();
    return { id: "saved" } as Awaited<ReturnType<typeof startPreparedDreaming>>;
  });
  const button = (text: string) => {
    const found = [...host.querySelectorAll("button")].find(item => item.textContent?.trim() === text);
    if (!found) throw new Error(`Missing button ${text}`);
    return found;
  };
  const click = async (label: string) => act(async () => { button(label).click(); });

  try {
    await act(async () => root.render(<DreamingPanel
      repository={{} as AppRepository} profile={{ id: "p", name: "Profile", createdAt: "t", updatedAt: "t" }}
      viewers={[{ id: "viewer", modelDisplayName: "Viewer" } as AiIdentity]}
      sessionLanguage="en" interfaceLanguage="en" timeoutMs={120_000}
    />));
    expect(host.querySelector('option[value="concepts"]')).toBeNull();
    expect(host.textContent).not.toContain("Reflection V2");
    expect(host.querySelector('ol[aria-label="Dreaming stages"]')?.children).toHaveLength(3);
    expect(host.querySelector('aside[aria-label="Dreaming history"]')).not.toBeNull();
    expect(host.querySelector('section[aria-label="Dreaming setup"]')).not.toBeNull();
    expect(button("Start").disabled).toBe(false);
    await click("Dry run");
    expect(host.querySelector('section[aria-label="Dry run result"]')).not.toBeNull();
    expect(host.textContent).not.toContain("Output is capped at the reported maximum");
    expect(host.textContent).not.toContain("16,384 tokens when unknown");
    expect(host.textContent).toContain("The output limit is unknown and the provider may reject the request.");
    expect(host.textContent).toContain("8,192 / 8,192");
    expect([...host.querySelectorAll("details")].every(item => !item.open)).toBe(true);
    expect(host.textContent).not.toContain("Use guide");
    expect(button("Start").disabled).toBe(false);

    guideHash = "changed";
    await click("Start");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Run inputs changed");
    await click("Dry run");
    expect(persist).not.toHaveBeenCalled();

    await click("Start");
    expect(persist).toHaveBeenCalledOnce();
    await act(async () => root.render(<DreamingPanel key="openrouter"
      repository={{} as AppRepository} profile={{ id: "p", name: "Profile", createdAt: "t", updatedAt: "t" }}
      viewers={[{ id: "viewer", provider: "openrouter", modelDisplayName: "Viewer" } as AiIdentity]}
      sessionLanguage="en" interfaceLanguage="en" timeoutMs={120_000}
    />));
    expect(button("Start").disabled).toBe(false);
    await click("Start");
    expect(persist).toHaveBeenCalledTimes(2);
    expect(startPreparedDreaming).toHaveBeenLastCalledWith(expect.anything(), undefined);
  } finally {
    await act(async () => root.unmount());
    environment.IS_REACT_ACT_ENVIRONMENT = previous;
    vi.resetAllMocks();
  }
});

it.each(["conflict", "failed"] as const)("opens and cancels a saved %s without dispatch", async state => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  const conflict = { stage: "viewer_notes", detectedAt: "2026-12-01T22:00:00Z", changes: [
    { field: "guideId", expected: "original guide", observed: "new guide" },
  ] } as const;
  const run: DreamingRun = {
    id: "run", revision: 1, createdAt: "2026-12-01T22:00:00Z", scope: { profileId: "p", viewerId: "viewer" },
    phase: "paused", attempts: [], snapshotSha256: "a".repeat(64), owner: null, ownerEpoch: 1, expiresAt: 0,
    snapshot: { version: 1, language: "en", modelRoute: "provider/model", sources: [], fieldGuideVersionId: null, viewerNotesVersionId: null },
  };
  const inspect = vi.spyOn(dreamingHistory, "inspectDreamingRun").mockImplementation(async (_input, run) => ({
    run, state: run.phase === "cancelled" ? "cancelled" : state, canCancel: run.phase !== "cancelled", retry: undefined,
    review: state === "failed" ? { state: "failed", failureReason: "invalid_json", turn: 0, slot: 1, batch: 0, summaries: [], reads: [], suppliedSessions: new Set<string>() } : undefined,
    memory: state === "conflict" ? { state: "conflict", stage: "viewer_notes", results: {},
      conflict: { ...conflict, changes: [...conflict.changes] } } : undefined,
  }));
  const execute = vi.spyOn(reviewExecution, "executeDreamingReview");
  const cancel = vi.fn(async () => { run.phase = "cancelled"; });
  const repository = { dreaming: { list: async () => [run], get: async () => run, cancel } } as unknown as AppRepository;
  const button = (label: string) => [...host.querySelectorAll("button")].find(item => item.textContent?.trim() === label);
  try {
    await act(async () => root.render(<DreamingPanel
      repository={repository} profile={{ id: "p", name: "Profile", createdAt: "t", updatedAt: "t" }}
      viewers={[{ id: "viewer", modelDisplayName: "Viewer" } as AiIdentity]}
      sessionLanguage="en" interfaceLanguage="en" timeoutMs={120_000}
    />));
    await act(async () => button("Open")!.click());
    const detailText = state === "conflict" ? "original guide → new guide" : "invalid_json · Attempts used 2/2";
    expect(host.textContent).toContain(detailText);
    expect(button("Resume")).toBeUndefined();
    expect(execute).not.toHaveBeenCalled();
    await act(async () => button("Cancel run")!.click());
    expect(cancel).toHaveBeenCalledWith(run.scope, "run", 1);
    expect(host.textContent).toContain("Cancelled");
    expect(host.textContent).toContain(detailText);
    expect(button("Cancel run")).toBeUndefined();
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    inspect.mockRestore();
    execute.mockRestore();
    environment.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});
