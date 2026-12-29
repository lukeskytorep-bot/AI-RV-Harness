import { observeThinking, thinkingVersion, failedThinking, hasSavedThinking, loadThinking } from "../providers/thinkingHistory";
import { useEffect, useState, useSyncExternalStore } from "react";
import { displayThinking } from "../providers/displayThinking";


export function ThinkingBlock({id}: {id?:string}) {
  const [stored,setStored] = useState<{id:string; text?:string; error?:boolean}>();
  useSyncExternalStore(observeThinking,thinkingVersion,thinkingVersion);
  const available = hasSavedThinking(id);
  const live = displayThinking(id);
  useEffect(()=>{
    if (!id || live || !available) return;
    let active = true;
    void loadThinking(id).then(text=>{if(active) setStored({id,text});},
      ()=>{if(active) setStored({id,error:true});});
    return ()=>{ active=false; };
  },[id,live,available]);
  if (stored?.id === id && stored?.error) return <small role="alert">Thinking · ⚠ SQLite</small>;
  const text = live ?? (available && stored?.id === id ? stored?.text : undefined);
  if (!text) return null;
  return <details style={{background:"rgba(144,112,222,.09)", borderLeft:"3px solid #9985d2", borderRadius:8, padding:"6px 12px", margin:"6px 0"}}>
    <summary style={{cursor:"pointer",fontWeight:600,fontSize:"0.88em"}}>Thinking{failedThinking(id) && <small role="alert"> · ⚠ SQLite — RAM only</small>}</summary>
    <pre dir="auto" style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",font:"inherit",maxHeight:"45vh",overflowY:"auto"}}>{text}</pre>
  </details>;
}
