import { expect, it } from "vitest";
import { capacityRetry, compressionMessages, documentReply } from "./documentCompression";
import type { DreamingRun } from "./run";

it.each(["pl", "en"] as const)("limits the last edit to the second proposal in %s", language => {
  const proposal = { decision: "UPDATE", fieldGuide: "x".repeat(1623), sourceIds: ["private-id"], changeSummary: "private-reason" };
  const outcome = { kind: "response_received", receipt: { text: JSON.stringify(proposal), contractSha256: "a".repeat(64) },
    validation: { kind: "rejected", reason: "capacity" } } as const;
  const run = { snapshot: { language, preparation: { resources: { finalCompression: true },
    memory: { fieldGuide: { capacityTokens: 512 } } } }, attempts: [{ operation: "field_guide", slot: 1, outcome }] } as unknown as DreamingRun;
  const message = compressionMessages(run, "field_guide")[1].content;
  for (const n of [534, 512, 1623, 1558, 65, 409, 1244]) expect(message).toContain(String(n));
  expect(message).not.toContain("private-");
  expect(JSON.parse(documentReply(run, "field_guide", '{"fieldGuide":"short"}', 2))).toEqual({ ...proposal, fieldGuide: "short" });
  expect(() => documentReply(run, "field_guide", '{"fieldGuide":"short","sourceIds":[]}', 2)).toThrow();
  expect(capacityRetry(run, { ...outcome, validation: { kind: "rejected", reason: "invalid_json" } })).toBe(false);
  delete run.snapshot.preparation!.resources.finalCompression;
  expect(capacityRetry(run, outcome)).toBe(false);
});
