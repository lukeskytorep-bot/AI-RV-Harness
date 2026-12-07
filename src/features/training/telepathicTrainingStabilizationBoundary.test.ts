import { describe, expect, it } from "vitest";
import fs from "node:fs";

const panel = fs.readFileSync(new URL("../conversations/TelepathicTrainingPanel.tsx", import.meta.url), "utf8");
const screen = fs.readFileSync(new URL("../conversations/ConversationsScreen.tsx", import.meta.url), "utf8");

describe("STEP 4B stabilization boundary", () => {
  it("raises application busy state synchronously before async work", () => {
    expect(panel).toContain("runGuard.current = true;");
    expect(panel).toContain("onBusyChange?.(true);");
    expect(panel.indexOf("onBusyChange?.(true);")).toBeLessThan(panel.indexOf("setBusy(true);"));
    expect(panel).toContain("onBusyChange?.(false);");
  });

  it("uses a synchronous Conversations guard when leaving either exchange variant", () => {
    expect(screen).toContain("const operationBusyRef = useRef(false);");
    expect(screen).toContain("operationBusyRef.current = busy;");
    expect(screen).toContain('if (!operationBusyRef.current) setExchangeKind("human-ai")');
    expect(screen).toContain('if (!operationBusyRef.current) setExchangeKind("ai-ai")');
    expect(screen).toContain('if (!operationBusyRef.current) setSurface("conversation")');
  });

  it("recovers the concrete series started by the failed operation", () => {
    expect(panel).toContain("recoverySeriesId?: string");
    expect(panel).toContain("const seriesId = recoverySeriesId ?? activeSeriesIdRef.current;");
    expect(panel).toContain("}, seriesId);");
    expect(panel).toContain("await refreshHistory().catch(() => undefined);");
  });

  it("wires the shared checkpoint refresh to Training's series, Workspace and action revision", () => {
    expect(panel).toContain("const refresh = useTelepathicCheckpointRefresh({");
    expect(panel).toContain("seriesId: activeSeries?.config.seriesId");
    expect(panel).toContain("workspaceId: activeSeries?.config.seriesWorkspaceId");
    expect(panel).toContain("revision: refreshGenerationRef");
    expect(panel).toContain("refreshGenerationRef.current += 1;");
  });

  it("starts without a visible cost preflight and keeps authoritative engine validation", () => {
    expect(panel).not.toContain("Run preflight");
    expect(panel).not.toContain("Baseline cost estimate");
    expect(panel).toContain("resolveTelepathicAiRouteFromRepository");
    expect(panel).toContain("createTelepathicAiTrainingSeries");
  });
});
