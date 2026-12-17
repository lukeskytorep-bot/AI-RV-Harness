import { describe, expect, it } from "vitest";
import { estimateViewerNoteTokens } from "../aiCenter/memoryValidation";
import { decideNotebook, emptyNotebook, notebookPrompt, repairedContent, repairMessages } from "./notebook";
import { parseDreamingReviewReply } from "./review";
import { assertDreamingAttemptKey } from "./run";

const book = { ...emptyNotebook(), content: "previous" };
const text = (size: number) => "x".repeat(Math.floor(size * 3.5 / 1.15));
describe("Dreaming notebook", () => {
  it.each(["", "  \n", ".", ",", "🙂\n🪶 ", "a\u0000b"])("preserves %j", content => {
    expect(decideNotebook(book, content)).toMatchObject({ status: "saved", document: { content } });
  });
  it("preserves the prior document on omission or invalid types", () => {
    for (const value of [undefined, null, [], {}, 3, true, book.content]) expect(decideNotebook(book, value).document).toEqual(book);
  });
  it.each([512, 1024] as const)("checks the real %i boundary independently of the prompt", capacity => {
    const current = { ...book, capacity };
    const goal = capacity === 512 ? 350 : 800;
    for (const size of [goal, goal + 1, capacity, capacity + 1]) {
      expect(estimateViewerNoteTokens(text(size))).toBe(size);
      expect(decideNotebook(current, text(size)).status).toBe(size <= capacity ? "saved" : "repair_failed");
    }
    const candidate = text(capacity + 1);
    const accepted = text(capacity === 512 ? 480 : 1024);
    expect(repairedContent(JSON.stringify({ hypotheses: accepted }), current)).toBe(accepted);
    expect(decideNotebook(current, candidate, accepted).document.content).toBe(accepted);
    for (const pl of [true, false]) {
      for (const message of [notebookPrompt(current, pl), JSON.stringify(repairMessages(current, candidate, pl))]) {
        expect(message).toContain(String(goal));
        expect(message).not.toContain(String(capacity));
      }
    }
    for (const bad of ["{", "{}", '{"hypotheses":null}', '{"hypotheses":"","summary":"x"}', JSON.stringify({ hypotheses: candidate })]) {
      expect(() => repairedContent(bad, current)).toThrow();
    }
  });
  it("counts summary separately and restricts the optional field to the final turn", () => {
    const context = { notebook: book, activeSourceIds: ["s"], allowedSourceIds: ["s"], synthesis: false, maxResultTokens: 2048, allowRead: false };
    const minimal = { version: 1, action: "DONE", summary: "", sourceIds: ["s"] };
    const length = Math.floor((2048 / 1.15 - 6) * 3.5) - JSON.stringify(minimal).length;
    const edge = { ...minimal, summary: "s".repeat(length), hypotheses: text(512) };
    expect(parseDreamingReviewReply(JSON.stringify(edge), context)).toEqual(edge);
    expect(() => parseDreamingReviewReply(JSON.stringify({ ...edge, summary: edge.summary + "s" }), context)).toThrow();
    const reply = { version: 1, action: "DONE", summary: "ok", sourceIds: ["s"], hypotheses: "x".repeat(15000) };
    expect(parseDreamingReviewReply(JSON.stringify(reply), context)).toEqual(reply);
    expect(() => parseDreamingReviewReply(JSON.stringify(reply), { ...context, notebook: undefined })).toThrow();
    expect(() => parseDreamingReviewReply(JSON.stringify({ ...reply, extra: 1 }), context)).toThrow();
    expect(() => parseDreamingReviewReply(JSON.stringify({ ...reply, summary: reply.hypotheses }), context)).toThrow();
    expect(() => assertDreamingAttemptKey({ operation: "hypotheses_repair", slot: 1, turn: 0 })).toThrow();
  });
});
