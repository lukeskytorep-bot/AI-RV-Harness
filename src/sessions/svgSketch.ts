import { repairSketch, sketchPaint } from "./svgRepair";
import type { SessionEventRecord } from "./types";

// Only rebuild known geometric primitives and plain labels. Never mount or decode the input as HTML/XML.
const geometry = new Map(Object.entries({
  text:"x y", line:"x1 y1 x2 y2", circle:"cx cy r", ellipse:"cx cy rx ry",
  rect:"x y width height", polygon:"points", polyline:"points", path:"d",
}));
const root = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500">';
const numeric = (v:string) => /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(v) && Math.abs(Number(v)) <= 4000;
const widths=new Map(Object.entries({M:2,L:2,H:1,V:1,C:6,S:4,Q:4,T:2,A:7,Z:0}));
const numberToken=/[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;

// Read each argument explicitly. Arc flags may be adjacent to each other or the endpoint.
function pathData(input:string):string | undefined {
  const d=input.trim();
  if(!/^[Mm]/.test(d)) return;
  let i=0,command="",segments=0,drawable=false;
  const out:string[]=[];
  const spaces=()=>{while(i<d.length && /\s/.test(d[i])) i++;};
  while(i<d.length){
    if(widths.has(d[i].toUpperCase())){
      command=d[i++];
      out.push(command);
      spaces();
    } else if(!command) return;
    const letter=command.toUpperCase();
    const count=widths.get(letter)!;
    if(++segments>2048) return;
    if(!count){command="";continue;}
    const repeated=out.at(-1)!==command;
    for(let k=0;k<count;k++){
      if((k||repeated) && d[i]===","){i++;spaces();}
      if(letter==="A" && (k===3||k===4)){
        if(d[i]!=="0" && d[i]!=="1") return;
        out.push(d[i++]);
      } else {
        numberToken.lastIndex=i;
        const token=numberToken.exec(d)?.[0];
        if(!token || Math.abs(Number(token))>4000 || (letter==="A" && k<2 && Number(token)<0)) return;
        i+=token.length;
        out.push(String(Number(token)));
      }
      spaces();
    }
    if(letter!=="M" || repeated) drawable=true;
  }
  return drawable?out.join(" "):undefined;
}

function transformList(value:string){
  const functions=value.trim().split(/\)\s*,?\s*(?=[a-z])/);
  if(functions.length>4) return false;
  return functions.every((item,i)=>{
    const m=/^(translate|scale|rotate)\(([^()]*)\)$/.exec(item+(i<functions.length-1?")":""));
    if(!m) return false;
    const args=m[2].trim().split(/(?:\s*,\s*|\s+)/);
    if(!args.every(numeric)) return false;
    if(m[1]==="rotate") return [1,3].includes(args.length);
    return args.length<=2 && (m[1]!=="scale" || args.every(v=>Math.abs(+v)>=0.01 && Math.abs(+v)<=8));
  });
}

const validPaint=(v:string)=>sketchPaint(v)!==undefined;

const presentation=new Map<string,(v:string)=>boolean>([
  ["fill",validPaint],["stroke",validPaint],
  ["stroke-width",v=>numeric(v)&&+v>=0&&+v<=50],
  ["stroke-linecap",v=>["butt","square","round"].includes(v)],
  ["stroke-linejoin",v=>["round","bevel","miter"].includes(v)],
  ["fill-rule",v=>["evenodd","nonzero"].includes(v)],
  ["stroke-dasharray",v=>{
    const a=v.trim().split(/[\s,]+/);
    return v==="none" || (a.length<=24 && a.every(x=>numeric(x)&&+x>=1));
  }],
  ["transform",transformList],
]);
for(const k of ["opacity","fill-opacity","stroke-opacity"]) presentation.set(k,v=>numeric(v)&&+v>=0&&+v<=1);

