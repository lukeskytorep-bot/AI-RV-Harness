import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteWorkspacesConversationsRepository } from "./sqlite/workspacesConversationsRepository";
import { operationForWriteQuery } from "./databaseWriteOperations";
import { expect, it, vi } from "vitest";
import type { ProviderConfig, ProviderModel } from "../providers/types";
import { clearAllConversationContinuationMemoryForTests } from "../chat/continuationMemory";
import { sendChatTurn } from "../chat/engine";
const provider: ProviderConfig = { id: "provider", provider: "openrouter", label: "OR", credentialId: "cred", enabled: true, createdAt: "x", updatedAt: "x" };
const model: ProviderModel = {
  providerConfigId: "provider", provider: "openrouter", modelId: "m", displayName: "M", route: "openrouter:m", recommended: false, rawMetadata: {}, refreshedAt: "x", pricing: {},
  capabilities: { inputModalities: ["text"], outputModalities: ["text"], supportsVision: false, supportsStreaming: true, reasoning: { supported: false, efforts: [], confidence: "unknown" }, temperature: { supported: false, confidence: "unknown" }, supportedParameters: ["max_tokens"], maxOutputTokens: 65536, contextTokens: 131072, source: "provider", capturedAt: "x" },
};
it("requires approval after a rejected Z.AI capture across two physical SQLite reopens", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zai-reopen-"));
  const file = join(dir, "test.db");
  let db = new DatabaseSync(file);
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString();
  const bind = (values: unknown[] = []) => Object.fromEntries(values.map((v,i)=>[ "$"+(i+1), v as SQLInputValue ]));
  function write(query: string, values?: unknown[]) {
    operationForWriteQuery(query);
    return Number(db.prepare(query).run(bind(values)).changes);
  }
  function reopen() {
    db.close();
    db = new DatabaseSync(file);
    db.exec("PRAGMA foreign_keys=ON");
    return new SqliteWorkspacesConversationsRepository({
      now,
      select: async <T>(query: string, values: unknown[] = []) => db.prepare(query).all(bind(values)) as T,
      executeWrite: async (query, values) => ({ rowsAffected: write(query, values) }),
      executeTransaction: async (statements) => {
        db.exec("BEGIN");
        try {
          const result = statements.map(s => write(s.query,s.values));
          db.exec("COMMIT");
          return result;
        } catch (e) { db.exec("ROLLBACK"); throw e; }
      },
    });
  }
  try {
    const root = new URL("../../src-tauri/migrations/",import.meta.url);
    for (const name of readdirSync(root).filter(n=>n.endsWith(".sql")).sort())
      db.exec("BEGIN;"+readFileSync(new URL(name,root),"utf8")+"\nCOMMIT;");
    db.exec("INSERT INTO profiles(id,display_name,created_at,updated_at) VALUES('p','P','t','t'); INSERT INTO workspaces(id,profile_id,name,created_at,updated_at,last_opened_at,kind) VALUES('workspace','p','W','t','t','t','conversation');");
    const repository = reopen();
    const thread = await repository.createChatThread("workspace", "conversation", "Z.AI restart");
    const input = {
      repository, threadId: thread.id, mode: "conversation" as const, language: "en" as const,
      providerConfig: { ...provider, provider: "zai" as const },
      model: { ...model, provider: "zai" as const, modelId: "glm-5.2", route: "zai:glm-5.2" },
      resolveBindingEndpoint: async () => "https://api.z.ai/api/paas/v4",
    };
    const answer = (content: string, reasoningContent: string) => ({
      content, reasoningContent, reasoningSource: "zai_reasoning_content", finishReason: "stop", usage: {},
    });
    await sendChatTurn({ ...input, content: "First", chat: async () => answer("First answer", "first trace") });
    const rejected = await sendChatTurn({
      ...input, content: "Second",
      chat: async () => answer("Second answer", "PRIVATE".repeat(80_000)),
    });
    expect(rejected.assistant.metadata).toEqual({ continuationCaptureInvalid: true });
    expect(await repository.listChatMessageProviderStates(thread.id)).toHaveLength(1);
    expect(JSON.stringify(await repository.listChatMessages(thread.id))).not.toContain("PRIVATE");

    const chat = vi.fn<NonNullable<Parameters<typeof sendChatTurn>[0]["chat"]>>()
      .mockResolvedValue(answer("Third answer", "fresh trace"));
    await expect(sendChatTurn({ ...input, content: "Before restart", chat })).rejects
      .toMatchObject({ name: "ConversationContinuationBreakError", messageId: rejected.assistant.id });
    clearAllConversationContinuationMemoryForTests();
    const reopened = { ...input, repository: reopen() };
    await expect(sendChatTurn({ ...reopened, content: "After restart", chat })).rejects
      .toMatchObject({ name: "ConversationContinuationBreakError", messageId: rejected.assistant.id });
    expect(chat).not.toHaveBeenCalled();

    await sendChatTurn({ ...reopened, content: "Continue", chat, allowTextOnlyContinuation: true });
    expect(chat.mock.calls[0][0].messages.some((message) => message.continuationState)).toBe(false);
    clearAllConversationContinuationMemoryForTests();
    const restarted = { ...input, repository: reopen() };
    expect((await restarted.repository.listChatMessages(thread.id)).find((message) => message.id === rejected.assistant.id))
      .toMatchObject({ content: "Second answer", metadata: {} });
    await sendChatTurn({ ...restarted, content: "Fresh chain", chat });
    expect(chat.mock.calls[1][0].messages.flatMap((message) => message.continuationState ?? []))
      .toEqual([expect.objectContaining({ transport: "zai-direct", reasoningContent: "fresh trace" })]);
  } finally { clearAllConversationContinuationMemoryForTests(); db.close(); rmSync(dir,{recursive:true,force:true,maxRetries:5}); }
}, 60_000);
