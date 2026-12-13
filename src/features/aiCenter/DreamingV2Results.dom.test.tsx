// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sha256Text } from "../../application/sha256";
import { canonicalDreamingJson, type DreamingV2Run, type HypothesisEvidence, type HypothesisRevision } from "../../dreaming/v2StorageContract";
import type { DreamingV2SettlementRow } from "../../storage/dreamingV2";
import type { AppRepository } from "../../storage/repository";
import { DreamingHypotheses, DreamingV2Results } from "./DreamingV2Results";

const hypothesis: HypothesisRevision = {
  id: "h-1", revision: 1, title: "Hypothesis", statement: "Statement", scopeOfClaim: "Scope",
  nextCheck: "Check", reason: "Reason", lifecycle: "open", assessment: "new",
};
const catalogue = { revision: 1, sha256: "", active: [hypothesis], terminal: [] };
const scope = { viewerId: "viewer", profileId: "p", modelRoute: "provider/model", language: "en" as const };
function row(runId: string, revision: HypothesisRevision, evidence: HypothesisEvidence[] = []): DreamingV2SettlementRow {
  return { runId, createdAt: "2026-01-01", payload: canonicalDreamingJson({ revisions: [revision], evidence }) } as DreamingV2SettlementRow;
}
function source(sessionId: string, eventId = sessionId, stance: HypothesisEvidence["stance"] = "support", sourceSha256 = "") {
  return { hypothesisId: hypothesis.id, sessionId, eventId, stance, sourceSha256, reason: eventId };
}
const rows = [row("run", hypothesis, ["present", "missing", "foreign", "failed"].map(id => source(id)))];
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
  const exactRows = [row("run", hypothesis, await Promise.all(
    ["present", "missing", "foreign", "deleted-event", "changed-event", "failed"].map(async id =>
      source(id, id, "support", await sha256Text(`original-${id}`)),
    ),
  ))];
  const getRvSession = vi.fn(async (id: string) => id === "missing" ? null : {
    profileId: id === "foreign" ? "another-profile" : "p", workspaceId: "workspace",
  });
  const listSessionEvents = vi.fn(async (id: string) => {
    if (id === "failed") throw new Error("storage");
    if (id === "deleted-event") return [];
    return [{ id, sessionId: id, eventType: "POST_REVEAL_ASSISTANT", role: "assistant",
      content: id === "changed-event" ? "changed" : `original-${id}` }];
  });
  const getSessionSnapshot = vi.fn(async (id: string) => ({
    sessionId: id, profileId: "p", workspaceId: "workspace", sessionLanguage: "en", modelRoute: scope.modelRoute,
    viewerNotes: { aiIdentityId: scope.viewerId },
  }));
  const repository = { getRvSession, listSessionEvents, getSessionSnapshot } as unknown as AppRepository;
  await act(async () => root.render(<DreamingHypotheses {...{ repository, scope, pl, catalogue, variant }} rows={exactRows} />));
  expect(getRvSession).not.toHaveBeenCalled();
  await expandSources();
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(host.textContent).toContain(pl ? "Źródło zweryfikowane." : "Source verified.");
  });
  const evidence = [...host.querySelectorAll(".dreaming-document li")].slice(-6);
  expect(evidence.map(row => row.querySelector("small:last-child")?.textContent)).toEqual([
    pl ? "Nie udało się sprawdzić źródła." : "Could not check the source.",
    ...Array(4).fill(pl ? "Źródło jest niedostępne." : "Source is unavailable."),
    pl ? "Źródło zweryfikowane." : "Source verified.",
  ]);
  expect(listSessionEvents.mock.calls.flat().sort()).toEqual(["changed-event", "deleted-event", "failed", "present"]);
  expect(getRvSession).toHaveBeenCalledTimes(6);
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

