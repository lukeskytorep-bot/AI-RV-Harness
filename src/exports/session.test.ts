import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppRepository } from "../storage/repository";

const { writeExportPackage } = vi.hoisted(() => ({ writeExportPackage: vi.fn() }));
vi.mock("./native", () => ({ writeExportPackage }));

import { rememberThinking } from "../providers/displayThinking";
import { exportSessionRecord } from "./session";

describe("complete session export", () => {
  beforeEach(() => vi.clearAllMocks());

  it("writes the readable record to the chosen folder without credential references", async () => {
    const recordExport = vi.fn();
    const repository = {
      listSessionEvents: async()=>[{id:"evt",role:"assistant",eventType:"VIEWER_RESPONSE",content:"viewer response",metadata:{attemptId:"selected"}}],
      listRvSessions: vi.fn().mockResolvedValue([{
        id: "session-1", workspaceId: "workspace-1", profileId: "profile-1", sessionCode: "RVH-ONE",
        state: "Completed", runType: "automatic", preRevealTranscript: "exact instruction\n\nviewer response",
        postRevealTranscript: "viewer review", createdAt: "2026-08-19T10:00:00Z", updatedAt: "2026-08-19T10:10:00Z", completedAt: "2026-08-19T10:10:00Z",
      }]),
      getReveal: vi.fn().mockResolvedValue({ source: "external_mixed", text: "true target", artifactManifest: [{ artifactId: "image", path: "/managed/reveal.png", originalFileName: "target image.png", mimeType: "image/png", size: 123, sha256: "a".repeat(64) }], hash: "reveal-hash" }),
      listJudgeScores: vi.fn().mockResolvedValue([{ id: "score", judgeRunId: "judge-run", judgeIndex: 1, modelRoute: "openrouter:judge", gestalt: 2.5, verifiableFeatures: 2, activityFunctionEvent: 1.5, confabulationControl: 1, total: 7, narrative: { strongestMatches: ["silna struktura"], majorMissesContradictions: ["brak koloru"], confabulationObservations: ["niepoparta etykieta"], conciseRationale: "Istotna zgodność." }, frozenAt: "now", createdAt: "now" }]),
      getSessionSnapshot: vi.fn().mockResolvedValue({
        credentialId: "credential-secret-reference", credentialHint: "should-not-export",
        modelId: "viewer-model", modelRoute: "openrouter:viewer-model",
        protocol: { id: "full-rcp", version: "1.5a" },
      }),
      listWorkspaces: vi.fn().mockResolvedValue([{ id: "workspace-1", name: "Badania" }]),
      listProfiles: vi.fn().mockResolvedValue([{ id: "profile-1", name: "Nemo" }]),
      listTargetClarifications: vi.fn().mockResolvedValue([]),
      recordExport,
    } as unknown as AppRepository;
    writeExportPackage.mockResolvedValueOnce("C:/Chosen/RV_Session_RVH-ONE");

    rememberThinking("rv:selected","openrouter",{content:"viewer response",reasoningContent:"SELECTED_PRIVATE"});
    rememberThinking("rv:other","openrouter",{content:"another",reasoningContent:"OTHER_PRIVATE"});
    const result = await exportSessionRecord(repository, "workspace-1", "session-1", "pl", "C:/Chosen", new Date("2026-08-19T11:00:00Z"));

    expect(result).toBe("C:/Chosen/RV_Session_RVH-ONE");
    const request = writeExportPackage.mock.calls[0][0] as { baseDirectory: string; destination: string; files: Array<{ relativePath: string; content: string }>; artifactCopies: Array<{ sourcePath: string; relativePath: string }> };
    expect(request.baseDirectory).toBe("C:/Chosen");
    expect(request.destination).toBe("external");
    const completeSession = request.files.find((file) => file.relativePath === "complete_session.md")?.content ?? "";
    expect(completeSession).toContain("exact instruction");
    expect(completeSession).toContain("true target");
    expect(completeSession).toContain("reveal_files/01_target_image.png");
    expect(completeSession).toContain("- Przestrzeń robocza: Badania");
    expect(completeSession).toContain("- Profil: Nemo");
    expect(completeSession).toContain("- Tryb: Automatyczna sesja RV");
    expect(completeSession).toContain("- Protokół: full-rcp 1.5a");
    expect(completeSession).toContain("- Model Viewera: openrouter:viewer-model");
    expect(completeSession).toContain("- Modele Judge: openrouter:judge");
    expect(completeSession).toContain("Judge 1 — 7.0/10");
    expect(completeSession).toContain("- Gestalt: 2.5/3");
    expect(completeSession).toContain("- Kontrola konfabulacji: 1.0/2");
    expect(completeSession).toContain("niepoparta etykieta");
    expect(completeSession).toContain("- Utworzono:");
    expect(completeSession).toContain("- Zakończono:");
    expect(completeSession).toContain("- Wyeksportowano:");
    expect(request.files).toHaveLength(1);
    expect(request.files.some((file) => file.relativePath.endsWith(".json"))).toBe(false);
    expect(request.files.map((file) => file.content).join("\n")).not.toContain("credential-secret-reference");
    expect(request.artifactCopies).toEqual([{ sourcePath: "/managed/reveal.png", relativePath: "reveal_files/01_target_image.png" }]);
    expect(recordExport).toHaveBeenCalledWith("workspace-1", undefined, "complete_session", result, expect.stringMatching(/^[a-f0-9]{64}$/));
    expect(completeSession).not.toContain("SELECTED_PRIVATE");
    await exportSessionRecord(repository,"workspace-1","session-1","pl","C:/Chosen",new Date("2026-08-19T11:00:00Z"),true);
    const extra = writeExportPackage.mock.calls[1][0];
    expect(extra.exportId).toMatch(/_Thinking$/);
    expect(extra.artifactCopies).toEqual(request.artifactCopies);
    expect(extra.files[0].content.startsWith(completeSession)).toBe(true);
    expect(extra.files[0].content).toContain("SELECTED_PRIVATE");
    expect(extra.files[0].content).not.toContain("OTHER_PRIVATE");
  });
});

