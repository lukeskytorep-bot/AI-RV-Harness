import { describe, expect, it } from "vitest";
import { decodeDreamingV2Json } from "./v2Json";

describe("Dreaming V2 JSON normalization", () => {
  it("keeps literal punctuation, escapes, CRLF and Unicode in values", () => {
    const original = 'Polska 🧪\r\ncomma,} comma,] "quoted" \\ backslash';
    const raw = "\uFEFF  \n```JSON\r\n" + '{"text":' + JSON.stringify(original) + ',"items":[1,],}\r\n``` \n';
    expect(decodeDreamingV2Json(raw)).toEqual({ value: { text: original, items: [1] },
      operations: ["bom", "outer_whitespace", "fence", "trailing_commas"] });
  });

  it.each([
    '{"a":1,"\\u0061":2}', '{"outer":{"x":1,"x":2}}', 'before {"x":1}', '{"x":1} {"x":2}',
    '{"x":[1,}', '{"x":tru}', '{"x":01}', '{"x":1,,}', '{"x":[,]}', '{"x":' + '['.repeat(34) + '0' + ']'.repeat(34) + '}',
  ])("rejects ambiguous or incomplete input %s", raw => {
    expect(() => decodeDreamingV2Json(raw)).toThrow(SyntaxError);
  });
});
