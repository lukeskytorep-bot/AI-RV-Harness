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
