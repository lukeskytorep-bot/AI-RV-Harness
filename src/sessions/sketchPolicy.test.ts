import { describe, expect, it } from "vitest";
import { createStreamingRepetitionGuard } from "./streamingRepetitionGuard";
import { inspectStructuralSketch, sketchPolicyFor, type SketchContext } from "./sketchPolicy";
import { sanitizeRepetitiveOutput } from "./repetitionGuard";

const context: SketchContext = { family: "rv-lite", role: "viewer", phase: "blind", prompt: 3, task: "standard" };
const policy = sketchPolicyFor(context);
function compare(raw: string, expected?: string) {
  const full = inspectStructuralSketch(raw);
  expect(full?.rule).toBe(expected);
  for (const size of [1, 17, raw.length]) {
    const guard = createStreamingRepetitionGuard({sketchPolicy: policy});
    for (let i=0; i<raw.length && !guard.signal.aborted; i+=size) {
      guard.onStreamEvent({event:"contentDelta",data:{content:raw.slice(i,i+size)}});
    }
    guard.onStreamEvent({event:"finished",data:{}});
    expect(guard.signal.aborted).toBe(!!expected);
    if (expected) {
      const result = sanitizeRepetitiveOutput(raw,"pl",full,true);
      expect(guard.runawayError()?.sanitizedContent).toBe(result.content);
      expect(guard.runawayError()?.finding.rule).toBe(expected);
      expect(result.content).not.toMatch(/SZKIC SKRÓCONY|SKETCH TRUNCATED/);
    }
    guard.cleanup();
  }
}

describe("structural sketch policy", () => {
  it("only enables regular blind RV Lite Viewer steps after setup", () => {
    for (const family of ["telepathy","rcp","custom"] as const) {
      for (const role of ["viewer","sender","receiver"] as const)
        expect(sketchPolicyFor({...context,family,role,round:2,training:true})).toBeUndefined();
    }
    for (const extra of [{prompt:1},{phase:"reveal"},{task:"special"},{role:"monitor"}] as const)
      expect(sketchPolicyFor({...context,...extra})).toBeUndefined();
    const legacy = createStreamingRepetitionGuard();
    legacy.onStreamEvent({event:"contentDelta",data:{content:"|"+ "-".repeat(128)}});
    expect(legacy.signal.aborted).toBe(false);
    legacy.cleanup();
  });
  it.each([127,128,129])("stroke %i", n=>{
    compare("   |"+"-".repeat(n)+"|",n>=128?"ascii-long-stroke":undefined);
    compare("~~~ascii\r\n  "+"─".repeat(n),n>=128?"ascii-long-stroke":undefined);
  });
  it.each([31,32,33])("rows %i including an unterminated last row", n=>{
    for (const sep of ["\n","\r\n"]) compare(Array(n).fill("\t| /\\ |").join(sep),n>=32?"ascii-identical-rows":undefined);
  });
  it.each([143,144,145,255,256,257])("width %i",n=>{
    compare("|/".repeat(130).slice(0,n),n>256?"ascii-row-width":undefined);
    compare("\t"+"┌─".repeat(130).slice(0,n-4),n>256?"ascii-row-width":undefined);
  });
  it("preserves the seven drawings, labels, code, prose and Markdown",()=>{
    const sketches = [[75,5],[69,3],[62,6],[101,20],[102,17],[78,12],[74,16]].map(([w,h])=>
      Array.from({length:h},(_,i)=>"|"+(i%2?"-":"/").repeat(Math.min(w-2,62))+" ".repeat(Math.max(0,w-64))+"|").join("\n"));
    compare(sketches.join("\n\n"));
    compare("=".repeat(145)+"\n"+"-".repeat(128)+"\n"+" ".repeat(310));
    const label = Array.from({length:110},(_,i)=>"opis-"+i).join(" ");
    compare(label+"\n|---| "+label+" 😀\n```js\nconst x = '"+ "-".repeat(180)+"';\n```");
    compare("   /\\\n"+"   |\n".repeat(15)+"\n"+"   |\n".repeat(18));
  });
  it("keeps earlier work, indentation, and closes exactly the matching fence",()=>{
    const prefix = "A\n```\n /\\\n```\nB 😀\r\n~~~~ascii\r\n    |";
    const raw = prefix+"-".repeat(400)+"discard";
    compare(raw,"ascii-long-stroke");
    const result = sanitizeRepetitiveOutput(raw,"en",inspectStructuralSketch(raw),true);
    expect(result.content).toBe(prefix+"-".repeat(64)+"\r\n~~~~");
  });
});

it("distinguishes real tilde fences from water inside another fence", () => {
  const long = "~".repeat(300);
  compare(long + "text\n |--|\n" + long);
  compare("~~~ascii\n |--|\n  " + long + "   \n");
  compare(long + "text\n" + "~".repeat(128) + "\n" + long, "ascii-long-stroke");
  compare("~~~text\n" + long + "|", "ascii-long-stroke");
  compare("\x60\x60\x60text\n" + long, "ascii-long-stroke");
  compare("\x60\x60\x60js\n" + long + "\n\x60\x60\x60");
});

it("counts the structural segment after a label without limiting descriptive text", () => {
  const caption = "[woda 🌊] " + Array.from({ length: 60 }, (_, i) => "obserwacja " + i + " ").join("");
  compare(caption + "-/".repeat(128));
  compare("[water]" + "-/".repeat(128));
  compare(caption + "-/".repeat(128) + "-", "ascii-row-width");
  compare("~~~text\n[water] " + "-/".repeat(500) + "\n~~~", "ascii-row-width");
});
