import { beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserRepository } from "../storage/browserRepository";
import type { ProviderConfig, ProviderModel } from "../providers/types";
import { listEligibleViewerIdentities, requireWorkspaceViewerRoute } from "../aiCenter/viewerIdentitySelection";
import { prepareFieldGuideForSession } from "../aiCenter/fieldGuide";
import { prepareViewerNotesForSession } from "../aiCenter/viewerNotes";
import { saveViewerProfile, profileSaveErrorMessage, type ViewerProfileSaveSession } from "./viewerProfileSave";
const runtime = vi.hoisted(() => ({ desktop: true }));
const fingerprint = vi.hoisted(() => vi.fn(async () => "native-one"));
vi.mock("../storage", () => ({ isTauriRuntime: () => runtime.desktop }));
vi.mock("../providers/native", () => ({ credentialIdentityFingerprint: fingerprint }));
class MemoryStorage {
  values = new Map<string,string>();
  getItem(k: string) { return this.values.get(k) ?? null; }
  setItem(k: string,v: string) { this.values.set(k,v); }
  removeItem(k: string) { this.values.delete(k); }
}
const config = { id: "pc", credentialId: "key", credentialFingerprint: "metadata-sha", provider: "custom_openai", baseUrl: "https://integrate.api.nvidia.com/v1", enabled: true } as ProviderConfig;
const model = { providerConfigId: "pc", provider: "custom_openai", modelId: "gemma", route: "custom:gemma", displayName: "Gemma" } as ProviderModel;
const values = { name: "Viewer", aiConfiguration: { credentialId: "key", defaultViewerModelId: "gemma" } };
function repository() {
  const repo = new BrowserRepository();
  vi.spyOn(repo, "listProviderConfigs").mockResolvedValue([config]);
  vi.spyOn(repo, "listProviderModels").mockResolvedValue([model]);
  return repo;
}
beforeEach(() => { vi.stubGlobal("localStorage", new MemoryStorage()); runtime.desktop = true; fingerprint.mockReset().mockResolvedValue("native-one"); });
describe("Viewer profile save integration with repository persistence", () => {
  it("does not report a new unconfigured profile as fully saved", async () => {
    const repo = repository();
    await expect(saveViewerProfile({ repository: repo, values: { name: "Missing route" } })).rejects.toMatchObject({ failure: { code: "configuration_missing" } });
    expect(await repo.listProfiles()).toHaveLength(0);
  });
  it("native preparation failure creates no profile, workspaces or identity; retry creates exactly one", async () => {
    const repo = repository(); const session: ViewerProfileSaveSession = {};
    fingerprint.mockRejectedValueOnce(new Error("secret must not reach UI"));
    const error = await saveViewerProfile({ repository: repo, values, session }).catch(e => e);
    expect(profileSaveErrorMessage(error, "pl")).toContain("Nie można odczytać");
    expect(profileSaveErrorMessage(error, "en")).not.toContain("secret");
    expect(await repo.listProfiles()).toHaveLength(0); expect(await repo.listWorkspaces()).toHaveLength(0);
    const saved = await saveViewerProfile({ repository: repo, values, session });
    expect(await repo.listProfiles()).toHaveLength(1); expect(await repo.listWorkspaces()).toHaveLength(2);
    expect(await repo.listAiIdentities(saved.profile.id)).toHaveLength(1);
  });
  it("fresh custom profile exposes the exact identity to Training and all three workspace flows", async () => {
    const repo = repository(); const saved = await saveViewerProfile({ repository: repo, values, session: {} });
    const profile = saved.profile;
    const eligible = await listEligibleViewerIdentities({ repository: repo, profileId: profile.id, language: "en", providerConfigs: [config], models: [model] });
    expect(eligible).toHaveLength(1);
    const identity = eligible[0].identity;
    for (const workspace of [saved.created!.conversationWorkspace, saved.created!.rvWorkspace]) {
      await expect(requireWorkspaceViewerRoute({ repository: repo, workspace, profile, identityId: identity.id, providerConfig: config, model })).resolves.toMatchObject({ id: identity.id });
    }
    const guide = await prepareFieldGuideForSession({ repository: repo, profile, providerConfig: config, model, language: "en" });
    const notes = await prepareViewerNotesForSession({ repository: repo, profileId: profile.id, providerConfig: config, model, enabled: true });
    expect(guide.aiIdentityId).toBe(identity.id); expect(notes.aiIdentityId).toBe(identity.id);
    expect(await repo.listAiIdentities(profile.id)).toHaveLength(1);
  });
  it.each([false, true])("retries the same durable profile after a partial save (clean start: %s)", async (cleanStart) => {
    const repo = repository(); const session: ViewerProfileSaveSession = {};
    vi.spyOn(repo, "ensureAiIdentity").mockRejectedValueOnce(new Error("disk failure"));
    const input = {
      ...values,
      cleanStart,
      aiConfiguration: { ...values.aiConfiguration, defaultViewerSystemPrompt: "Bundled guide" },
    };
    const error = await saveViewerProfile({ repository: repo, values: input, session }).catch(e => e);
    expect(profileSaveErrorMessage(error,"pl")).toContain("częściowo");
    expect(session.created).toBeDefined(); const id = session.created!.profile.id;
    const retried = await saveViewerProfile({ repository: repo, values: input, session });
    expect(retried.profile.id).toBe(id);
    expect(Boolean(retried.profile.cleanStart)).toBe(cleanStart);
    expect(retried.profile.defaultViewerSystemPrompt).toBe(cleanStart ? undefined : "Bundled guide");
    expect(await repo.listProfiles()).toHaveLength(1);
    expect(await repo.listWorkspaces()).toHaveLength(2); expect(await repo.listAiIdentities(id)).toHaveLength(1);
  });
  it("edit preflight failure leaves existing profile and learning untouched", async () => {
    const repo = repository(); const saved = await saveViewerProfile({ repository: repo, values });
    const before = [...(localStorage as unknown as MemoryStorage).values];
    fingerprint.mockRejectedValue(new Error("keychain"));
    await expect(saveViewerProfile({ repository: repo, existingProfileId: saved.profile.id, values: { ...values, name: "Changed" } })).rejects.toMatchObject({ profileId: undefined });
    expect([...(localStorage as unknown as MemoryStorage).values]).toEqual(before);
  });
  it("resave preserves exact identity, Field Guide and Viewer Notes; changed key creates separate learning", async () => {
    const repo = repository(); const saved = await saveViewerProfile({ repository: repo, values });
    const [identity] = await repo.listAiIdentities(saved.profile.id);
    await prepareFieldGuideForSession({ repository: repo, profile: saved.profile, providerConfig: config, model, language: "en" });
    const guide = await repo.getExistingFieldGuideBundle(identity.id, "en");
    await repo.beginViewerNoteReflection({ id: "learning", aiIdentityId: identity.id, sourceSessionId: "s", sourceWorkspaceId: saved.created!.rvWorkspace.id,
      sourceSnapshot: { schemaVersion: 1, sessionId: "s", sessionCode: "RV", workspaceId: saved.created!.rvWorkspace.id, profileId: saved.profile.id, protocolId: "rv-lite-core", protocolVersion: "1.0", sessionRunType: "automatic", capturedAt: "now" }, reflectionPacketSha256: "packet", packetJson: "{}" });
    await repo.commitViewerNoteReflection({ runId: "learning", aiIdentityId: identity.id, sourceSessionId: "s", sourceWorkspaceId: saved.created!.rvWorkspace.id, decision: "UPDATE", notes: "Preserve learned sensory procedure", contentSha256: "hash", estimatedTokens: 8, capacityTokens: 1024, protocolId: "rv-lite-core", sessionRunType: "automatic", changeSummary: "learned", reflectionPacketSha256: "packet", modelRouteSnapshot: model.route, generationSettingsSnapshot: { requested: {}, effective: {}, omitted: [] }, rawFinalResponseSha256: "response" });
    const notes = await repo.getExistingViewerNoteBundle(identity.id);
    const metadataEnsure = vi.spyOn(repo, "ensureAiIdentity");
    fingerprint.mockClear();
    await saveViewerProfile({ repository: repo, values: { name: saved.profile.name, targetCodeMode: "without_code" }, existingProfileId: saved.profile.id });
    expect(metadataEnsure).not.toHaveBeenCalled();
    expect(fingerprint).not.toHaveBeenCalled();
    expect(await repo.getExistingFieldGuideBundle(identity.id, "en")).toEqual(guide);
    expect(await repo.getExistingViewerNoteBundle(identity.id)).toEqual(notes);
    metadataEnsure.mockRestore();
    await saveViewerProfile({ repository: repo, values, existingProfileId: saved.profile.id });
    expect((await repo.listAiIdentities(saved.profile.id)).map(i => i.id)).toEqual([identity.id]);
    expect(await repo.getExistingFieldGuideBundle(identity.id,"en")).toEqual(guide);
    const afterNotes = await repo.getExistingViewerNoteBundle(identity.id);
    expect(afterNotes?.identity.id).toBe(identity.id);
    expect(afterNotes?.versions).toEqual(notes?.versions);
    expect(afterNotes?.settings).toEqual(notes?.settings);
    expect(afterNotes?.reflectionRuns).toEqual(notes?.reflectionRuns);
    expect(afterNotes?.activeVersion?.content).toBe("Preserve learned sensory procedure");
    const ensure = vi.spyOn(repo,"ensureAiIdentity");
    await listEligibleViewerIdentities({ repository: repo, profileId: saved.profile.id, language: "en", providerConfigs: [config], models: [model] });
    expect(ensure).not.toHaveBeenCalled();
    fingerprint.mockResolvedValue("native-two");
    await saveViewerProfile({ repository: repo, values, existingProfileId: saved.profile.id });
    expect(await repo.listAiIdentities(saved.profile.id)).toHaveLength(2);
    expect(await repo.getExistingFieldGuideBundle(identity.id,"en")).toEqual(guide);
  });
  it("metadata edits do not prepare the stored route or touch identity, even when the route is missing", async () => {
    const repo = new BrowserRepository();
    const profile = await repo.createProfile({ name: "Legacy" });
    const ensure = vi.spyOn(repo, "ensureAiIdentity");
    const configure = vi.spyOn(repo, "setProfileAiConfiguration");
    fingerprint.mockRejectedValue(new Error("keychain"));
    const listConfigs = vi.spyOn(repo, "listProviderConfigs").mockRejectedValue(new Error("provider unavailable"));
    await saveViewerProfile({ repository: repo, values: { name: "Legacy", targetCodeMode: "without_code" }, existingProfileId: profile.id });
    expect((await new BrowserRepository().listProfiles())[0]).toMatchObject({ name: "Legacy", targetCodeMode: "without_code" });
    expect(ensure).not.toHaveBeenCalled();
    expect(configure).not.toHaveBeenCalled();
    expect(fingerprint).not.toHaveBeenCalled();
    expect(listConfigs).not.toHaveBeenCalled();
  });
  it("metadata write failure can be retried without creating another profile", async () => {
    const repo = repository(); const profile = await repo.createProfile({ name: "Legacy" });
    vi.spyOn(repo, "updateProfile").mockRejectedValueOnce(new Error("disk failure"));
    const input = { repository: repo, existingProfileId: profile.id, values: { name: "Legacy", targetCodeMode: "without_code" as const } };
    await expect(saveViewerProfile(input)).rejects.toBeInstanceOf(Error);
    expect((await repo.listProfiles())[0].targetCodeMode).toBe("with_code");
    await saveViewerProfile(input);
    expect(await repo.listProfiles()).toHaveLength(1);
    expect((await repo.listProfiles())[0].targetCodeMode).toBe("without_code");
  });
  it("preserves omitted metadata and permits explicit clearing in metadata-only saves", async () => {
    const repo = new BrowserRepository();
    const profile = await repo.createProfile({ name: "Legacy", humanName: "Human", note: "Very important" });
    const save = (values: Parameters<typeof saveViewerProfile>[0]["values"]) => saveViewerProfile({ repository: repo, existingProfileId: profile.id, values });
    await save({ name: "Legacy", targetCodeMode: "without_code" });
    expect((await new BrowserRepository().listProfiles())[0]).toMatchObject({ humanName: "Human", note: "Very important", targetCodeMode: "without_code" });
    await save({ name: "Legacy", humanName: undefined });
    let stored = (await new BrowserRepository().listProfiles())[0];
    expect(stored.humanName).toBeUndefined();
    expect(stored.note).toBe("Very important");
    await save({ name: "Legacy", note: "" });
    stored = (await new BrowserRepository().listProfiles())[0];
    expect(stored.note).toBeUndefined();
    expect(stored.targetCodeMode).toBe("without_code");
  });
  it("preserves omitted metadata during an AI configuration save", async () => {
    const repo = repository();
    const saved = await saveViewerProfile({ repository: repo, values: { ...values, humanName: "Human", note: "Very important" } });
    const updated = await saveViewerProfile({ repository: repo, existingProfileId: saved.profile.id, values: { ...values, targetCodeMode: "without_code" } });
    expect(updated.profile).toMatchObject({ humanName: "Human", note: "Very important", targetCodeMode: "without_code" });
  });
  it("Browser save never invokes native IPC", async () => {
    runtime.desktop = false; const repo = repository();
    const saved = await saveViewerProfile({ repository: repo, values });
    expect((await repo.listAiIdentities(saved.profile.id))[0].credentialFingerprint).toBe("metadata-sha");
    expect(fingerprint).not.toHaveBeenCalled();
  });
});
