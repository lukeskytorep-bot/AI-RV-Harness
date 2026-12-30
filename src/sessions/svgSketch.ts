import type { SessionEventRecord } from "./types";

// Only rebuild known geometric primitives. Never mount or decode the input as HTML/XML.
const geometry = new Map(Object.entries({
  line:"x1 y1 x2 y2", circle:"cx cy r", ellipse:"cx cy rx ry",
  rect:"x y width height", polygon:"points", polyline:"points",
}));
const root = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500">';
const numeric = (v:string) => /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(v) && Math.abs(Number(v)) <= 4000;
const paint = /^(?:none|black|white|grey|gray|red|green|blue|orange|purple|brown|yellow|#[a-fA-F0-9]{3}(?:[a-fA-F0-9]{3})?)$/;

export function parseSketch(raw:string) {
  const issues:string[] = [];
  if (raw.length>48000) return {svg:"",draft:"",issues:["SVG exceeds 48000 characters. Simplify."]};
  let draft=raw.trim().replace(/^```(?:svg|xml)?(?=\s|<)/i,"").replace(/```$/,"").trim()
    .replace(/[“”„]/g,'"').replace(/^(svg\s)/,"<$1")
    .replace(/<(line|rect|circle|ellipse|polygon|polyline)\b([^<>]*)>\s*<\/\1\s*>/g,"<$1$2>")
    .replace(/<(line|rect|circle|ellipse|polygon|polyline)\b([^<>]*?)(?<!\/)>/g,"<$1$2/>")
    .replace(/(["'])\s*[,;]\s*(?=[\w-]+\s*=)/g,"$1 ")
    .replace(/<\/svg\s*$/,"</svg>");
  if (/^<svg\b/.test(draft) && !draft.includes("</svg>") && draft.endsWith(">")) draft+="</svg>";
  const parts=draft.match(/<[^<>]*>|[^<>]+|[<>]/g)?.filter(x=>x.trim()) ?? [];
  if (parts.length>162) return {draft,svg:"",issues:["Too many elements. Maximum 160 shapes."]};
  if (!/^<svg[\s>]/.test(parts[0]??"")) issues.push("Missing svg root");
  if (parts.at(-1)!=="</svg>") issues.push("Missing closing svg");
  const shapes:string[]=[];
  let visible=false;
  parts.forEach((part,i)=>{
    if (i===parts.length-1 && part==="</svg>") return;
    const tag=/^<([a-z]+)\b([^<>]*?)\/?\s*>$/.exec(part);
    const name=tag?.[1]??"";
    const isRoot=i===0 && name==="svg";
    const fail=(why:string)=>issues.push("#"+(i+1)+" "+why);
    if (!tag || (!isRoot && !geometry.has(name))) return fail("Unsupported element or malformed tag");
    const required=geometry.get(name)?.split(" ")??[];
    const attrs=new Map<string,string>();
    const remainder=tag[2].replace(/\s+([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,(_,key,a,b)=>{
      const value:string=a??b;
      if (attrs.has(key)) fail("Duplicate "+key);
      attrs.set(key,value);
      if (isRoot) {
        if (!(key==="xmlns" && value==="http://www.w3.org/2000/svg" || key==="viewBox" && value.trim().split(/[\s,]+/).join(" ")==="0 0 800 500")) fail("Invalid root attribute "+key);
      } else if (key==="stroke" || key==="fill") {
        if (!paint.test(value)) fail("Invalid color "+key);
      } else if (key==="stroke-width") {
        if (!numeric(value)||+value<=0||+value>30) fail("Invalid stroke-width");
      } else if (!required.includes(key)) fail("Unsupported "+key);
      else if (key==="points") {
        const points=value.trim().split(/[\s,]+/);
        if (points.length<(name==="polygon"?6:4)||points.length%2||points.length>1024||!points.every(numeric)) fail("Invalid point pairs");
        else attrs.set(key,points.join(" "));
      } else if (!numeric(value)||(["r","rx","ry","width","height"].includes(key)&&+value<=0)) fail("Invalid "+key);
      return "";
    });
    if (remainder.trim()) fail("Malformed attributes");
    if (isRoot) return;
    for (const key of required) if (!attrs.has(key)) fail("Missing "+key);
    if (!attrs.has("stroke")) attrs.set("stroke","#26364a");
    if (!attrs.has("fill")) attrs.set("fill","none");
    if (!attrs.has("stroke-width")) attrs.set("stroke-width","2");
    if (attrs.get("stroke")==="none" && (name==="line" || attrs.get("fill")==="none")) fail("Invisible shape");
    if (!issues.length && mayBeVisible(name,attrs)) visible=true;
    shapes.push("<"+name+Array.from(attrs,([k,v])=>' '+k+'="'+v+'"').join("")+"/>");
  });
  if (!shapes.length) issues.push("Missing geometry");
  if (!issues.length && !visible) issues.push(blankIssue);
  const svg=[root,...shapes,"</svg>"].join("\n");
  if (svg.length>48000) issues.push("Simplify geometry");
  return {draft,issues,svg:issues.length?"":svg};
}

export function sketches(events:SessionEventRecord[]) {
  return events.flatMap(e=>{
    const m=e.metadata;
    if(e.eventType!=="RCP_SVG" || !m || typeof m.phase!=="number" || ![2,3,4].includes(m.phase)
      || typeof m.offset!=="number" || !Number.isSafeInteger(m.offset)||m.offset<0) return [];
    return [{key:e.id,phase:m.phase,offset:m.offset,pass:m.passIndex===2?2:1,
      thinkingId:typeof m.thinkingId==="string" && m.thinkingId==="rv:"+e.sessionId+"-svg-"+String(m.passIndex)+"-"+m.phase?m.thinkingId:undefined,
      svg:typeof m.svg==="string"?parseSketch(m.svg).svg:""}];
  });
}
export const sketchUrl=(svg:string)=>"data:image/svg+xml;charset=utf-8,"+encodeURIComponent(svg);
async function renderSketch(svg:string) {
  const image=new Image();
  image.src=sketchUrl(svg.replace("<svg ",'<svg width="1600" height="1000" '));
  await image.decode();
  const canvas=document.createElement("canvas");
  canvas.width=1600;
  canvas.height=1000;
  const ctx=canvas.getContext("2d");
  if (!ctx) throw new Error("PNG canvas unavailable");
  ctx.fillStyle="white";
  ctx.fillRect(0,0,1600,1000);
  ctx.drawImage(image,0,0,1600,1000);
  return {canvas,ctx};
}
export async function sketchPng(svg:string) {
  const {canvas}=await renderSketch(svg);
  return canvas.toDataURL("image/png");
}

const blankIssue="No visible drawing on the white 800 x 500 canvas. Move or scale the geometry into view and use a contrasting stroke or fill.";

// Conservative rejection before rendering. Keep overlapping shapes and thick strokes.
function mayBeVisible(name:string,a:Map<string,string>) {
  const ink=(key:string)=>! /^(none|white|#fff|#ffffff)$/i.test(a.get(key)!);
  const stroke=ink("stroke");
  if(!stroke && (name==="line" || !ink("fill"))) return false;
  const n=(key:string)=>Number(a.get(key));
  const pad=stroke?n("stroke-width")/2:0;
  let xs:number[],ys:number[];
  if(name==="rect"){
    xs=[n("x"),n("x")+n("width")]; ys=[n("y"),n("y")+n("height")];
  } else if(name==="ellipse" || name==="circle"){
    const rx=n(name==="circle"?"r":"rx"),ry=n(name==="circle"?"r":"ry");
    xs=[n("cx")-rx,n("cx")+rx]; ys=[n("cy")-ry,n("cy")+ry];
  } else if(name==="line"){
    xs=[n("x1"),n("x2")]; ys=[n("y1"),n("y2")];
    if(xs[0]===xs[1] && ys[0]===ys[1]) return false;
  } else {
    const points=a.get("points")!.split(" ").map(Number);
    xs=points.filter((_,i)=>i%2===0); ys=points.filter((_,i)=>i%2===1);
  }
  const margin=name==="polygon" || name==="polyline"?4*pad:pad;
  return Math.max(...xs)>-margin && Math.min(...xs)<800+margin &&
         Math.max(...ys)>-margin && Math.min(...ys)<500+margin;
}

// Check the final composite too, including clipping, white overlays and hollow shapes.
export async function validateSketch(raw:string) {
  const parsed=parseSketch(raw);
  if(!parsed.svg || typeof Image==="undefined" || !Image.prototype.decode) return parsed;
  try {
    const {ctx}=await renderSketch(parsed.svg);
    const pixels=ctx.getImageData(0,0,1600,1000).data;
    if(pixels.some(channel=>channel!==255)) return parsed;
    parsed.issues.push(blankIssue);
  } catch {
    parsed.issues.push("SVG rendering failed. Simplify the geometry.");
  }
  return {...parsed,svg:""};
}
