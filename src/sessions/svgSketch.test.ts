import { expect,it } from "vitest";
import {parseSketch} from "./svgSketch";
it("rebuilds simple geometry and is idempotent",()=>{
  const svg=parseSketch('```svg\nsvg viewBox="0 0 800 500"><circle cx=“12”, cy="12" r="6">\n```').svg;
  expect(svg).toContain("<circle");
  expect(parseSketch(svg).svg).toEqual(svg);
});
it.each(['<script>alert(1)</script>','<image href="https://invalid"/>','<g onload="a"/>','<line x1="0" x2="0" y1="0" y2="0" stroke="url(#x)"/>','<polygon points="0 1 2"/>','<rect width="-5"/>','<foreignObject/>','<circle r="1" cx="1" cy="1" onclick="a"/>','<circle r="1" cx="1" cy="1" fill="&quot;"/>'])("rejects %s",part=>{
  expect(parseSketch('<svg><circle r="1" cx="1" cy="1"/>'+part+'</svg>').svg).toBe("");
});
it.each(['<rect x="2000" y="2000" width="100" height="100" fill="red"/>','<circle cx="-50" cy="50" r="20"/>','<ellipse cx="850" cy="50" rx="10" ry="15"/>','<polygon points="810,30 880,80 920,42"/>','<polyline points="0,600 50,800"/>','<line x1="20" y1="40" x2="20" y2="40"/>','<circle cx="30" cy="30" r="10" stroke="#fff"/>'])("rejects invisible %s",shape=>{
  const result=parseSketch("<svg>"+shape+"</svg>");
  expect(result.svg).toBe("");
  expect(result.issues.join()).toContain("No visible drawing");
  expect(parseSketch('<svg>'+shape+'<circle cx="-5" cy="40" r="20"/></svg>').svg).toBeTruthy();
});

it.each([
  "M10 10 20 20 H30 V40 L0 0 Z",
  "m10-10 5 5 h2 v3 l4 4 z",
  "M0 0 C20 30 40 50 60 70 S100 120 130 140 Q20 30 50 60 T90 20",
  "m0 0 c10 10 20 20 30 30 s10 20 30 40 q10 10 50 50 t10 10",
  "M0 0 A30 20 0 0 1 50 10 a10 15 0 0110 20",
  "M1e2,50 Q.5,50 100,200 30,40 10,20 Z M5 10 l3 5",
])("round-trips extended paths %s",d=>{
  const result=parseSketch('<svg><g transform="translate(20,30) rotate(-5) scale(0.9)" fill="rgb(12, 24, 35)" opacity=".8"><g stroke-linejoin="round"><path d="'+d+'"></path></g></g></svg>');
  expect(result.issues).toEqual([]);
  expect(result.svg).not.toContain('fill="none"');
  expect(parseSketch(result.svg).svg).toEqual(result.svg);
});

it.each(["L0 0","M0 0","M0 0 C1 2","M0 0 A10 10 0 2 0 50 50","M0 0a-5 5 0 1 0 5 5","M0 0 LNaN 20","M0 0 L1 2,","M0 0 L1 2 Z3 3","M0 0 H50000","M0 0 L1 2 javascript:alert(1)"])("rejects malformed path %s",d=>{
  expect(parseSketch('<svg><path d="'+d+'"/></svg>').svg).toBe("");
});
it.each(['onload="run()"','style="fill:red"','transform="rotate(10) url(x)"','fill="url(#external)"','opacity="2"','stroke-dasharray="0 0"','transform="scale(10000)"','stroke="rgb(300,0,0)"'])("rejects bad group attributes %s",attrs=>{
  expect(parseSketch('<svg><g '+attrs+'><path d="M1 1L2 2"/></g></svg>').svg).toBe("");
});
it("closes trailing groups and caps nesting",()=>{
  const shape='<rect x="5" y="5" width="12" height="9" rx="2"/>';
  const good=parseSketch("<svg><g><g>"+shape);
  expect(good.draft).toContain("</g></g></svg>");
  expect(good.svg).toBeTruthy();
  expect(parseSketch("<svg>"+"<g>".repeat(9)+shape).svg).toBe("");
});
