import colors from "./svgColors.json";

const decimal=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
function channel(value:string, max:number) {
  const percent=value.endsWith("%");
  const n=percent?value.slice(0,-1):value;
  if(!decimal.test(n)||+n<0||+n>(percent?100:max)) return NaN;
  return percent?+n*max/100:+n;
}

// Keep alpha inside paint. An independent fill-opacity may be inherited or overridden.
export function sketchPaint(input:string):string|undefined {
  const v=input.trim().toLowerCase();
  if(v==="none") return v;
  if(v==="transparent") return "rgba(0,0,0,0)";
  if(Object.hasOwn(colors,v)) return colors[v as keyof typeof colors];
  if(/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.test(v)){
    const hex=v.length<=5?v.slice(1).replace(/./g,"$&$&"):v.slice(1);
    if(hex.length===6) return "#"+hex;
    const bytes=hex.match(/../g)!.map(x=>parseInt(x,16));
    return "rgba("+bytes.slice(0,3).join(",")+","+bytes[3]/255+")";
  }
  const m=/^(rgb|hsl)(a?)\(([^()]{1,100})\)$/.exec(v);
  if(!m) return;
  const args=m[3].trim().split(/\s*,\s*/);
  if(args.length!==(m[2]?4:3)) return;
  const alpha=channel(args[3]??"1",1);
  if(!Number.isFinite(alpha)|| (alpha>0 && alpha<0.000001)) return;
  let rgb:number[];
  if(m[1]==="rgb") rgb=args.slice(0,3).map(x=>channel(x,255));
  else {
    const hue=args[0].replace(/deg$/,"");
    if(!decimal.test(hue)||!args[1].endsWith("%")||!args[2].endsWith("%")) return;
    const h=((+hue%360)+360)%360;
    const l=channel(args[2],1), a=channel(args[1],1)*Math.min(l,1-l);
    rgb=[0,8,4].map(n=>{
      const k=(n+h/30)%12;
      return 255*(l-a*Math.max(-1,Math.min(k-3,9-k,1)));
    });
  }
  if(!rgb.every(Number.isFinite)) return;
  const triplet=rgb.map(Math.round).join(",");
  return alpha===1?"rgb("+triplet+")":"rgba("+triplet+","+alpha+")";
}

const size=/^(\d{1,4}(?:\.\d+)?)(?:px)?$/;
function fit(root:string) {
  const attrs=new Map<string,string>();
  const rest=root.slice(4,-1).replace(/\s+([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,(all,key,a,b)=>{
    if(attrs.has(key)||!["xmlns","width","height","viewBox"].includes(key)) return all;
    attrs.set(key,a??b);
    return "";
  });
  if(rest.trim()||(attrs.has("xmlns")&&attrs.get("xmlns")!=="http://www.w3.org/2000/svg")) return;
  const dims=["width","height"].map(k=>size.exec(attrs.get(k)??"")?.[1]);
  if(attrs.has("width")||attrs.has("height")){
    if(dims.some(x=>!x||+x<=0||+x>4000)) return;
  }
  const box=attrs.get("viewBox")??(dims[0]?"0 0 "+dims.join(" "):"0 0 800 500");
  const values=box.trim().split(/[\s,]+/);
  if(values.length!==4||!values.every(v=>decimal.test(v)&&Math.abs(+v)<=4000)) return;
  const [x,y,w,h]=values.map(Number);
  if(w<=0||h<=0) return;
  const scale=Math.min(800/w,500/h);
  if(scale>8) return;
  const round=(n:number)=>String(+n.toFixed(8));
  if(!x&&!y&&w===800&&h===500) return "";
  return "translate("+round((800-w*scale)/2)+" "+round((500-h*scale)/2)+") scale("+round(scale)+") translate("+round(-x)+" "+round(-y)+")";
}

export function repairSketch(source:string) {
  const draft=source
    .replace(/<!--[^<>]*?-->/g,"")
    .replace(/<[^<>]+>/g,tag=>tag.replace(/(\s)(fill|stroke|stroke-width|font-size|opacity|fill-opacity|stroke-opacity|x|y|cx|cy|r|rx|ry|width|height)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
      (all,space,key,a,b)=>{
        const v=(a??b).trim();
        if(key==="fill"||key==="stroke"){
          const color=sketchPaint(v);
          return color?space+key+'="'+color+'"':all;
        }
        if(key.endsWith("opacity")){
          const n=channel(v,1);
          return v.endsWith("%")&&Number.isFinite(n)?space+key+'="'+n+'"':all;
        }
        return v.endsWith("px")&&decimal.test(v.slice(0,-2))?space+key+'="'+v.slice(0,-2)+'"':all;
      }));
  const root=/^<svg\b[^<>]*>/.exec(draft)?.[0];
  if(!root||!draft.endsWith("</svg>")) return draft;
  const transform=fit(root);
  if(transform===undefined) return draft;
  const body=draft.slice(root.length,-6);
  const group=transform?'<g transform="'+transform+'">':"";
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500">'+group+body+(group?"</g>":"")+"</svg>";
}
