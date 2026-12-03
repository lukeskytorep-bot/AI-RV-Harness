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

it("requires a fresh PL/EN confirmation after a conflicting Start", async () => {
  const host = document.createElement("div");
  const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(host);
  const oldGuides = {
    pl: { id: "p1", contentSha256: "pl-hash", content: "Polski przewodnik" },
    en: { id: "e1", contentSha256: "first-hash", content: "First English guide" },
  };
  const newGuides = { ...oldGuides, en: { ...oldGuides.en, contentSha256: "changed-hash", content: "Changed English guide" } };
  let guides = oldGuides;
  const persist = vi.fn();
  vi.mocked(prepareDreaming).mockImplementation(async ({ chosenGuide }: Parameters<typeof prepareDreaming>[0]) => ({
    choice: { language: chosenGuide ?? "en", needsChoice: chosenGuide === undefined },
    guides,
    blockers: chosenGuide ? [] : ["guide_choice"],
    selection: { selected: ["source"], excluded: [] },
    snapshot: { modelRoute: "provider/model" },
    preparation: {
      memory: { fieldGuide: { capacityTokens: 2048 }, viewerNotes: { capacityTokens: 1024 } },
      resources: { sourceBatches: [], budgets: [], maxReviewTurns: 4, maxDispatches: 12 },
    },
  }) as unknown as Awaited<ReturnType<typeof prepareDreaming>>);
  vi.mocked(startPreparedDreaming).mockImplementation(async (_input, preview) => {
    if (preview.guides.en?.contentSha256 !== guides.en.contentSha256) throw new Error("Run inputs changed");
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
    expect(host.querySelector('ol[aria-label="Dreaming stages"]')?.children).toHaveLength(3);
    expect(host.querySelector('aside[aria-label="Dreaming history"]')).not.toBeNull();
    expect(host.querySelector('section[aria-label="Dreaming setup"]')).not.toBeNull();
    await click("Dry run");
    expect(host.querySelector('section[aria-label="Dry run result"]')).not.toBeNull();
    expect([...host.querySelectorAll("details")].every(item => !item.open)).toBe(true);
    expect(host.textContent).toContain("First English guide");
    expect(button("Start").disabled).toBe(true);
    await click("Use guide PL");
    expect(button("Start").disabled).toBe(false);

    guides = newGuides;
    await click("Start");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Run inputs changed");
    await click("Dry run");
    expect(prepareDreaming).toHaveBeenLastCalledWith(expect.objectContaining({ chosenGuide: undefined }));
    expect(host.textContent).toContain("Changed English guide");
    expect(button("Use guide PL")).toBeTruthy();
    expect(button("Use guide EN")).toBeTruthy();
    expect(button("Start").disabled).toBe(true);
    expect(persist).not.toHaveBeenCalled();

    await click("Use guide EN");
    await click("Start");
    expect(persist).toHaveBeenCalledOnce();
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
