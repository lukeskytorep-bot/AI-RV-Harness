// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { it, expect, vi } from "vitest";
import { AiCenterScreen } from "./AiCenterScreen";
import { createDefaultSettings } from "../../startupDefaults";
import type { AppRepository } from "../../storage/repository";

for(const language of ["en","pl"] as const)it(`T1 AiCenter ${language}: distinguishes failed memory updates from model NO_CHANGE`,async()=>{
 const environment=globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT?:boolean};const previous=environment.IS_REACT_ACT_ENVIRONMENT;environment.IS_REACT_ACT_ENVIRONMENT=true;
 const identity={id:"ai",profileId:"p",role:"viewer",modelDisplayName:"Viewer",modelRoute:"route",provider:"custom_openai",credentialDisplay:"API",credentialFingerprint:"fingerprint",routeStatus:"available"};
 const settlements=[{kind:"field_guide",sessionId:"s",packetHash:"fg",auditId:"fg-audit",settlement:"failed_preserved",version:{id:"fg-v1",contentSha256:"hash"},attempts:2,status:"FAILED_CAPACITY",failureMessage:"Field capacity (3000/2048)"},{kind:"viewer_notes",sessionId:"s",packetHash:"vn",auditId:"vn-audit",settlement:"failed_preserved",version:null,attempts:2,status:"FAILED_PARSE",failureMessage:"Malformed JSON final response"}];
 const repository={listAiIdentities:vi.fn(async()=>[identity]),listMonitorRuns:vi.fn(async()=>[]),getViewerNoteBundle:vi.fn(async()=>({identity,settings:{capacityTokens:1024,defaultEnabled:true},versions:[],activationEvents:[],reflectionRuns:[{id:"vn-audit",status:"FAILED_PARSE",failureMessage:"Malformed JSON final response",createdAt:"2026-10-15T00:00:00Z",sourceSessionId:"s",sourceSnapshot:{sessionId:"s",sessionCode:"S",profileId:"p",capturedAt:"2026-10-15T00:00:00Z"}}]})),getFieldGuideBundle:vi.fn(async()=>({settings:{capacityTokens:2048},versions:[{id:"fg-v1",versionNumber:1,content:"guide",createdAt:"2026-10-15T00:00:00Z",sourceSnapshot:{sourceKind:"factory-baseline"}}],activationEvents:[]})),listFieldGuideLegacyBaselines:vi.fn(async()=>[]),listTrainingRuns:vi.fn(async()=>[{profileId:"p",learningSettlements:settlements}]),listArchivedTrainingRuns:vi.fn(async()=>[])} as unknown as AppRepository;
 const host=document.createElement("div");document.body.append(host);const root=createRoot(host);
 try{
   await act(async()=>{root.render(<AiCenterScreen settings={{...createDefaultSettings(),interfaceLanguage:language}} profiles={[{id:"p",name:"P",createdAt:"t",updatedAt:"t"}]} workspaces={[]} activeProfileId="p" workspaceFilterId={null} repository={repository} initialView="viewer-learning" monitorPanel={null} onProfileChange={()=>undefined}/>);});
   expect(host.textContent).toContain("Field capacity (3000/2048)");
   const tab=[...host.querySelectorAll("button")].find(b=>b.textContent===(language==="pl"?"Notatki Viewera":"Viewer Notes"))!;
   await act(async()=>tab.click());expect(host.textContent).toContain("Malformed JSON final response");expect(host.textContent).toContain(language==="pl"?"Aktualizacja nieudana — nadal brak zapisanej wersji":"Update failed — no saved version exists");expect(host.querySelector(".viewer-note-runs")?.textContent).not.toContain("NO_CHANGE");expect(host.querySelector(".viewer-note-runs details")?.hasAttribute("open")).toBe(false);
 }finally{await act(async()=>root.unmount());host.remove();environment.IS_REACT_ACT_ENVIRONMENT=previous;}
});

