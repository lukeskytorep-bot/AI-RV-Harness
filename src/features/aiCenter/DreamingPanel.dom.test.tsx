// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { AiIdentity } from "../../aiCenter/types";
import { prepareDreaming, startPreparedDreaming } from "../../dreaming/prepare";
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
    await click("Dry run");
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
