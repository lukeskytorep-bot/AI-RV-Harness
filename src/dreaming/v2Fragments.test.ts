import { describe, expect, it } from "vitest";
import { buildDreamingFragmentMap, resolveDreamingHistoricalQuote } from "./v2Fragments";

describe("Dreaming V2 historical quote compatibility", () => {
  it("maps omitted Markdown emphasis back to the untouched source range", () => {
    const base = "**Sztuczne/Techniczne**: Skoncentrowane, geometryczne napięcie…";
    const result = resolveDreamingHistoricalQuote(base, "Sztuczne/Techniczne: Skoncentrowane, geometryczne napięcie…");
    expect(result).toMatchObject({ kind: "resolved", match: { start: 0, end: base.length, text: base, method: "markdown_whitespace_v1" } });
  });

  it("accepts CRLF and horizontal whitespace only through the compatibility view", () => {
    expect(resolveDreamingHistoricalQuote("A\r\nB   C", "A\nB C")).toMatchObject({ kind: "resolved" });
  });

  it("does not guess between duplicate quotes or normalize semantic characters", () => {
    expect(resolveDreamingHistoricalQuote("foo **bar** x foo **bar**", "foo bar")).toEqual({ kind: "ambiguous", count: 2 });
    expect(resolveDreamingHistoricalQuote("Wynik -10 jednostek", "Wynik -11 jednostek")).toEqual({ kind: "missing" });
    expect(resolveDreamingHistoricalQuote("Nie usuwaj wpisu", "Usuwaj wpis")).toEqual({ kind: "missing" });
  });

  it("finds overlapping compatibility matches instead of accepting the first one", () => {
    expect(resolveDreamingHistoricalQuote("aaaa", "aaa")).toEqual({ kind: "ambiguous", count: 2 });
  });

  it("does not normalize whitespace inside tilde fenced code", () => {
    expect(resolveDreamingHistoricalQuote("~~~txt\na   b\n~~~", "~~~txt\na b\n~~~")).toEqual({ kind: "missing" });
  });

  it("keeps emphasis inside links and code semantically protected", () => {
    expect(resolveDreamingHistoricalQuote("[`**id**`](target)", "[id](target)")).toEqual({ kind: "missing" });
    expect(resolveDreamingHistoricalQuote("`**id**`", "`id`")).toEqual({ kind: "missing" });
  });
});

describe("Dreaming V2 frozen fragment map", () => {
  it("assigns stable local IDs without changing document text", async () => {
    const base = "# Head\n\n- one\n- two\n\nParagraph\ncontinued\n";
    const fragments = await buildDreamingFragmentMap(base, "FG");
    expect(fragments.map(item => [item.id, item.kind, item.text])).toEqual([
      ["FG-001", "heading", "# Head"], ["FG-002", "list_item", "- one"], ["FG-003", "list_item", "- two"],
      ["FG-004", "paragraph", "Paragraph\ncontinued"],
    ]);
    for (const fragment of fragments) expect(base.slice(fragment.start, fragment.end)).toBe(fragment.text);
  });
});
