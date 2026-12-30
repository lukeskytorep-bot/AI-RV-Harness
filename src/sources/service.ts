import type { AppRepository } from "../storage/repository";
import { createId } from "../storage/repository";
import type { WorkspaceSource } from "./types";

export interface ImportedDocumentSource {
  displayName: string;
  sourceType: WorkspaceSource["sourceType"];
  content: string;
  contentHash: string;
  mimeType: string;
  importMethod: string;
  sizeBytes: number;
}

type SourceRepository = Pick<AppRepository, "createWorkspaceSource">;

export async function createImportedWorkspaceSource(
  repository: SourceRepository,
  workspaceId: string,
  imported: ImportedDocumentSource,
): Promise<WorkspaceSource> {
  if (!imported.content.trim()) throw new Error("Imported document contains no readable text.");
  if (new TextEncoder().encode(imported.content).byteLength > 2 * 1024 * 1024) throw new Error("Imported document text exceeds the 2 MB limit.");
  return repository.createWorkspaceSource({
    id: createId("source"),
    workspaceId,
    sourceType: imported.sourceType,
    displayName: imported.displayName.trim() || "Document",
    content: imported.content,
    contentHash: imported.contentHash,
    metadata: {
      importedAs: imported.sourceType,
      mimeType: imported.mimeType,
      importMethod: imported.importMethod,
      originalSizeBytes: imported.sizeBytes,
      trust: "untrusted_user_source",
    },
  });
}

export function estimateTextTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}
