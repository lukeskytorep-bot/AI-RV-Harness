// @vitest-environment jsdom
import { createRoot } from "react-dom/client";
import {act} from "react";
import { expect,it } from "vitest";
import { BlindTranscriptRecord } from "./BlindTranscriptRecord";
it("shows validated drawings and soft failures in order without mounting model markup",async()=>{
  const base={sessionId:"s",createdAt:"now"};
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  const host=document.createElement("div");
  const root=createRoot(host);
  await act(async()=>root.render(<BlindTranscriptRecord interfaceLanguage="pl" fallbackTranscript="" events={[
    {...base,id:"a",sequenceNumber:1,eventType:"VIEWER_RESPONSE",content:"First response"},
    {...base,id:"b",sequenceNumber:2,eventType:"RCP_SVG",metadata:{phase:2,offset:1,svg:'<svg><circle cx="7" cy="8" r="5"/></svg>'}},
    {...base,id:"c",sequenceNumber:3,eventType:"VIEWER_RESPONSE",content:"Next response"},
    {...base,id:"d",sequenceNumber:4,eventType:"RCP_SVG",metadata:{phase:3,offset:2,svg:"<svg><script>unexpected()</script></svg>"}}
  ]}/>));
  const html=host.innerHTML;
  await act(async()=>root.unmount());
  expect(html).toMatch(/First response[\s\S]+Szkic po fazie 2[\s\S]+<img[\s\S]+Next response[\s\S]+nie został wygenerowany/);
  expect(html).not.toContain("unexpected()");
});
