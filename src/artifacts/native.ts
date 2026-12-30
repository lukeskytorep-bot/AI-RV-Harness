import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../storage";
import type { ProviderImageInput } from "../providers/types";
import type { RevealArtifactRecord } from "../sessions/types";

function requireDesktop(): void {
  if (!isTauriRuntime()) throw new Error("Artifact storage requires the desktop runtime.");
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export function checkImageSize(file: File): void {
  if (file.size < 1 || file.size > MAX_IMAGE_BYTES) {
    throw new Error("Image must be between 1 byte and 5 MiB.");
  }
}

export function checkRevealSize(file: File): void {
  if (normalizedMime(file).startsWith("image/")) checkImageSize(file);
  else if (file.size > 25 * 1024 * 1024) throw new Error("Reveal document exceeds the 25 MiB per-file limit.");
}

export async function storeRevealArtifact(sessionId: string, file: File): Promise<RevealArtifactRecord> {
  requireDesktop();
  checkRevealSize(file);
  const bytes = new Uint8Array(await file.arrayBuffer());
  return invoke<RevealArtifactRecord>("store_reveal_artifact", {
    request: {
      sessionId,
      originalFileName: file.name,
      mimeType: normalizedMime(file),
      dataBase64: bytesToBase64(bytes),
    },
  });
}

export async function storeTargetArtifact(targetId: string, file: File): Promise<RevealArtifactRecord> {
  requireDesktop();
  checkImageSize(file);
  const mimeType = normalizedMime(file);
  if (!mimeType.startsWith("image/")) throw new Error("Target artifacts must be supported images.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  return invoke<RevealArtifactRecord>("store_target_artifact", {
    request: {
      targetId,
      originalFileName: file.name,
      mimeType,
      dataBase64: bytesToBase64(bytes),
    },
  });
}

export async function loadRevealImageForJudge(artifact: RevealArtifactRecord): Promise<ProviderImageInput> {
  requireDesktop();
  return invoke<ProviderImageInput>("read_reveal_image_for_judge", { path: artifact.path });
}

function normalizedMime(file: File): string {
  if (file.type && file.type.toLowerCase() !== "application/octet-stream") return file.type.toLowerCase();
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".md")) return "text/markdown";
  if (lower.endsWith(".txt")) return "text/plain";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  return "application/octet-stream";
}

function bytesToBase64(bytes: Uint8Array): string {
  let result = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    result += String.fromCharCode(...bytes.subarray(index, Math.min(index + chunk, bytes.length)));
  }
  return btoa(result);
}