it.each([
  { language: "en", overview: "Overview", learning: "Viewer Learning", notes: "Viewer Notes", format: 1 },
  { language: "pl", overview: "Przegląd", learning: "Nauka Viewera", notes: "Notatki Viewera", format: 1 },
  { language: "en", overview: "Overview", learning: "Viewer Learning", notes: "Viewer Notes", format: 2 },
  { language: "pl", overview: "Przegląd", learning: "Nauka Viewera", notes: "Notatki Viewera", format: 2 },
] as const)("keeps the four $language views and opens Viewer memory in contract $format", async ({ language, overview, learning, notes, format }) => {
  const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = environment.IS_REACT_ACT_ENVIRONMENT;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  const root = createRoot(host);
  const viewer = {
    id: "viewer-route", profileId: "p", role: "viewer", modelDisplayName: "Registered Viewer",
    modelRoute: "provider/model", provider: "custom_openai", credentialDisplay: "API", credentialFingerprint: "fingerprint",
  };
  const listAiIdentities = vi.fn(async () => [viewer, { ...viewer, id: "monitor-route", role: "monitor" }]);
  const getFieldGuideBundle = vi.fn(async (_id: string, documentLanguage: "pl" | "en") => ({
    identityId: viewer.id, settings: { capacityTokens: 2048 }, versions: [],
    activeVersion: { content: `Saved guide ${documentLanguage}`, contentSha256: "hash", versionNumber: 1, createdAt: "2026-10-15",
      sourceSnapshot: { sourceKind: "factory-baseline" } },
  }));
  const getViewerNoteBundle = vi.fn(async () => ({
    identity: viewer, settings: { capacityTokens: 1024, defaultEnabled: true }, versions: [], reflectionRuns: [],
    activeVersion: { id: "notes", versionNumber: 1, content: "Saved notes" },
  }));
  const emptyList = async () => [];
  const setFieldGuideCapacity = vi.fn(async () => undefined);
  const readCanonical = vi.fn(async () => ({
    identityId: viewer.id, settings: { capacityTokens: 2048 }, versions: [], activationEvents: [],
    activeVersion: { content: "Canonical guide", contentSha256: "hash", versionNumber: 1, createdAt: "2026-10-15",
      sourceSnapshot: { sourceKind: "factory-baseline" } },
  }));
  const setCanonicalCapacity = vi.fn(async () => undefined);
  const repository = {
    listAiIdentities, getFieldGuideBundle, getViewerNoteBundle, setFieldGuideCapacity,
    getFieldGuideStorageContractVersion: async () => format,
    singleFieldGuide: { getExistingFieldGuideBundle: readCanonical, setFieldGuideCapacity: setCanonicalCapacity, listFieldGuideLegacyBaselines: emptyList },
    listSingleDreaming053: emptyList, listLegacyDreaming053: emptyList,
    listFieldGuideLegacyBaselines: emptyList, listTrainingRuns: emptyList, listArchivedTrainingRuns: emptyList,
  } as unknown as AppRepository;
  const tab = (label: string) => [...host.querySelectorAll<HTMLButtonElement>(".ai-center-tabs button")]
    .find(button => button.textContent === label)!;
  const renderView = (initialView: ComponentProps<typeof AiCenterScreen>["initialView"], interfaceLanguage: "pl" | "en" = language) =>
    act(async () => root.render(<AiCenterScreen settings={{ ...createDefaultSettings(), interfaceLanguage }}
      profiles={[{ id: "p", name: "Profile", createdAt: "t", updatedAt: "t" }]} workspaces={[]} activeProfileId="p"
      workspaceFilterId={null} repository={repository} initialView={initialView} initialDreamingViewerId={viewer.id}
      monitorPanel={<p>Monitor content</p>} onProfileChange={vi.fn()} />));
  try {
    await renderView("identities");
    expect(tab(overview).classList.contains("active")).toBe(true);
    expect([...host.querySelectorAll(".ai-center-tabs button")].map(button => button.textContent))
      .toEqual([overview, "AI Monitor", learning, "Dreaming"]);
    expect([...host.querySelectorAll(".ai-center-cards h2")].map(card => card.textContent)).toEqual(["AI Monitor", learning]);
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-controls="ai-center-help-panel"]')!.click());
    const helpText = host.querySelector("#ai-center-help-panel")?.textContent;
    expect(helpText).toContain(language === "pl" ? "Pamięć Viewera jest przypisana" : "Viewer memory belongs");
    expect(helpText).not.toContain("AI Identities");
    expect(helpText).toContain(language === "pl" ? "Dreaming, także w V2" : "Dreaming run, including V2");
    expect(host.querySelector(".ai-center-experimental")?.textContent)
      .toContain(language === "pl" ? "Dreaming, także w V2" : "Dreaming, including V2");
    await act(async () => tab("AI Monitor").click());
    expect(host.textContent).toContain("Monitor content");
    await act(async () => tab(learning).click());
    expect(host.textContent).toContain(format === 2 ? "Canonical guide" : `Saved guide ${language}`);
    const guideSelectors = host.querySelectorAll<HTMLSelectElement>(".field-guide-current select");
    expect(guideSelectors).toHaveLength(1);
    expect([...guideSelectors[0].options].map(option => option.value)).toEqual(["512", "1024", "2048", "4096", "8192"]);
    expect(host.querySelector(".field-guide-current")?.textContent).not.toMatch(/Język|Language|Język pamięci|Memory language/);
    const notesButton = [...host.querySelectorAll("button")].find(button => button.textContent === notes)!;
    await act(async () => notesButton.click());
    expect(host.textContent).toContain("Saved notes");
    const notesSelect = host.querySelector<HTMLSelectElement>(".viewer-notes-current select")!;
    expect([...notesSelect.options].map(option => option.value)).toEqual(["512", "1024", "2048", "4096", "8192"]);
    expect(listAiIdentities).toHaveBeenCalledWith("p");
    expect(getFieldGuideBundle.mock.calls).toEqual(format === 2 ? [] : [[viewer.id, "pl"], [viewer.id, "en"]]);
    expect(readCanonical.mock.calls).toEqual(format === 2 ? [[viewer.id]] : []);
    expect(getViewerNoteBundle.mock.calls).toEqual([[viewer.id]]);
    // Change the global setting without remounting AI Center. There is no independent language selector.
    const otherLanguage = language === "pl" ? "en" : "pl";
    await renderView("viewer-learning", otherLanguage);
    const guideTab = [...host.querySelectorAll(".module-tabs button")].find(button => button.textContent === (otherLanguage === "pl" ? "Przewodnik Pola" : "Field Guide")) as HTMLButtonElement;
    await act(async () => guideTab.click());
    expect(host.textContent).toContain(format === 2 ? "Canonical guide" : `Saved guide ${otherLanguage}`);
    const capacity = host.querySelector<HTMLSelectElement>(".field-guide-current select")!;
    await act(async () => { capacity.value = "512"; capacity.dispatchEvent(new Event("change", { bubbles: true })); });
    if (format === 2) {
      expect(setFieldGuideCapacity).not.toHaveBeenCalled();
      expect(setCanonicalCapacity).toHaveBeenLastCalledWith(viewer.id, 512);
    } else {
      expect(setFieldGuideCapacity).toHaveBeenLastCalledWith(viewer.id, otherLanguage, 512);
    }
    await renderView("viewer-learning", language);

    await act(async () => tab("Dreaming").click());
    if (format === 2) {
      expect(host.querySelector<HTMLSelectElement>(".dreaming-config-grid select")?.value).toBe(viewer.id);
    } else {
      const select = host.querySelector<HTMLSelectElement>(".dreaming-viewer-control select")!;
      expect(select.value).toBe(viewer.id);
      expect([...select.options].map(option => option.value)).toEqual(["", viewer.id]);
    }
    await act(async () => tab(overview).click());
    expect(host.querySelector(".ai-center-overview")).not.toBeNull();
    await renderView("monitor");
    expect(host.textContent).toContain("Monitor content");
    await renderView("identities");
    expect(tab(overview).classList.contains("active")).toBe(true);
    expect(host.querySelector(".ai-center-overview")).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    environment.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});