export function parseSketch(raw:string) {
  const issues:string[] = [];
  if (raw.length>96000) return {svg:"",draft:"",issues:["SVG exceeds 96000 characters. Simplify."]};
  let draft=raw.trim().replace(/^```(?:svg|xml)?(?=\s|<)/i,"").replace(/```$/,"").trim()
    .replace(/[“”„]/g,'"').replace(/^(svg\s)/,"<$1")
    .replace(/<(line|rect|circle|ellipse|polygon|polyline|path)\b([^<>]*)>\s*<\/\1\s*>/g,"<$1$2>")
    .replace(/<(line|rect|circle|ellipse|polygon|polyline|path)\b([^<>]*?)(?<!\/)>/g,"<$1$2/>")
    .replace(/(["'])\s*[,;]\s*(?=[\w-]+\s*=)/g,"$1 ")
    .replace(/<\/svg\s*$/,"</svg>");
  draft=draft.replace(/^<\?xml\s+version=["']1\.0["'](?:\s+encoding=["']utf-8["'])?\s*\?>\s*/i,"");
  if (/^<svg\b/.test(draft) && !draft.includes("</svg>") && draft.endsWith(">")) draft+="</svg>";
  draft=repairSketch(draft);
  const parts=draft.match(/<text\b[^<>]*>[^<>]*<\/text>|<[^<>]*>|[^<>]+|[<>]/g)?.filter(x=>x.trim()) ?? [];
  if (parts.length>514) return {draft,svg:"",issues:["Too many elements. Maximum 256 shapes and groups combined."]};
  if (!/^<svg[\s>]/.test(parts[0]??"")) issues.push("Missing svg root");
  if (parts.at(-1)!=="</svg>") issues.push("Missing closing svg");
  const shapes:string[]=[];
  const groups:Map<string,string>[]=[];
  let visible=false, geometryCount=0, elements=0;
  const attributes=(attrs:Map<string,string>)=>Array.from(attrs,([k,v])=>' '+k+'="'+v+'"').join("");
  parts.forEach((part,i)=>{
    if (i===parts.length-1 && part==="</svg>") return;
    if(part==="</g>"){
      if(!groups.pop()) issues.push("Unexpected closing group #"+(i+1));
      else shapes.push("</g>");
      return;
    }
    const label=/^(<text\b[^<>]*>)([^<>]+)<\/text>$/.exec(part);
    const tag=/^<([a-z]+)\b([^<>]*?)\/?\s*>$/.exec(label?.[1]??part);
    const name=tag?.[1]??"";
    const isRoot=i===0 && name==="svg";
    const fail=(why:string)=>issues.push("#"+(i+1)+" "+why);
    const group=name==="g";
    if(!isRoot) elements++;
    if (!tag || (!isRoot && !group && !geometry.has(name))) return fail("Unsupported element or malformed tag");
    if(name==="text" && (!label || label[1].endsWith("/>") ||
      !/^[\p{L}\p{M}\p{N} .,:!?()°+%/–—→←↑↓-]{1,80}$/u.test(label[2]) || !label[2].trim()))
      return fail("Use a short plain text label");
    const required=geometry.get(name)?.split(" ")??[];
    const attrs=new Map<string,string>();
    const remainder=tag[2].replace(/\s+([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,(_,key,a,b)=>{
      const value:string=a??b;
      if (attrs.has(key)) fail("Duplicate "+key);
      attrs.set(key,value);
      if (isRoot) {
        if (!(key==="xmlns" && value==="http://www.w3.org/2000/svg" || key==="viewBox" && value.trim().split(/[\s,]+/).join(" ")==="0 0 800 500")) fail("Invalid root attribute "+key);
      } else if (presentation.has(key)) {
        if (!presentation.get(key)!(value)) fail("Invalid "+key);
      } else if(name==="text" && key==="font-size"){
        if(!numeric(value)||+value<1||+value>96) fail("Invalid font-size");
      } else if(name==="text" && key==="text-anchor"){
        if(!["start","middle","end"].includes(value)) fail("Invalid text-anchor");
      } else if(name==="text" && key==="font-weight"){
        if(!["normal","bold","400","700"].includes(value)) fail("Invalid font-weight");
      } else if(name==="text" && key==="font-family"){
        if(!["Arial","sans-serif","serif","monospace"].includes(value)) fail("Invalid font-family");
      } else if (name==="rect" && (key==="rx"||key==="ry")) {
        if(!numeric(value)||+value<0) fail("Invalid corner radius");
      } else if (!required.includes(key)) fail("Unsupported "+key);
      else if (key==="d") {
        const path=pathData(value);
        if(!path) fail("Invalid path d. Start M, check argument counts, arc radii and flags (0 or 1).");
        else attrs.set(key,path);
      }
      else if (key==="points") {
        const points=value.trim().split(/[\s,]+/);
        if (points.length<(name==="polygon"?6:4)||points.length%2||points.length>1024||!points.every(numeric)) fail("Invalid point pairs");
        else attrs.set(key,points.join(" "));
      } else if (!numeric(value)||(["r","rx","ry","width","height"].includes(key)&&+value<=0)) fail("Invalid "+key);
      return "";
    });
    if (remainder.trim()) fail("Malformed attributes");
    if (isRoot) return;
    if (group){
      if(groups.length>=8) return fail("Maximum group depth 8");
      if(part.endsWith("/>")) return fail("Empty group");
      groups.push(attrs);
      shapes.push("<g"+attributes(attrs)+">");
      return;
    }
    if(!label) geometryCount++;
    if(name==="rect"||name==="text"){
      for(const k of ["x","y"]) if(!attrs.has(k)) attrs.set(k,"0");
    }
    for (const key of required) if (!attrs.has(key)) fail("Missing "+key);
    const inherited=new Map<string,string>();
    for(const parent of groups) for(const [k,v] of parent) inherited.set(k,v);
    for(const [key,value] of label?[["stroke","none"],["fill","#26364a"]]:[["stroke","#26364a"],["fill","none"],["stroke-width","2"]]){
      if(!attrs.has(key) && !inherited.has(key)) attrs.set(key,value);
    }
    const style=new Map([...inherited,...attrs]);
    const hidden=groups.some(g=>Number(g.get("opacity"))===0) || Number(attrs.get("opacity"))===0;
    if (!label && !issues.length && !hidden && mayBeVisible(name,style)) visible=true;
    shapes.push("<"+name+attributes(attrs)+(label?">"+label[2]+"</text>":"/>"));
  });
  if(groups.length && parts.at(-1)==="</svg>"){
    const closing="</g>".repeat(groups.length);
    draft=draft.replace(/<\/svg>$/,closing+"</svg>");
    shapes.push(closing);
  }
  if (elements>256) issues.push("Maximum 256 shapes and groups combined");
  if (!geometryCount) issues.push("Missing geometry");
  if (!issues.length && !visible) issues.push(blankIssue);
  const svg=[root,...shapes,"</svg>"].join("\n");
  if (svg.length>96000) issues.push("Simplify geometry");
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
  const ink=(key:string)=>{
    const paint=a.get(key);
    if(!paint || ["none","white","#fff","#ffffff","transparent"].includes(paint.toLowerCase())) return false;
    // sketchPaint normalizes functional colors to comma-separated RGB(A).
    if(!paint.startsWith("rgb")) return true;
    const [r,g,b,alpha=1]=paint.slice(paint.indexOf("(")+1,-1).split(",").map(Number);
    return alpha>0 && (r!==255 || g!==255 || b!==255);
  };
  const stroke=ink("stroke") && Number(a.get("stroke-width"))>0 && Number(a.get("stroke-opacity"))!==0;
  if(!stroke && (name==="line" || !ink("fill") || Number(a.get("fill-opacity"))===0)) return false;
  if(name==="path" || a.has("transform")) return true; // final pixel test after transforms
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
    // Only strip labels from the rebuilt, allowlisted SVG used for the pixel probe.
    // The full composite must also remain visible (e.g. after white overlays).
    const geometryOnly=parsed.svg.replace(/<text\b[^<>]*>[^<>]*<\/text>/g,"");
    const hasInk=async(svg:string)=>{
      const {ctx}=await renderSketch(svg);
      return ctx.getImageData(0,0,1600,1000).data.some(channel=>channel!==255);
    };
    if(await hasInk(geometryOnly) && (geometryOnly===parsed.svg || await hasInk(parsed.svg))) return parsed;
    parsed.issues.push(blankIssue);
  } catch {
    parsed.issues.push("SVG rendering failed. Simplify the geometry.");
  }
  return {...parsed,svg:""};
}
