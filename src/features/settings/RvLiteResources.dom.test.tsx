// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AboutProtocolsCard } from "./SettingsScreen";
import { ProtocolDialog } from "../../components/ProtocolDialog";
import { getCopy } from "../../i18n";
import { getRvLite } from "../../resources/protocolRegistry";

it("opens the exact four selectable RV Lite documents in Settings",async()=>{
  const env = globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean};
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div"), root = createRoot(host);
  const copy = getCopy("en"), open = vi.fn();
  try {
    for (const variant of ["core","extended"] as const) for (const language of ["pl","en"] as const) {
      await act(async()=>root.render(<AboutProtocolsCard copy={copy} onOpen={open} onOpenPrompt={vi.fn()} />));
      const resource = getRvLite(language,variant);
      const card = [...host.querySelectorAll("article")].find(node=>node.querySelector("strong")?.textContent ===
        copy.rvLite+(variant==="core"?" Core":" Extended"));
      await act(async()=>card!.querySelectorAll("button")[language==="pl"?0:1].click());
      const selected = open.mock.calls.at(-1)![0];
      expect(selected).toBe(resource);
      await act(async()=>root.render(<ProtocolDialog copy={copy} resource={selected} onClose={vi.fn()} />));
      const range = document.createRange();
      range.selectNodeContents(host.querySelector("pre")!);
      expect(range.toString()).toBe(resource.content);
    }
  } finally { await act(async()=>root.unmount()); env.IS_REACT_ACT_ENVIRONMENT = previous; }
});
