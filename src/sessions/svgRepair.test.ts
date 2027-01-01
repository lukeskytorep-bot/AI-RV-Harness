import {it,expect} from "vitest";
import {parseSketch} from "./svgSketch";

it("repairs Gemma's 800x600 and four RGBA fills in one pass",()=>{
  const bars=[20,60,100,140].map((y,i)=>'<rect x="20" y="'+y+'" width="160" height="30" fill="rgba('+(i%2?'139,69,19,0.2':'169,169,169,0.3')+')"/>').join("");
  const raw='<svg viewBox="0 0 800 600"><g fill-opacity="0.7"><g transform="translate(100, 100)">'+bars+'</g></g></svg>';
  const result=parseSketch(raw);
  expect(result.issues).toEqual([]);
  expect(result.svg).toContain("scale(0.83333333)");
  expect(result.svg).toContain('fill-opacity="0.7"');
  expect(result.svg.match(/rgba/g)).toHaveLength(4);
  expect(parseSketch(result.svg).svg).toEqual(result.svg);
});

it.each(["#abc","#abcd","#ff000080","coral","hsl(120,100%,50%)","hsla(300,50%,50%,25%)","rgb(100%,0%,50%)"])("round trips %s",paint=>{
  const result=parseSketch('<svg width="800px" height="600"><rect width="100px" height="50" fill="'+paint+'"/></svg>');
  expect(result.issues).toEqual([]);
  expect(parseSketch(result.svg).svg).toEqual(result.svg);
});
it("keeps a short Polish label and repairs the draft before retry",()=>{
  const raw='<svg viewBox="-20 0 800 600"><text font-size="16px" text-anchor="middle">Mgła → słup</text><rect width="20" height="30" fill="hsl(120,100%,50%)" bad="1"/></svg>';
  const result=parseSketch(raw);
  expect(result.issues).toHaveLength(1);
  expect(result.draft).toContain('fill="rgb(0,255,0)"');
  const fixed=parseSketch(result.draft.replace(' bad="1"',''));
  expect(fixed.svg).toContain("Mgła → słup");
  expect(parseSketch(fixed.svg).svg).toBe(fixed.svg);
});
it.each(['<text onclick="a">A</text>','<text>&xx;</text>','<text><script/></text>','<text font-family="url(x)">A</text>','<text>abc</text><image/>','<g fill="rgba(300,0,0,.2)"></g>'])("rejects unsafe input %s",part=>{
  expect(parseSketch('<svg><circle r="50"/>'+part+'</svg>').svg).toBe("");
});
