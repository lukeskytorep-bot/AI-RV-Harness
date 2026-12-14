import { describe, expect, it } from "vitest";
import { getRvLite, getTelepathicProtocol, renderRvLiteSteps } from "./protocolRegistry";

describe("RV Lite resources", () => {
  it("contains exactly four Viewer prompts in both approved language resources", () => {
    expect(getRvLite("pl").steps).toHaveLength(4);
    expect(getRvLite("en").steps).toHaveLength(4);
    expect(getRvLite("pl").steps[2]).toContain("obowiązkowo wykonaj Deepening Movement");
    expect(getRvLite("en").steps[2]).toContain("MUST perform the Deepening Movement");
    expect(getRvLite("pl").steps[3]).toContain("Krok 4");
    expect(getRvLite("en").steps[3]).toContain("Step 4");
  });

  it("uses the Profile name when present and a natural nameless greeting otherwise", () => {
    const plNamed = renderRvLiteSteps(getRvLite("pl"), "Leo", "RVH-1234");
    const plNameless = renderRvLiteSteps(getRvLite("pl"), "", "RVH-1234");
    const enNamed = renderRvLiteSteps(getRvLite("en"), "Nemo", "RVH-1234");
    const enNameless = renderRvLiteSteps(getRvLite("en"), undefined, "RVH-1234");
    expect(plNamed[0]).toContain("Witaj Leo, przedstawiam układ sesji RV.");
    expect(plNameless[0]).toContain("Witaj, przedstawiam układ sesji RV.");
    expect(enNamed[0]).toContain("Hello, Nemo. I am presenting the structure of an RV session.");
    expect(enNameless[0]).toContain("Hello. I am presenting the structure of an RV session.");
    expect(plNamed[1]).toContain("RVH-1234");
    expect(plNamed.join("\n")).not.toContain("{{PROFILE_NAME_SUFFIX}}");
    expect(enNamed.join("\n")).not.toContain("{{PROFILE_NAME_CLAUSE}}");
  });
});

describe("Telepathic Protocol resources", () => {
  it("ships the approved Polish and English v1.1 documents for the nine-step controller", () => {
    const pl = getTelepathicProtocol("pl");
    const en = getTelepathicProtocol("en");
    expect(pl.controllerStepCount).toBe(9);
    expect(en.controllerStepCount).toBe(9);
    expect(pl.content).toContain("T10 – Podsumowanie telepatyczne");
    expect(en.content).toContain("T10 – Telepathic Summary");
    expect(pl.sourceDocxSha256).toHaveLength(64);
    expect(en.sourceDocxSha256).toHaveLength(64);
  });
});

const previous = {
  pl: {core:"80a417f17029d3fe4f10a0b3af3d5fe65658ff3ce43ae23bda0d8864551377bd",extended:"7118fa26eca259e8da3320ca7e6298e2699bb280d9b0363711ba30dec337c1f1"},
  en: {core:"740cebe1d2c18ef14fb66203289edf4e39dcd5cf5a5a08dbb6c9324632e8a5a2",extended:"d178a1b59ba8aba3e5c6cf70bfa1886c0629bb3143ed8b4ac67399c491489fbb"},
};
for (const lang of ["en","pl"] as const) for (const variant of ["core","extended"] as const) {
  it(`verifies both revisions and the rendered ${lang} ${variant} instructions`,async()=>{
    const {sha256Text}=await import("../application/sha256");
    const current=getRvLite(lang,variant), frozen=getRvLite(lang,variant,previous[lang][variant]);
    expect(await sha256Text(frozen.content)).toBe(previous[lang][variant]);
    expect(await sha256Text(current.content)).toBe(current.contentSha256);
    expect(current.content).toContain("2026-12-14");
    expect(current.steps[2]).toBe(frozen.steps[2]);
    expect(current.steps[1]).toBe(frozen.steps[1]);
    expect(current.steps[2].includes("Deepening Movement")).toBe(variant==="extended");
    const contact=lang==="pl"?"**Kategoria Kontaktu":"**Contact Category";
    const primitive=lang==="pl"?"**Warstwa Prymitywna":"**Primitive Layer";
    expect(current.steps[0].indexOf(contact)).toBeGreaterThan(0);
    expect(current.steps[0].indexOf(contact)).toBeLessThan(current.steps[0].indexOf(primitive));
    expect(current.content).not.toMatch(/three separate ASCII sketches|trzy oddzielne rysunki ASCII/);
    const closing=lang==="pl"?"Zamiast osobnej legendy":"Replace a separate legend";
    for (const [i,step] of current.steps.entries()) {
      for (const term of [closing,"fenced code block"]) expect(step.split(term).length-1).toBe(i===0||i===3?1:0);
    }
    expect(current.steps[0].indexOf(closing)).toBeLessThan(current.steps[0].indexOf(lang==="pl"?"Czy taki układ":"Is this structure"));
  });
}
