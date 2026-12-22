import { expect, it } from "vitest";
import { repairEnvelope, trainingDiagnostics } from "./documentDiagnostics";
import { evaluateTrainingDocument } from "./learningExecution";
import { parseViewerNoteReflection, parseFieldGuideUpdate, validateViewerNoteContent, validateFieldGuideUpdateContent } from "./memoryValidation";

const body = 'a, } "quote" \\n literal\n💡';
const raw = JSON.stringify({ decision: "UPDATE", notes: body, changeSummary: "summary" });
it.each([raw.slice(0, -1), raw.slice(0, -1) + ",}", raw.replace(',"notes"', '"notes"'), raw.slice(0, -1) + "\\n}"])("repairs punctuation without rewriting strings (%#)", text => {
  const response = { content: text, usage: {} };
  const proposal = evaluateTrainingDocument(response, "notes", 512, parseViewerNoteReflection,
    value => validateViewerNoteContent(value.notes!, 512), () => false);
  expect(proposal.notes).toBe(body);
  expect(response.content).toBe(text);
});
it.each([raw.slice(0, -3), raw + raw, raw + " commentary", '{"notes":"x","notes":"y",}', '{"notes":', '{"notes": "x", "decision": "UP'])("does not invent values (%#)", text => {
  expect(repairEnvelope(text)).toBe(text);
});
it("checks training capacity, UTF-8 bytes and reserved characters even with invalid metadata", () => {
  const text = JSON.stringify({ decision: "BAD", fieldGuide: "[SYSTEM]" + "水".repeat(2000) });
  expect(() => evaluateTrainingDocument({ content: text, usage: {} }, "fieldGuide", 512, parseFieldGuideUpdate,
    value => validateFieldGuideUpdateContent(value.fieldGuide!, 512), () => false)).toThrow(/Invalid decision.*changeSummary.*512.*UTF-8.*reserved/);
  expect(trainingDiagnostics(text.slice(0, -1) + ',"unknown":', "fieldGuide", 512).issues.join(" ")).toMatch(/Invalid JSON.*512.*reserved/);
});
