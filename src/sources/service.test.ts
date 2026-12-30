import { expect, it, vi } from "vitest";
import { createImportedWorkspaceSource, type ImportedDocumentSource } from "./service";
import type { CreateWorkspaceSourceInput } from "./types";

function fixture() {
  const createWorkspaceSource = vi.fn(async (input: CreateWorkspaceSourceInput) => ({
    ...input, metadata: input.metadata ?? {}, createdAt: "now",
  }));
  return { createWorkspaceSource };
}

const sample: ImportedDocumentSource = {
  sourceType: "markdown", content: "  # Źródło\n\nTreść\n", contentHash: "a".repeat(64),
  displayName: "  źródło.md  ", mimeType: "text/markdown", importMethod: "utf8-text", sizeBytes: 32,
};

it("keeps native text, hash and provenance together without re-normalizing", async () => {
  const repo = fixture();
  const result = await createImportedWorkspaceSource(repo, "workspace", sample);
  expect(result).toMatchObject({
    workspaceId: "workspace", sourceType: "markdown", displayName: "źródło.md",
    content: sample.content, contentHash: sample.contentHash,
    metadata: { importedAs: "markdown", mimeType: "text/markdown", importMethod: "utf8-text",
      originalSizeBytes: 32, trust: "untrusted_user_source" },
  });
});

it("checks extracted UTF-8 bytes separately from original file size", async () => {
  const repo = fixture();
  const content = "ą".repeat(1024 * 1024);
  await createImportedWorkspaceSource(repo, "w", { ...sample, content, sizeBytes: 5 * 1024 * 1024 });
  await expect(createImportedWorkspaceSource(repo, "w", { ...sample, content: content + "a" })).rejects.toThrow("2 MB");
  expect(repo.createWorkspaceSource).toHaveBeenCalledTimes(1);
});

it("rejects documents with no readable content before writing", async () => {
  const repo = fixture();
  await expect(createImportedWorkspaceSource(repo, "w", { ...sample, content: "\uFEFF \n" })).rejects.toThrow("no readable text");
  expect(repo.createWorkspaceSource).not.toHaveBeenCalled();
});
