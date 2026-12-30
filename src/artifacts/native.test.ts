import { beforeEach, expect, it, vi } from "vitest";
import { loadRevealImageForJudge, storeRevealArtifact, storeTargetArtifact } from "./native";
import { chooseAndImportAttachments } from "../attachments/native";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../storage", () => ({ isTauriRuntime: () => true }));
beforeEach(() => { invoke.mockReset(); });

it("leaves chat attachment parsing and rejection to the native picker", async () => {
  const failure = new Error("invalid image");
  invoke.mockRejectedValueOnce(failure);
  await expect(chooseAndImportAttachments("Choose")).rejects.toBe(failure);
  expect(invoke).toHaveBeenCalledWith("choose_and_import_attachments", { title: "Choose" });
});

it("keeps target, Reveal and Judge requests separate", async () => {
  const file = new File([new Uint8Array([0, 1, 255])], "example.PNG");
  const payload = { originalFileName: file.name, mimeType: "image/png", dataBase64: "AAH/" };
  await storeTargetArtifact("t", file);
  expect(invoke).toHaveBeenCalledWith("store_target_artifact", { request: { targetId: "t", ...payload } });
  invoke.mockResolvedValueOnce({ path: "stored/example.png" });
  const saved = await storeRevealArtifact("s", file);
  expect(invoke).toHaveBeenCalledWith("store_reveal_artifact", { request: { sessionId: "s", ...payload } });
  await loadRevealImageForJudge(saved);
  expect(invoke).toHaveBeenCalledWith("read_reveal_image_for_judge", { path: saved.path });
});

it("rejects a text target before invoking native storage", async () => {
  await expect(storeTargetArtifact("t", new File(["text"], "sample.txt"))).rejects.toThrow("supported images");
  expect(invoke).not.toHaveBeenCalled();
});

it.each([storeTargetArtifact, storeRevealArtifact])("checks image size before reading the file", async store => {
  const read = vi.fn(async () => new ArrayBuffer(1));
  const file = (size:number) => ({name:"photo.JPG", type:"application/octet-stream", size, arrayBuffer:read} as unknown as File);
  await expect(store("id",file(0))).rejects.toThrow("5 MiB");
  await expect(store("id",file(5242881))).rejects.toThrow("5 MiB");
  expect(read).not.toHaveBeenCalled();
  await store("id",file(5242880));
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("keeps the separate limit for Reveal documents",async()=>{
  const text = {name:"notes.md",type:"text/markdown",size:6*1024*1024,arrayBuffer:async()=>new ArrayBuffer(1)} as File;
  await storeRevealArtifact("s",text);
  expect(invoke).toHaveBeenCalledTimes(1);
});
