// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { AiIdentity } from "../../aiCenter/types";
import { prepareDreaming, startPreparedDreaming } from "../../dreaming/prepare";
import * as v2History from "../../dreaming/v2History";
import * as v2Execution from "../../dreaming/v2Execution";
import type { DreamingV2Run } from "../../dreaming/v2StorageContract";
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
    if (preview.preparation.memory.fieldGuide.sha256 !== guideHash) throw new Error("Run inputs changed");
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

it("switches the preparation variant without generating and keeps V2 status distinct in history", async () => {
  const host = document.createElement("div");
  const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(host);
  const scope = { profileId: "p", viewerId: "viewer", language: "en", modelRoute: "provider/model" };
  const history = vi.fn(async () => ({ catalog: { active: [], terminal: [] }, rows: [] }));
  const list = vi.fn(async () => []);
  const claim = vi.fn();
  const repository = { dreaming: { list: async () => [] }, dreamingV2: { history, list, claim } } as unknown as AppRepository;
  try {
    await act(async () => root.render(<DreamingPanel repository={repository}
      profile={{ id: "p", name: "Profile", createdAt: "t", updatedAt: "t" }}
      viewers={[{ id: "viewer", modelDisplayName: "Viewer", modelRoute: scope.modelRoute } as AiIdentity]}
      sessionLanguage="en" interfaceLanguage="en" timeoutMs={120_000} />));
    const select = [...host.querySelectorAll("label")].find(label => label.textContent?.startsWith("Variant"))!.querySelector("select")!;
    expect(select.value).toBe("1");
    expect(host.querySelector('[aria-label="Dreaming stages"]')?.children).toHaveLength(3);
    await act(async () => {
      select.value = "2";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.querySelector('[aria-label="Dreaming stages"]')?.children).toHaveLength(4);
    expect(host.textContent).toContain("Two additional tasks. Up to 16 attempts.");
    expect(host.querySelector('[aria-label="Dreaming hypotheses"]')).not.toBeNull();
    expect(history).toHaveBeenCalledWith(scope);
    expect(list).toHaveBeenCalledWith(scope);
    expect(claim).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    environment.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

it("keeps V2 form choices across Viewers while switching history and resetting choices across profiles", async () => {
  const host = document.createElement("div");
  const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(host);
  const scope = { profileId: "p", viewerId: "viewer", language: "en", modelRoute: "provider/model" };
  const history = vi.fn(async () => ({ catalog: { active: [], terminal: [] }, rows: [] }));
  const list = vi.fn(async () => []);
  const claim = vi.fn();
  const repository = { dreaming: { list: async () => [] }, dreamingV2: { history, list, claim } } as unknown as AppRepository;
  try {
    const renderProfile = async (id: string) => {
      await act(async () => root.render(<DreamingPanel repository={repository}
        profile={{ id, name: "Profile", createdAt: "t", updatedAt: "t" }}
        viewers={["viewer", "other"].map(viewerId => ({
          id: viewerId, profileId: id, modelDisplayName: viewerId, modelRoute: scope.modelRoute,
        } as AiIdentity))}
        sessionLanguage="en" interfaceLanguage="en" timeoutMs={120_000} />));
    };
    const field = (name: string) => [...host.querySelectorAll("label")]
      .find(label => label.textContent?.startsWith(name))!.querySelector("select")!;
    const choose = async (name: string, value: string) => {
      await act(async () => {
        const select = field(name);
        select.value = value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
    };
    const choices = () => ["Variant", "Session language", "Sessions", "Field lexicon"].map(name => field(name).value);
    await renderProfile("p");
    await choose("Variant", "2");
    await choose("Session language", "pl");
    await choose("Sessions", "20");
    await choose("Field lexicon", "concepts");
    await choose("Viewer", "other");
    expect(choices()).toEqual(["2", "pl", "20", "concepts"]);
    const next = { ...scope, viewerId: "other", language: "pl" };
    expect(history).toHaveBeenLastCalledWith(next);
    expect(list).toHaveBeenLastCalledWith(next);
    await renderProfile("another-profile");
    expect(choices()).toEqual(["1", "en", "10", "full"]);
    expect(claim).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    environment.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

it("opens a saved V2 run without changing the new-run variant, approves without dispatch, and stops only an active run", async () => {
  const host = document.createElement("div");
  const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(host);
  const scope = { profileId: "p", viewerId: "viewer", language: "en", modelRoute: "provider/model" };
  let run = { id: "saved-v2", scope: { profileId: "p", viewerId: "viewer" }, createdAt: "2026-12-01", revision: 1,
    attempts: [], snapshot: { language: "en", modelRoute: scope.modelRoute, sources: [], preparation: { lexicon: { mode: "full" } } },
  } as unknown as DreamingV2Run;
  let state: v2History.DreamingV2State = "uncertain";
  const status = vi.spyOn(v2History, "dreamingV2State").mockImplementation(() => state);
  const inspect = vi.spyOn(v2History, "inspectDreamingV2Run").mockImplementation(async () => ({
    variant: 2, run, state, retry: state === "uncertain", canCancel: true,
    documents: [], review: undefined, analysis: undefined, reflection: undefined, settlements: [],
  }));
  const execute = vi.spyOn(v2Execution, "executeDreamingV2").mockImplementation(async ({ signal }) =>
    new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true })));
  const approveUnknown = vi.fn(async (_scope, _id, revision: number) => {
    expect(revision).toBe(run.revision);
    state = "paused";
    run = { ...run, revision: revision + 1 };
  });
  const cancel = vi.fn(async (_scope, _id, revision: number) => {
    expect(revision).toBe(run.revision);
    state = "cancelled";
    run = { ...run, revision: revision + 1 };
  });
  const repository = { dreaming: { list: async () => [] }, dreamingV2: {
    list: async () => [run], get: async () => run, approveUnknown, cancel,
    history: async () => ({ catalog: { active: [], terminal: [] }, rows: [] }),
  }, getExistingViewerNoteBundle: async () => null, getExistingFieldGuideBundle: async () => null } as unknown as AppRepository;
  const button = (label: string) => [...host.querySelectorAll("button")].find(item => item.textContent?.trim() === label);
  const click = async (label: string) => act(async () => { button(label)!.click(); });
  try {
    await act(async () => root.render(<DreamingPanel repository={repository}
      profile={{ id: "p", name: "Profile", createdAt: "t", updatedAt: "t" }}
      viewers={[{ id: "viewer", modelDisplayName: "Viewer", modelRoute: scope.modelRoute } as AiIdentity]}
      sessionLanguage="en" interfaceLanguage="en" timeoutMs={120_000} />));
    expect(button("STOP")).toBeUndefined();
    await click("Open");
    expect(host.querySelector('[aria-label="Dreaming stages"]')?.children).toHaveLength(4);
    expect([...host.querySelectorAll("label")].find(label => label.textContent?.startsWith("Variant"))?.querySelector("select")?.value).toBe("1");
    expect(execute).not.toHaveBeenCalled();
    const reason = host.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(reason, "Checked the provider");
      reason.dispatchEvent(new Event("input", { bubbles: true }));
    });
    run = { ...run, revision: 2 };
    await click("Approve one additional attempt");
    expect(approveUnknown).not.toHaveBeenCalled();
    await click("Open");
    const refreshedReason = host.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(refreshedReason, "Checked the provider");
      refreshedReason.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Approve one additional attempt");
    expect(approveUnknown).toHaveBeenCalledWith(scope, run.id, 2, "Checked the provider", undefined);
    expect(execute).not.toHaveBeenCalled();
    await click("Resume");
    expect(button("STOP")).toBeDefined();
    expect(execute).toHaveBeenCalledTimes(1);
    const signal = execute.mock.calls[0][0].signal!;
    await act(async () => root.render(<DreamingPanel repository={repository}
      profile={{ id: "p", name: "Profile", createdAt: "t", updatedAt: "t" }}
      viewers={[{ id: "other", modelRoute: "other" } as AiIdentity,
        { id: "viewer", modelDisplayName: "Viewer", modelRoute: scope.modelRoute } as AiIdentity]}
      sessionLanguage="en" interfaceLanguage="en" timeoutMs={120_000} />));
    expect(signal.aborted).toBe(false);
    await click("STOP");
    expect(signal.reason.source).toBe("user_stop");
    expect(button("STOP")).toBeUndefined();
    expect(button("Resume")).toBeDefined();
    await click("Resume");
    const closing = execute.mock.calls[1][0].signal!;
    await act(async () => root.render(<DreamingPanel repository={repository}
      profile={{ id: "p2", name: "Other", createdAt: "t", updatedAt: "t" }}
      viewers={[]} sessionLanguage="en" interfaceLanguage="en" timeoutMs={120_000} />));
    expect(closing.reason.source).toBe("panel_unmounted");
    await act(async () => root.render(<DreamingPanel repository={repository}
      profile={{ id: "p", name: "Profile", createdAt: "t", updatedAt: "t" }}
      viewers={[{ id: "viewer", modelDisplayName: "Viewer", modelRoute: scope.modelRoute } as AiIdentity]}
      sessionLanguage="en" interfaceLanguage="en" timeoutMs={120_000} />));
    await click("Open");
    run = { ...run, revision: 4 };
    cancel.mockImplementationOnce(async (_scope, _id, revision) => {
      expect(revision).toBe(4);
      run = { ...run, revision: 5 };
      throw new Error("Dreaming V2 progress changed. Reopen the run.");
    });
    await click("Cancel run");
    expect(host.textContent).toContain("Dreaming V2 progress changed");
    expect(state).toBe("paused");
    await click("Cancel run");
    expect(cancel).toHaveBeenLastCalledWith(scope, run.id, 5);
    expect(state).toBe("cancelled");
  } finally {
    await act(async () => root.unmount());
    status.mockRestore();
    inspect.mockRestore();
    execute.mockRestore();
    environment.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});
