import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download, MoreHorizontal, ChevronDown } from "lucide-react";
import { availableThinking, type ThinkingRef } from "../exports/thinking";

type Props = {
  pl: boolean;
  label: string;
  rows: () => ThinkingRef[] | Promise<ThinkingRef[]>;
  save: (thinking: boolean,format?:"svg"|"png") => void;
  disabled?: boolean;
  archive?: { action: () => void; disabled?: boolean; restore?: boolean };
};

export function ExportMenu({pl,label,rows,save,disabled,archive}: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [anchor,setAnchor] = useState<DOMRect>();
  const [status,setStatus] = useState<"loading"|"ready"|"empty"|"error">("loading");
  const [format,setFormat]=useState<"svg"|"png">();
  const close = () => setAnchor(undefined);
  useEffect(() => {
    if (!anchor) return;
    let active = true;
    if (!disabled) void Promise.resolve().then(rows).then(items => {
      if(active && items.some(i=>i.svg)) setFormat("svg");
      if (active) setStatus(availableThinking(items) ? "ready" : "empty");
    }).catch(() => { if (active) setStatus("error"); });
    const outside = (e:Event) => {
      if (!panel.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node)) close();
    };
    const escape = (e:KeyboardEvent) => {
      if(e.key==="Escape"){ e.stopPropagation(); close(); trigger.current?.focus(); }
    };
    panel.current?.focus({preventScroll:true});
    document.addEventListener("pointerdown",outside,true);
    document.addEventListener("focusin",outside,true);
    document.addEventListener("keydown",escape,true);
    window.addEventListener("resize",close);
    return () => {
      active=false;
      document.removeEventListener("pointerdown",outside,true);
      document.removeEventListener("focusin",outside,true);
      document.removeEventListener("keydown",escape,true);
      window.removeEventListener("resize",close);
    };
  },[anchor,disabled]);
  const hint = status==="loading" ? "…" : status==="error" ? (pl?"Błąd odczytu":"Read failed") :
    status==="empty" ? (pl?"Brak bloków":"No blocks") : "";
  const select = (fn:()=>void) => { close(); trigger.current?.focus(); fn(); };
  return <>
    <button ref={trigger} type="button" className={archive?"icon-button":"secondary-button"}
      style={{width:"fit-content",justifySelf:"end"}} aria-label={label} title={label} aria-expanded={!!anchor}
      disabled={disabled && (!archive || archive.disabled)}
      onClick={e=>{setFormat(undefined);setStatus("loading");setAnchor(anchor?undefined:e.currentTarget.getBoundingClientRect());}}>
      {archive?<MoreHorizontal size={16}/>:<><Download size={14}/>{label}<ChevronDown size={13}/></>}
    </button>
    {anchor && createPortal(<div ref={panel} tabIndex={-1} role="group" aria-label={label}
      style={{position:"fixed",zIndex:10000,display:"grid",gap:5,padding:8,borderRadius:12,
        background:"var(--surface, Canvas)",color:"CanvasText",boxShadow:"0 6px 26px #16254a38",
        width:236,maxWidth:"calc(100vw - 16px)",maxHeight:"calc(100vh - 16px)",overflow:"auto",
        left:Math.max(8,Math.min(innerWidth-244,anchor.right-236)),
        ...(anchor.bottom+205<innerHeight?{top:anchor.bottom+4}:{bottom:Math.max(8,Math.min(innerHeight-205,innerHeight-anchor.top+4))})}}>
      {format && <select aria-label={pl?"Format rysunków":"Drawing format"} value={format} onChange={e=>setFormat(e.target.value==="png"?"png":"svg")}>
        <option value="svg">{pl?"Markdown + kod SVG":"Markdown + SVG code"}</option>
        <option value="png">Markdown + PNG</option>
      </select>}
      <button type="button" className="secondary-button" disabled={disabled||status==="loading"} onClick={()=>select(()=>format?save(false,format):save(false))}>{pl?"Zapisz bez Thinking":"Save without Thinking"}</button>
      <button type="button" className="secondary-button" disabled={disabled||status!=="ready"} onClick={()=>select(()=>format?save(true,format):save(true))}>
        {pl?"Zapisz z Thinking":"Save with Thinking"}{!disabled && hint && <small> · {hint}</small>}
      </button>
      {archive && <button type="button" className="secondary-button" disabled={archive.disabled} onClick={()=>select(archive.action)}>
        {archive.restore?(pl?"Przywróć":"Restore"):(pl?"Archiwizuj":"Archive")}
      </button>}
    </div>,document.body)}
  </>;
}
