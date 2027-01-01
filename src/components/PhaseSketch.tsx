import type { SessionEventRecord } from "../sessions/types";
import { useState } from "react";
import { sketches, sketchUrl, sketchPng } from "../sessions/svgSketch";
import { ThinkingBlock } from "./ThinkingBlock";

export function PhaseSketch({item,pl,events}:{events:SessionEventRecord[];item:ReturnType<typeof sketches>[number];pl:boolean}) {
  const [zoom,setZoom]=useState(false);
  const [error,setError]=useState(false);
  if (!item.svg) {
    const attempts=events.flatMap(event=>{
      const m=event.metadata;
      if(event.eventType!=="RCP_SVG_ATTEMPT" || m?.phase!==item.phase ||
        m.passIndex!==item.pass || !Array.isArray(m.issues)) return [];
      return m.issues.filter((issue):issue is string=>typeof issue==="string")
        .map(issue=>(pl?"Próba ":"Attempt ")+String(m.attempt)+" · "+issue);
    });
    return <><p>{pl?"Rysunek SVG nie został wygenerowany. Szczegóły w logu sesji.":"SVG drawing was not generated. See session log."}</p>
      {attempts.length>0 && <details>
        <summary>{pl?"Diagnostyka SVG":"SVG diagnostics"}</summary>
        <ul>{attempts.map((issue,index)=><li key={index}>{issue}</li>)}</ul>
      </details>}</>;
  }
  const title=(pl?"Szkic po fazie ":"Sketch after phase ")+item.phase;
  const url=sketchUrl(item.svg);
  const filename="rcp-"+item.pass+"-"+item.phase;
  async function png(){
    try {
      const a=document.createElement("a");
      a.href=await sketchPng(item.svg);
      a.download=filename+".png";
      a.click();
    } catch {setError(true);}
  }
  return <figure style={{margin:"1em 0",maxWidth:"100%"}}>
    <figcaption>{title}</figcaption>
    <ThinkingBlock id={item.thinkingId}/>
    <button type="button" aria-expanded={zoom} onClick={()=>setZoom(!zoom)}
      style={{width:zoom?"100%":"min(100%, 520px)",padding:0,background:"white",border:"1px solid #ced8e2",borderRadius:12,cursor:zoom?"zoom-out":"zoom-in"}}>
      <img style={{display:"block",width:"100%"}} src={url} alt={title}/>
    </button>
    <div style={{display:"flex",gap:12,alignItems:"center"}}>
      <a download={filename+".svg"} href={url}>SVG</a>
      <button type="button" className="secondary-button" onClick={()=>void png()}>PNG</button>
      {error && <small>{pl?"Nie udało się utworzyć PNG":"PNG conversion failed"}</small>}
    </div>
    <details><summary>{pl?"Kod SVG":"SVG code"}</summary><pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{item.svg}</pre></details>
  </figure>;
}
