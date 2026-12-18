import { describe, expect, it } from "vitest";
import { rvActivityFor } from "./rvActivity";

describe("TTT routing", () => {
  it.each([
    ["chat.conversation", "chat"], ["chat.manual-rv", "rv/blind"],
    ["session.rcp", "rv/blind"], ["session.rv-lite", "rv/blind"],
    ["session.custom", "rv/blind"], ["session.telepathic-resume", "telepathy/blind"],
    ["dreaming.review", "dreaming"], ["dreaming.field_guide", "dreaming"],
    ["dreaming.hypotheses_repair", "dreaming"], ["dreaming.viewer_notes", "dreaming"],
    ["judge.evaluate", undefined], ["monitor.evaluate", undefined], ["unknown", undefined],
  ])("%s", (operationId, expected) => expect(rvActivityFor({ operationId })).toBe(expected));
  it("keeps the parent context across reveal", () => {
    expect(rvActivityFor({ streamWorkflowContext: "training", rvActivity: "rv/reveal" })).toBe("training");
    expect(rvActivityFor({ streamWorkflowContext: "training", operationId: "monitor.evaluate" })).toBeUndefined();
    expect(rvActivityFor({ rvActivity: "telepathy/post_chat" })).toBe("telepathy/post_chat");
  });
});
