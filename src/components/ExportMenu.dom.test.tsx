// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ExportMenu } from "./ExportMenu";
import { rememberThinking } from "../providers/displayThinking";
import { thinkingAppendix } from "../exports/thinking";

it("keeps unavailable Thinking disabled and routes each selection independently",async()=>{
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  const host=document.createElement("div");
  document.body.append(host);
  const root=createRoot(host);
  const save=vi.fn(), archive=vi.fn(), rows=vi.fn(async()=>[{id:"rv:menu",label:"Viewer"}]);
  const click=async(el:HTMLElement)=>act(async()=>el.click());
  const actions=()=>document.querySelectorAll<HTMLButtonElement>('[role="group"] button');
  try {
    await act(async()=>root.render(<ExportMenu label="Session" rows={rows} save={save} pl archive={{action:archive}}/>));
    const trigger=host.querySelector("button")!;
    expect(rows).not.toHaveBeenCalled();
    await click(trigger);
    expect(actions()[1].disabled).toBe(true);
    await click(actions()[0]);
    expect(save).toHaveBeenCalledWith(false);
    rememberThinking("rv:menu","custom_openai",{content:"ok",reasoningContent:"secret"});
    await click(trigger);
    expect(actions()[1].disabled).toBe(false);
    await click(actions()[1]);
    expect(save).toHaveBeenLastCalledWith(true);
    await click(trigger);
    await click(actions()[2]);
    expect(archive).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledTimes(2);
    expect(actions()).toHaveLength(0);
  } finally {await act(async()=>root.unmount());host.remove();}
});

it("deduplicates blocks, reports partial coverage and protects Markdown boundaries",async()=>{
  const ref={id:"chat:one",label:"AI #1"};
  rememberThinking(ref.id,"openrouter",{content:"answer",reasoningContent:"unique\n```\n# example"});
  const md=await thinkingAppendix([ref,ref,{id:"chat:missing",label:"AI #2"}],false);
  expect(md).toContain("(1/2)");
  expect(md.match(/unique/g)).toHaveLength(1);
  expect(md).toContain("````text");
  await expect(thinkingAppendix([],false)).rejects.toThrow("No Thinking");
});

it("offers both drawing formats independently of Thinking",async()=>{
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  const host=document.createElement("div");
  document.body.append(host);
  const root=createRoot(host);
  const save=vi.fn();
  try{
    await act(async()=>root.render(<ExportMenu pl={false} label="Session" rows={()=>[{svg:true,label:"SVG"}]} save={save}/>));
    await act(async()=>host.querySelector("button")!.click());
    const select=document.querySelector<HTMLSelectElement>('[role="group"] select')!;
    expect(select.value).toBe("svg");
    await act(async()=>{select.value="png";select.dispatchEvent(new Event("change",{bubbles:true}));});
    await act(async()=>document.querySelector<HTMLButtonElement>('[role="group"] button')!.click());
    expect(save).toHaveBeenCalledWith(false,"png");
  }finally{await act(async()=>root.unmount());host.remove();}
});
