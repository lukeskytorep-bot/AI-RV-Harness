import { expect, it, vi } from "vitest";
import { parseSketch, validateSketch } from "./svgSketch";

const label='<text x="30" y="40">Mgła</text>';
const rect='<rect x="30" y="30" width="100" height="80"/>';

it.each(["transparent","#abc0","#11223300","rgba(10,20,30,0)","hsla(90,50%,50%,0%)",
  "white","#fff","rgb(255,255,255)","rgba(255,255,255,.5)","hsl(60,50%,100%)"])(
  "does not count %s as visible geometry beside a label", paint=>{
    const group='<g fill="'+paint+'" stroke="'+paint+'">'+rect+'</g>';
    const parsed=parseSketch("<svg>"+group+label+"</svg>");
    expect(parsed.issues.join()).toContain("No visible drawing");
    expect(parsed.svg).toBe("");
    expect(parseSketch("<svg>"+group+label+rect+"</svg>").svg).toContain(label.slice(-10));
  });

it("preserves partial alpha and visible outlines",()=>{
  for(const attrs of ['fill="rgba(255,0,0,.2)" stroke="none"','fill="transparent" stroke="blue"']){
    expect(parseSketch("<svg><g "+attrs+">"+rect+"</g>"+label+"</svg>").issues).toEqual([]);
  }
});

it("checks geometry without labels when transforms could hide every shape",async()=>{
  let source="";
  vi.stubGlobal("Image",class {
    set src(url:string){ source=decodeURIComponent(url); }
    async decode(){}
  });
  const ctx={fillRect(){},drawImage(){},getImageData:()=>({
    data:new Uint8ClampedArray([source.includes("<text")?0:255,255,255,255]),
  })};
  vi.stubGlobal("document",{createElement:()=>({getContext:()=>ctx})});
  try {
    const result=await validateSketch('<svg><g transform="translate(2000 0)">'+rect+'</g>'+label+'</svg>');
    expect(result.svg).toBe("");
    expect(result.issues.join()).toContain("No visible drawing");
  } finally { vi.unstubAllGlobals(); }
});
