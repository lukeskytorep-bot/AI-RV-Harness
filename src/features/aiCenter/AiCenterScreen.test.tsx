import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { createDefaultSettings } from "../../startupDefaults";
import type { AppRepository } from "../../storage/repository";
import type { Profile, Workspace } from "../../types";
import { AiCenterScreen } from "./index";

const now = "2026-09-02T10:00:00.000Z";
const profile: Profile = { id: "profile", name: "Nemo", createdAt: now, updatedAt: now };
const workspace: Workspace = { id: "workspace", profileId: profile.id, name: "Lab", kind: "legacy_combined", createdAt: now, updatedAt: now, lastOpenedAt: now };

describe("AiCenterScreen", () => {
  it("renders the AI Center presentation through its public feature entry point without repository work during render", () => {
    const html = renderToStaticMarkup(<AiCenterScreen
      settings={createDefaultSettings()}
      profiles={[profile]}
      workspaces={[workspace]}
      activeProfileId={profile.id}
      workspaceFilterId={workspace.id}
      repository={{} as AppRepository}
      initialView="overview"
      monitorPanel={<div>Monitor panel</div>}
      onProfileChange={vi.fn()}
    />);

    expect(html).toContain("AI Center");
    expect(html).toContain("Auxiliary procedural memory for this Viewer identity");
    expect(html).not.toContain("Viewer Notes are experimental");
    expect(html).toContain("How AI Center works");
  });
  it("presents Viewer Learning as separate Field Guide and Viewer Notes tabs", () => {
    const html = renderToStaticMarkup(<AiCenterScreen
      settings={createDefaultSettings()}
      profiles={[profile]}
      workspaces={[workspace]}
      activeProfileId={profile.id}
      workspaceFilterId={workspace.id}
      repository={{} as AppRepository}
      initialView="viewer-learning"
      monitorPanel={<div>Monitor panel</div>}
      onProfileChange={vi.fn()}
    />);

    expect(html).toContain("Viewer Learning");
    expect(html).toContain("Field Guide");
    expect(html).toContain("Viewer Notes");
  });

  it.each([["en", "How does Dreaming work?", "Dry run"], ["pl", "Jak działa Dreaming?", "Próba na sucho"]] as const)(
    "renders the %s Dreaming preparation without performing work during render", (language, help, dryRun) => {
      const listAiIdentities = vi.fn();
      const html = renderToStaticMarkup(<AiCenterScreen
        settings={{ ...createDefaultSettings(), interfaceLanguage: language }}
        profiles={[profile]}
        workspaces={[workspace]}
        activeProfileId={profile.id}
        workspaceFilterId={workspace.id}
        repository={{ listAiIdentities } as unknown as AppRepository}
        initialView="dreaming"
        monitorPanel={null}
        onProfileChange={vi.fn()}
      />);
      const helpSummaries = Array.from(
        html.matchAll(/<details\b[^>]*>\s*<summary\b[^>]*>([^<]*)<\/summary>/g),
        match => match[1],
      );
      expect(helpSummaries).toContain(help);
      expect(html).toContain(dryRun);
      expect(html).toContain("10</option>");
      expect(html).toContain("20</option>");
      expect(html).toContain("30</option>");
      expect(listAiIdentities).not.toHaveBeenCalled();
    },
  );

});
