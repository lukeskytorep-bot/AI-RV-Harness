import type { DreamingV2Attempt } from "./v2StorageContract";

export class DreamingCancellation extends DOMException {
  constructor(readonly source: "user_stop" | "panel_unmounted") { super(source, "AbortError"); }
}

const causes = ["user_stop", "panel_unmounted", "stream_repetition_detected", "provider_timeout",
  "unknown", "provider_failure", "response_received"] as const;
export type DispatchDiagnostic = {
  version: 1;
  source: typeof causes[number];
  elapsedMs: number | null;
  providerOutcome: import("../providers/responseEvidence").ProviderDispatchOutcome;
  renewal: "none" | "ok" | "failed";
  retry: "eligible" | "blocked" | "approval" | "validation";
  rule: string | null;
  characters: number | null;
  requestId: string | null;
};

export function safeRequestId(value?: string) {
  return typeof value === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value) ? value : null;
}

export function assertDispatchDiagnostic(attempt: DreamingV2Attempt) {
  const outcome = attempt.outcome;
  const d = outcome?.diagnostic;
  if (d === undefined) return;
  const loop = d?.source === "stream_repetition_detected";
  const count = (n: number | null) => n !== null && Number.isSafeInteger(n) && n >= 0;
  if (!d || d.version !== 1 || Object.keys(d).sort().join() !== "characters,elapsedMs,providerOutcome,renewal,requestId,retry,rule,source,version"
    || !causes.includes(d.source) || !["none","ok","failed"].includes(d.renewal)
    || !["not_dispatched","response_finished","dispatch_unknown"].includes(d.providerOutcome)
    || (outcome?.kind === "response_received" && d.providerOutcome !== "response_finished")
    || (outcome?.kind === "failed" && (d.providerOutcome === "dispatch_unknown") !== loop)
    || ((outcome?.kind === "dispatch_unknown" || outcome?.kind === "resolved_unknown") && d.providerOutcome !== "dispatch_unknown")
    || (d.elapsedMs !== null && !count(d.elapsedMs)) || safeRequestId(d.requestId ?? undefined) !== d.requestId
    || (loop ? outcome?.kind !== "failed" || outcome.reason !== "provider_failure" || !!outcome.evidence
      || !count(d.characters) || typeof d.rule !== "string" || !/^[a-z0-9-]{1,64}$/.test(d.rule)
      : d.characters !== null || d.rule !== null)
    || d.retry !== (outcome?.kind === "response_received" ? "validation" : attempt.slot ? "blocked"
      : outcome?.kind === "failed" ? "eligible" : "approval")) {
    throw new Error("Invalid Dreaming V2 dispatch diagnostic.");
  }
}
