// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { canonicalDreamingJson, type DreamingV2Run, type HypothesisRevision } from "../../dreaming/v2StorageContract";
import type { DreamingV2SettlementRow } from "../../storage/dreamingV2";
import type { AppRepository } from "../../storage/repository";
import { DreamingHypotheses, DreamingV2Results } from "./DreamingV2Results";

const hypothesis: HypothesisRevision = {
  id: "h-1", revision: 1, title: "Hypothesis", statement: "Statement", scopeOfClaim: "Scope",
  nextCheck: "Check", reason: "Reason", lifecycle: "open", assessment: "new",
};
const catalogue = { revision: 1, sha256: "", active: [hypothesis], terminal: [] };
const rows = [{
  runId: "run", createdAt: "2026-01-01",
  payload: canonicalDreamingJson({
    revisions: [hypothesis],
    evidence: ["present", "missing", "foreign", "failed"].map(sessionId => ({
      hypothesisId: hypothesis.id, sessionId, eventId: sessionId, reason: sessionId,
    })),
  }),
}] as DreamingV2SettlementRow[];
const scope = { viewerId: "viewer", profileId: "p", modelRoute: "provider/model", language: "en" as const };
const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
let previous: boolean | undefined;
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  previous = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  environment.IS_REACT_ACT_ENVIRONMENT = previous;
});

async function expandSources() {
  const details = host.querySelector<HTMLElement & { open: boolean }>(".dreaming-document details")!;
  await act(async () => {
    details.open = true;
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

it.each([
  { pl: true, variant: 1 }, { pl: false, variant: 2 },
] as const)("checks sources on disclosure in variant $variant (PL: $pl) without a selected run", async ({ pl, variant }) => {
  const getRvSession = vi.fn(async (id: string) => {
    if (id === "failed") throw new Error("storage");
    if (id === "missing") return null;
    return { profileId: id === "present" ? "p" : "another-profile" };
  });
  const repository = { getRvSession } as unknown as AppRepository;
  await act(async () => root.render(<DreamingHypotheses {...{ repository, scope, pl, catalogue, rows, variant }} />));
  expect(getRvSession).not.toHaveBeenCalled();
  await expandSources();
  const evidence = [...host.querySelectorAll(".dreaming-document li")].slice(-4);
  expect(evidence.map(row => row.querySelector("small")?.textContent)).toEqual([
    pl ? "Nie udało się sprawdzić źródła." : "Could not check the source.",
    pl ? "Źródło jest niedostępne." : "Source is unavailable.",
    pl ? "Źródło jest niedostępne." : "Source is unavailable.",
    undefined,
  ]);
  expect(getRvSession).toHaveBeenCalledTimes(4);
});

it("discards source reads started for a previous profile", async () => {
  let complete: (result: null) => void = () => {};
  const old = new Promise(resolve => { complete = resolve; });
  const getRvSession = vi.fn().mockReturnValue(old);
  const repository = { getRvSession } as unknown as AppRepository;
  const render = (profileId: string) => root.render(<DreamingHypotheses repository={repository}
    scope={{ ...scope, profileId }} pl={false} catalogue={catalogue} rows={rows} variant={2} />);
  await act(async () => render("p"));
  await expandSources();
  expect(getRvSession).toHaveBeenCalledTimes(4);
  await act(async () => render("other"));
  await act(async () => complete(null));
  expect(host.textContent).not.toContain("Source is unavailable.");
});

it("shows usage for failed and saved attempts separately and marks unreported values", async () => {
  const run = {
    createdAt: "2026-01-01",
    attempts: [
      { operation: "review", turn: 1, slot: 0, outcome: { kind: "failed", reason: "output_limit",
        evidence: { usage: { outputTokens: 32768, costUsd: 0 } } } },
      { operation: "review", turn: 1, slot: 1, outcome: { kind: "response_received",
        receipt: { text: "saved answer", inputTokens: 120, outputTokens: 50 } } },
    ],
  } as unknown as DreamingV2Run;
  await act(async () => root.render(<DreamingV2Results repository={{} as AppRepository} live={run} pl={false}
    busy={false} retryReason="" setRetryReason={vi.fn()} operationLabel={value => value}
    statusLabels={{ running: "Running" } as Parameters<typeof DreamingV2Results>[0]["statusLabels"]}
    onResume={vi.fn()} onCancel={vi.fn()} onApprove={vi.fn()} />));
  const attempts = host.querySelectorAll("ol li");
  const values = (attempt: Element) => [...attempt.querySelectorAll("dd")].map(value => value.textContent);
  expect(values(attempts[0])).toEqual(["not reported", "32768", "0"]);
  expect(values(attempts[1])).toEqual(["120", "50", "not reported"]);
  expect(attempts[0].textContent).toContain("Output limit reached.");
});
