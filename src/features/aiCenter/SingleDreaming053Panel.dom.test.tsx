// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AiIdentity } from "../../aiCenter/types";
import type { AppRepository, SingleDreamingLegacySummary, SingleDreamingRecord } from "../../storage/repository";
import { prepareSingleDreaming053 } from "../../dreaming/prepareSingleDreaming053";
import { startSingleDreaming053 } from "../../dreaming/startSingleDreaming053";
import { executeSingleDreaming053 } from "../../dreaming/executeSingleDreaming053";
import { saveLegacyDreamingExport } from "../../exports/dreaming";
import { SingleDreaming053Panel } from "./SingleDreaming053Panel";

vi.mock("../../exports/dreaming", () => ({ saveLegacyDreamingExport: vi.fn() }));
vi.mock("../../dreaming/prepareSingleDreaming053", () => ({ prepareSingleDreaming053: vi.fn() }));
vi.mock("../../dreaming/startSingleDreaming053", () => ({ startSingleDreaming053: vi.fn() }));
vi.mock("../../dreaming/executeSingleDreaming053", () => ({ executeSingleDreaming053: vi.fn() }));

const profile = { id: "p", name: "Profile", createdAt: "t", updatedAt: "t" };
const viewers = ["a", "b"].map(id => ({
  id, profileId: profile.id, role: "viewer", routeStatus: "available",
})) as AiIdentity[];

function record(viewerId: string): SingleDreamingRecord {
  return {
    id: `run-${viewerId}`, scope: { profileId: profile.id, viewerId },
    snapshot: { version: 1, language: "en" }, snapshotSha256: "hash",
    revision: 1, createdAt: `date-${viewerId}`,
    progress: { phase: "paused", owner: null, ownerEpoch: 0, expiresAt: 0, attempts: [] },
  };
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.resetAllMocks();
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function open(
  read: NonNullable<AppRepository["listSingleDreaming053"]> = async () => [record("a")],
  readLegacy: NonNullable<AppRepository["listLegacyDreaming053"]> = async () => [],
) {
  const repository = {
    listSingleDreaming053: read,
    listLegacyDreaming053: readLegacy,
  } as unknown as AppRepository;
  return act(async () => root.render(<SingleDreaming053Panel repository={repository} profile={profile}
    viewers={viewers} sessionLanguage="en" interfaceLanguage="en" timeoutMs={1000} />));
}

function click(label: string) {
  const button = [...host.querySelectorAll("button")].find(element => element.textContent === label);
  expect(button).toBeDefined();
  return act(async () => button!.click());
}

it("retains a Dry Run preview when the action completes and polling resumes", async () => {
  vi.mocked(prepareSingleDreaming053).mockResolvedValue({
    selection: { selected: [] }, blockers: [], diagnostics: { route: "dry-run-route", budgets: [] },
  } as unknown as Awaited<ReturnType<typeof prepareSingleDreaming053>>);
  await open();
  await click("Dry Run");
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(host.querySelector('[aria-label="Dreaming preflight"]')?.textContent).toContain("dry-run-route");
});

it.each(["Start", "Resume"])("retains the %s result and run selection", async action => {
  vi.mocked(prepareSingleDreaming053).mockResolvedValue({
    selection: { selected: [] }, blockers: [], diagnostics: { route: "route", budgets: [] },
  } as unknown as Awaited<ReturnType<typeof prepareSingleDreaming053>>);
  vi.mocked(startSingleDreaming053).mockResolvedValue(record("a"));
  vi.mocked(executeSingleDreaming053).mockResolvedValue({
    version: 1, review: { state: "done" },
  } as Awaited<ReturnType<typeof executeSingleDreaming053>>);
  await open();
  await click(action);
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(host.textContent).toContain("Result: done");
  expect(host.querySelector('[aria-label="Run details"]')?.textContent).toContain("run-a");
});

it("retains the action error when a separate history error clears after polling", async () => {
  vi.mocked(executeSingleDreaming053).mockRejectedValue(new Error("execution failed"));
  const read = vi.fn<NonNullable<AppRepository["listSingleDreaming053"]>>()
    .mockResolvedValueOnce([record("a")])
    .mockRejectedValueOnce(new Error("history failed"))
    .mockResolvedValue([record("a")]);
  await open(read);
  await click("Resume");
  expect(host.textContent).toContain("execution failed");
  expect(host.textContent).toContain("history failed");
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(host.textContent).toContain("execution failed");
  expect(host.textContent).not.toContain("history failed");
});

it("ignores an earlier Viewer's history response after switching scope", async () => {
  let resolveFirst!: (rows: SingleDreamingRecord[]) => void;
  await open(({ viewerId }) => viewerId === "a"
    ? new Promise(resolve => { resolveFirst = resolve; })
    : Promise.resolve([record("b")]));
  const select = host.querySelector("select")!;
  await act(async () => {
    select.value = "b";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(host.textContent).toContain("date-b");
  await act(async () => resolveFirst([record("a")]));
  expect(host.textContent).toContain("date-b");
  expect(host.textContent).not.toContain("date-a");
});


it("exports the archived run without offering Resume or dispatching a request", async () => {
  const legacy: SingleDreamingLegacySummary = {
    id: "archive-a", scope: { profileId: profile.id, viewerId: "a" }, modelRoute: "provider/model",
    version: 2, language: "pl", createdAt: "t", revision: 1, phase: "paused", snapshotSha256: "hash",
  };
  await open(async () => [], async () => [legacy]);
  await click("Export");
  expect(saveLegacyDreamingExport).toHaveBeenCalledWith(expect.anything(), legacy, "Choose Dreaming export folder");
  expect([...host.querySelectorAll("button")].map(button => button.textContent)).not.toContain("Resume");
  expect(executeSingleDreaming053).not.toHaveBeenCalled();
});

it("passes the frozen historical proof to Resume for the selected Viewer", async () => {
  const legacy: SingleDreamingLegacySummary = {
    id: "archive-a", scope: { profileId: profile.id, viewerId: "a" }, modelRoute: "provider/model",
    version: 2, language: "pl", createdAt: "t", revision: 3, phase: "paused", snapshotSha256: "hash",
    resumeCandidate: true,
  };
  vi.mocked(executeSingleDreaming053).mockRejectedValue(new Error("Historical Dreaming memory proof changed."));
  await open(async () => [], async () => [legacy]);
  await click("Check and resume");
  expect(executeSingleDreaming053).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    runId: legacy.id, scope: legacy.scope, legacy,
  }));
  expect(host.textContent).toContain("Historical Dreaming memory proof changed.");
});
