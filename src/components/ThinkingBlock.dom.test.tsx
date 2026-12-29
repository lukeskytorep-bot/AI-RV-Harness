// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { rememberThinking, thinkingTranscript } from "../providers/displayThinking";
import { ThinkingBlock, ThinkingExport } from "./ThinkingBlock";

it("keeps Custom thoughts collapsed, escaped and scoped by response", () => {
  const response = {content:"Answer",reasoningContent:"<img>private"};
  rememberThinking("chat:a","custom_openai",response);
  rememberThinking("chat:b","google",response);
  rememberThinking("chat:c","custom_openai",{...response,content:""});
  const html = renderToStaticMarkup(<ThinkingBlock id="chat:a"/>);
  expect(html).toContain("&lt;img&gt;private");
  expect(html).not.toContain("open=");
  for(const id of ["chat:b","chat:c","rv:a","tel:a"]) expect(renderToStaticMarkup(<ThinkingBlock id={id}/>)).toBe("");
  expect(response.content).toBe("Answer");
});
it("offers an extra export only for the selected rows", () => {
  const rows = [{id:"tel:1",label:"Kai",content:"Answer"}];
  expect(renderToStaticMarkup(<ThinkingExport pl rows={rows}/>)).toBe("");
  rememberThinking("tel:1","custom_openai",{content:"Answer",reasoningContent:"Test"});
  expect(renderToStaticMarkup(<ThinkingExport pl rows={rows}/>)).toContain("Zapisz + Thinking");
  expect(thinkingTranscript(rows)).toBe("Kai\n[Thinking]\nTest\n[/Thinking]\nAnswer");
});

it("renders restored history collapsed and exports only on explicit request",async()=>{
  const {act}=await import("react");
  const {createRoot}=await import("react-dom/client");
  const {connectThinkingHistory}=await import("../providers/thinkingHistory");
  const native=await import("../storage/native");
  const {vi}=await import("vitest");
  const save=vi.spyOn(native,"saveTextFile").mockResolvedValue(null);
  const el=document.createElement("div");
  const root=createRoot(el);
  const id="post:restored:1";
  await connectThinkingHistory({list:async()=>[id],read:async()=>"history text",save:async()=>{}});
  try {
    await act(async()=>root.render(<><ThinkingBlock id={id}/><ThinkingExport rows={[{id,label:"Viewer",content:"answer"}]} pl/></>));
    expect(el.querySelector("details")?.open).toBe(false);
    expect(el.querySelector("pre")?.textContent).toBe("history text");
    expect(save).not.toHaveBeenCalled();
    await act(async()=>el.querySelector("button")?.click());
    expect(save.mock.calls[0][2]).toContain("history text\n[/Thinking]\nanswer");
  } finally {
    await act(async()=>root.unmount());
    save.mockRestore();
    await connectThinkingHistory();
  }
});

it("shows OpenRouter text and summaries without encrypted details or duplicate content",()=>{
  const reasoningDetails=[{type:"reasoning.summary",summary:"Summary"},{type:"reasoning.encrypted",data:"secret"},{type:"reasoning.text",text:"Visible"}];
  rememberThinking("chat:router","openrouter",{content:"Answer",reasoningDetails});
  const html=renderToStaticMarkup(<ThinkingBlock id="chat:router"/>);
  expect(html).toContain("Summary");
  expect(html).toContain("Visible");
  expect(html).not.toContain("secret");
  rememberThinking("chat:router","openrouter",{content:"Answer",reasoningContent:"Primary",reasoningDetails});
  expect(renderToStaticMarkup(<ThinkingBlock id="chat:router"/>)).not.toContain("Summary");
});