it("places only accepted sketches at the original offsets in both Markdown variants",async()=>{
  const svg=await import("../sessions/svgSketch");
  const png=vi.spyOn(svg,"sketchPng").mockResolvedValue("data:image/png;base64,TEST");
  const session={id:"s",sessionCode:"RVH-S",state:"Completed",runType:"automatic",preRevealTranscript:"A1\n\nB2",postRevealTranscript:""};
  const repository={
    listRvSessions:async()=>[session],getReveal:async()=>null,listJudgeScores:async()=>[],listTargetClarifications:async()=>[],
    listWorkspaces:async()=>[],listProfiles:async()=>[],recordExport:async()=>{},
    getSessionSnapshot:async()=>({svgSketches:true,protocol:{id:"full-rcp",version:"1"}}),
    listSessionEvents:async()=>[2,3].map(phase=>({eventType:"RCP_SVG",sessionId:"s",metadata:{phase,offset:2,passIndex:1,
      thinkingId:"rv:s-svg-1-2",svg:phase===2?'<svg><circle cx="4" cy="5" r="2"/></svg>':""}}))
  } as unknown as AppRepository;
  rememberThinking("rv:s-svg-1-2","openrouter",{content:"svg",reasoningContent:"secretSketch"});
  try {
    for(const fmt of ["png","svg"] as const) for(const thinking of [false,true]){
      await exportSessionRecord(repository,"w","s","en","folder",new Date(),thinking,fmt);
      const files=writeExportPackage.mock.calls.at(-1)![0].files;
      const md=files.at(-1).content;
      expect(md).toMatch(/A1[\s\S]+Sketch after phase 2[\s\S]+B2/);
      expect(md).not.toContain("Sketch after phase 3");
      expect(md.includes("secretSketch")).toBe(thinking);
      expect(md).toContain(fmt==="svg"?"```svg":"(drawings/phase-2-1.png)");
      if(fmt==="png") expect(files[0]).toEqual({relativePath:"drawings/phase-2-1.png",content:"data:image/png;base64,TEST"});
    }
    expect(session.preRevealTranscript).toBe("A1\n\nB2");
  } finally {png.mockRestore();}
});
