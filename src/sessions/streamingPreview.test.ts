import { describe, expect, it } from "vitest";
import { createSessionStreamPreviewHandler } from "./streamingPreview";

describe("S2 RV Session streaming preview", () => {
  it("accumulates visible chunks without creating a durable session artifact", () => {
    const previews: unknown[] = [];
    const handler = createSessionStreamPreviewHandler({ emit: (preview) => previews.push(preview), role: "viewer", phase: 3 });
    handler?.({ event: "started", data: {} });
    handler?.({ event: "contentDelta", data: { content: "first" } });
    handler?.({ event: "contentDelta", data: { content: " second" } });
    expect(previews).toEqual([
      null,
      expect.objectContaining({ role: "viewer", phase: 3, content: "first", invocationId: expect.any(String) }),
      expect.objectContaining({ role: "viewer", phase: 3, content: "first second", invocationId: expect.any(String) }),
    ]);
    const first = previews[1] as { invocationId: string };
    const second = previews[2] as { invocationId: string };
    expect(first.invocationId).toBe(second.invocationId);
  });

  it("resets the provisional buffer when Monitor output recovery starts a new semantic generation", () => {
    const previews: unknown[] = [];
    const handler = createSessionStreamPreviewHandler({ emit: (preview) => previews.push(preview), role: "monitor", phase: 6, exchangeNumber: 2 });
    handler?.({ event: "started", data: {} });
    handler?.({ event: "contentDelta", data: { content: "partial" } });
    handler?.({ event: "started", data: {} });
    handler?.({ event: "contentDelta", data: { content: "recovery" } });
    expect(previews.at(-1)).toEqual(expect.objectContaining({ role: "monitor", phase: 6, exchangeNumber: 2, content: "recovery", invocationId: expect.any(String) }));
    const before = previews[1] as { invocationId: string };
    const after = previews.at(-1) as { invocationId: string };
    expect(after.invocationId).not.toBe(before.invocationId);
    expect(previews).not.toContainEqual(expect.objectContaining({ content: "partialrecovery" }));
  });

  it("seals a completed invocation without emitting null and rejects late events", () => {
    const previews: Array<import("./streamingPreview").SessionStreamPreview | null> = [];
    const handler = createSessionStreamPreviewHandler({ emit: preview => previews.push(preview), role: "viewer", sessionId: "s", phase: 5, exchangeNumber: 2, source: "monitor_intervention", publicationRequired: true, logicalStepId: "p5/m2", attemptId: "attempt-a" })!;
    handler({ event: "started", data: {} });
    handler({ event: "contentDelta", data: { content: "accepted later" } });
    const visible = previews.at(-1)!;
    expect(visible).toMatchObject({ content: "accepted later", sessionId: "s", logicalStepId: "p5/m2", attemptId: "attempt-a", publicationRequired: true });
    expect(handler.seal()).toBe(visible.invocationId);
    handler({ event: "started", data: {} });
    handler({ event: "contentDelta", data: { content: "late" } });
    expect(previews).toHaveLength(2);
    expect(previews.at(-1)).toBe(visible);
    const retry = createSessionStreamPreviewHandler({ emit: preview => previews.push(preview), role: "viewer", sessionId: "s", logicalStepId: "p5/m2", attemptId: "attempt-b", publicationRequired: true })!;
    retry({ event: "contentDelta", data: { content: "retry" } });
    expect(retry.seal()).not.toBe(visible.invocationId);
    expect(previews.at(-1)?.attemptId).toBe("attempt-b");
  });
});