it("counts each session once, marks replay, and separates evidence after a material revision", async () => {
  const repository = { getRvSession: vi.fn(async () => null) } as unknown as AppRepository;
  const second = { ...hypothesis, revision: 2, assessment: "mixed" as const };
  const third = { ...second, revision: 3, statement: "Revised claim" };
  const firstRows = [
    row("initial", hypothesis, [
      source("s", "support"), source("s", "contradict", "contradict"), source("s", "ambiguous", "ambiguous"),
    ]),
    row("replay", second, [source("s", "support")]),
  ];
  const render = (active: HypothesisRevision, history: DreamingV2SettlementRow[]) =>
    root.render(<DreamingHypotheses repository={repository} scope={scope} pl={false}
      catalogue={{ ...catalogue, active: [active] }} rows={history} variant={2} />);
  await act(async () => render(second, firstRows));
  const card = host.querySelector("article")!;
  expect(card.textContent).toContain("Sessions with evidence for the current claim · 1");
  expect(card.textContent).toContain("Mixed · 1");
  expect(card.textContent).toContain("Repeated source");
  expect(card.textContent).toContain("Historical assessment");
  await act(async () => render(third, [...firstRows, row("revise", third, [source("s", "contradict", "support")])]));
  expect(card.textContent).toContain("Revised claim");
  expect(card.textContent).toContain("Support · 1");
  expect(card.textContent).toContain("Mixed · 0");
  expect(card.textContent).toContain("Contradiction · Revision 1 · Historical assessment");
  expect(card.textContent).toContain("Support · Revision 3 · Current assessment");
});

it.each(["archived", "rejected", "promoted"] as const)("shows the exact %s revision and the older run snapshot", async lifecycle => {
  const final = { ...hypothesis, revision: 2, lifecycle, statement: "Terminal claim", assessment: "unchanged" as const };
  const { id, revision, title } = final;
  const last = row("last", final, [
    source("s", "new evidence"), source("s", "first evidence", "support", "changed content hash"),
  ]);
  const detail = {
    run: { id: "last", snapshot: { hypotheses: catalogue } },
    settlements: [{ ...last, result: JSON.parse(last.payload) }],
  } as unknown as Parameters<typeof DreamingHypotheses>[0]["detail"];
  await act(async () => root.render(<DreamingHypotheses repository={{} as AppRepository} scope={scope} pl={false}
    catalogue={{ ...catalogue, active: [], terminal: [{ id, revision, title, lifecycle }] }}
    rows={[row("initial", hypothesis, [source("s", "first evidence")]), last]} detail={detail} variant={2} />));
  const resolved = [...host.querySelectorAll("button")].find(button => button.textContent?.startsWith("Resolved"))!;
  await act(async () => resolved.click());
  expect(host.querySelector("article")?.textContent).toContain("Terminal claim");
  expect(host.querySelector("article")?.textContent).toContain("Scope of claim Scope");
  expect(host.querySelector("article")?.textContent).toContain("To investigate Check");
  expect(host.querySelector("article")?.textContent).toContain("Revision 2");
  expect(host.textContent).toContain("Catalogue at the start of this run");
  expect(host.textContent).toContain("Hypothesis · Open · Revision 1");
  expect(host.textContent).toContain("New sources in this run · 1");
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

it("explains FIX5 evidence merging without treating a repeated session as an independent source", async () => {
  const raw = JSON.stringify({ version: 3, summary: "Review", candidates: [{
    key: "new-1", title: "Pattern", statement: "Claim", scopeOfClaim: "Scope", nextCheck: "Check", evidence: [
      { eventId: "e", stance: "support", reason: "One" }, { eventId: "e", stance: "support", reason: "Two" },
    ],
  }] });
  const run = { createdAt: "2026-01-01", snapshot: {
    sources: [{ eventId: "e", sessionId: "s" }], preparation: { resources: { evidenceMergeVersion: 1 } },
  }, attempts: [{ operation: "reflection", turn: 0, slot: 0, contractSha256: "c".repeat(64), outcome: {
    kind: "response_received", receipt: { text: raw }, validation: { kind: "accepted", acceptedSha256: "a".repeat(64),
      normalization: { version: 1, operations: ["evidence_merge"], rawSha256: "b".repeat(64), canonicalSha256: "d".repeat(64) } },
  } }] } as unknown as DreamingV2Run;
  await act(async () => root.render(<DreamingV2Results repository={{} as AppRepository} live={run} pl={false}
    busy={false} retryReason="" setRetryReason={vi.fn()} operationLabel={value => value}
    statusLabels={{ running: "Running" } as Parameters<typeof DreamingV2Results>[0]["statusLabels"]}
    onResume={vi.fn()} onCancel={vi.fn()} onApprove={vi.fn()} />));
  expect(host.textContent).toContain("Automatically combined evidence references: 1");
  expect(host.textContent).toContain("a repeated session does not become an independent source");
});
