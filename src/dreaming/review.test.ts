import { describe, expect, it, vi } from "vitest";
import { fieldPerceptionLexicon } from "../aiCenter/fieldLexicon";
import type { AiIdentity } from "../aiCenter/types";
import { sha256Text } from "../application/sha256";
import { streamingTransportMode } from "../providers/capacityPreflight";
import { discoverOpenRouterModelEndpoints } from "../providers/native";
import { resolveGenerationSettings } from "../providers/capabilities";
import { resolveProviderTimeoutPolicy } from "../providers/streamingPolicy";
import type { ProviderChatAttempt } from "../providers/requestExecutor";
import type { ProviderConfig, ProviderModel } from "../providers/types";
import { DreamingRuns } from "../storage/dreamingRuns";
import type { AppRepository } from "../storage/repository";
import { indexDreamingLexicon, readDreamingLexicon } from "./lexicon";
import { buildDreamingReviewMessages, dreamingReviewProgress, nextDreamingReviewTurn, parseDreamingReviewReply } from "./review";
import { executeDreamingReview } from "./reviewExecution";
import { approveDreamingRetry, inspectDreamingRun } from "./history";
import type { DreamingRun, DreamingSnapshot } from "./run";
import { classifyDreamingSourceHistory } from "./sourceHistory";
import { buildDreamingMemoryMessages, dreamingMemoryRejectionDetail, validateDreamingMemoryReply } from "./memoryProposals";
import { decodeDreamingJson } from "./responseJson";

const scope = { profileId: "profile", viewerId: "viewer" };
const defaultConfig = {
  id: "provider", provider: "openai", credentialId: "credential", credentialFingerprint: "fingerprint", enabled: true,
} as ProviderConfig;
const defaultIdentity = {
  id: "viewer", profileId: "profile", role: "viewer", routeStatus: "available", provider: defaultConfig.provider,
  providerConfigId: defaultConfig.id, credentialFingerprint: defaultConfig.credentialFingerprint, modelId: "model", modelRoute: "openai:model",
} as AiIdentity;

vi.mock("../providers/native", async importOriginal => ({
  ...await importOriginal<typeof import("../providers/native")>(),
  discoverOpenRouterModelEndpoints: vi.fn(),
}));

async function fixture({ temperature, notebook = false, mode = "concepts", batches = [["s1"]], provider = "openai" }: {
  temperature?: number; notebook?: boolean; mode?: "full" | "concepts"; batches?: string[][]; provider?: "openai" | "openrouter";
} = {}) {
  const config = { ...defaultConfig, provider };
  const identity = { ...defaultIdentity, provider, modelRoute: `${provider}:model` };
  const capabilities: ProviderModel["capabilities"] = {
    source: "provider", contextTokens: 200_000, maxOutputTokens: 60_000, inputModalities: ["text"],
    outputModalities: ["text"], supportsVision: false, supportsStreaming: false,
    reasoning: { supported: false, efforts: [], confidence: "unknown" }, temperature: { supported: temperature !== undefined, confidence: "unknown" },
    supportedParameters: ["max_tokens"], capturedAt: "t",
  };
  const model = { provider: config.provider, providerConfigId: config.id, modelId: identity.modelId, route: identity.modelRoute,
    capabilities } as ProviderModel;
  const guide = { versionId: null, content: "exact field guide", sha256: await sha256Text("exact field guide"), capacityTokens: 2048 } as const;
  const notes = { versionId: null, content: "exact notes", sha256: await sha256Text("exact notes"), capacityTokens: 1024 } as const;
  const snapshot: DreamingSnapshot = {
    version: 1, language: "en", modelRoute: model.route, fieldGuideVersionId: null, viewerNotesVersionId: null,
    sources: await Promise.all(batches.flat().map(async sessionId => ({ sessionId, eventId: `${sessionId}-event`, text: `review of ${sessionId}`,
      sha256: await sha256Text(`review of ${sessionId}`) }))),
    preparation: {
      version: 1, route: { provider: config.provider, providerConfigId: config.id, modelId: model.modelId, credentialId: config.credentialId,
        credentialFingerprint: "fingerprint", normalizedBaseUrl: null, capabilities: structuredClone(capabilities), streamingMode: streamingTransportMode(config, model.modelId),
        customOutputTokenField: null },
      memory: { fieldGuide: guide, viewerNotes: notes },
      lexicon: { ...fieldPerceptionLexicon("en"), mode },
      resources: { reviewProtocol: 1, lexiconIndexVersion: 1, timeoutMs: 120_000, fullSessionRead: false,
        maxReviewTurns: 4, maxDispatches: 12, maxReviewResultTokens: 2048, slotsPerOperation: 2, sourceBatches: batches,
        controllerInstruction: "Review → Field Guide → Viewer Notes. Review budgets 32768/49152.",
        budgets: ([0, 1] as const).map(slot => {
          const maxOutputTokens = slot === 0 ? 32768 : 49152;
          return { operation: "review", slot, requestedOutputTokens: maxOutputTokens, effectiveOutputTokens: maxOutputTokens,
            inputTokens: 100_000, requiredContext: 150_000, verified: true, settings: resolveGenerationSettings(capabilities, { maxOutputTokens, temperature }),
            timeout: resolveProviderTimeoutPolicy("analytical", 120_000), ...(provider === "openrouter" ? { routing: { only: ["frozen"] } } : {}) };
        }),
      },
    },
  };
  if (notebook) {
    snapshot.preparation!.notebook = { capacity: 512, content: "", revision: 0 };
    Object.assign(snapshot.preparation!.resources, { maxDispatches: 13, promptVersion: 2 });
  }
  let saved: DreamingRun;
  const store = new DreamingRuns({
    get: async () => structuredClone(saved), listIds: async () => [saved.id],
    insert: async run => { saved = structuredClone(run); return true; },
    replace: async (run, revision) => {
      if (saved.revision !== revision) return false;
      saved = structuredClone(run);
      return true;
    },
  });
  const repository = {
    dreaming: store,
    listProfiles: async () => [{ id: scope.profileId }],
    listProviderConfigs: async () => [config],
    listProviderModels: async () => [model],
    listAiIdentities: async () => [identity],
  } as unknown as AppRepository;
  await store.create(scope, "run", snapshot);
  return { repository, store, model, snapshot, load: async () => (await store.get(scope, "run"))!,
    review: (attempt: ProviderChatAttempt, signal?: AbortSignal) =>
      executeDreamingReview({ repository, scope, runId: "run", attempt, signal }) };
}

const read = (...ids: string[]) => JSON.stringify({ version: 1, action: "READ", ids });
const done = (...sourceIds: string[]) => JSON.stringify({ version: 1, action: "DONE", summary: "A cautious hypothesis.", sourceIds });
const fenced = (json: string, label = "json") => "```" + label + "\r\n" + json + "\r\n```";
const response = (content: string, finishReason = "stop") => ({
  content, finishReason, usage: {}, responseEvidence: { version: 1 as const, transportOutcome: "response_finished" as const, boundary: "body_read" as const },
});

describe("DREAM-3 review", () => {
  it("accepts exactly one raw or fenced object and preserves JSON string whitespace", () => {
    const value = { document: "  first\n```json\n{}\n```\nlast  " };
    const json = JSON.stringify(value);
    for (const text of [json, fenced(json), fenced(json, ""), fenced(json, "JSON")]) {
      expect(decodeDreamingJson(" \n" + text + "\n ")).toEqual({ value, json });
    }
    for (const text of [
      "Here is the result: " + json, json + "\nThank you", json + json, fenced(json) + "\n" + fenced(json),
      fenced(json, "yaml"), fenced(json.slice(0, -1)), fenced(json + "\n{}"), "[]", "null",
    ]) expect(() => decodeDreamingJson(text)).toThrow();
  });

  it.each([["field_guide", "fieldGuide"], ["viewer_notes", "notes"]] as const)("validates fenced %s decisions and citations", async (stage, field) => {
    const run = await (await fixture()).load();
    const proposal = { decision: "UPDATE", [field]: "  document\n", sourceIds: ["s1"], changeSummary: "reason" };
    expect(validateDreamingMemoryReply(run, stage, fenced(JSON.stringify(proposal)), ["s1"])).toEqual({ kind: "accepted" });
    expect(validateDreamingMemoryReply(run, stage, fenced(JSON.stringify({
      ...proposal, decision: "NO_CHANGE", [field]: null, sourceIds: [],
    })), ["s1"])).toEqual({ kind: "accepted" });
    for (const sourceIds of [["foreign"], ["s1", "s1"]]) {
      expect(validateDreamingMemoryReply(run, stage, fenced(JSON.stringify({ ...proposal, sourceIds })), ["s1"]))
        .toEqual({ kind: "rejected", reason: "invalid_schema" });
    }
  });

  it.each([["field_guide", "fieldGuide"], ["viewer_notes", "notes"]] as const)("reports exact %s schema errors and never accepts a summary instead of the misplaced document", async (stage, field) => {
    const run = await (await fixture()).load();
    const document = "Keep a useful earlier rule.\nCheck contrary evidence before labeling.";
    const proposal = { decision: "UPDATE", [field]: "Updated guidance.", changeSummary: "Reason for change.", sourceIds: ["s1"] };
    const raw = fenced(JSON.stringify({ ...proposal, content: document }));
    expect(validateDreamingMemoryReply(run, stage, raw, ["s1"])).toEqual({ kind: "rejected", reason: "invalid_schema" });
    const outcome = { kind: "response_received", receipt: { text: raw, contractSha256: "a".repeat(64) }, validation: { kind: "rejected", reason: "invalid_schema" } } as const;
    run.attempts.push({ operation: stage, turn: 0, slot: 0, ownerEpoch: 1, outcome });
    const review = { state: "done" as const, turn: 0, slot: 0 as const, batch: 0, summaries: [], reads: [], suppliedSessions: new Set(["s1"]), result: { summary: "Review", sourceIds: ["s1"] } };
    const prompt = buildDreamingMemoryMessages(run, stage, { ...review, summaries: [], reads: [] }, undefined, outcome)[1].content;
    expect(prompt).toContain('Unexpected fields:');
    expect(prompt).toContain(`Copy the exact "content" value to "${field}"`);
    expect(prompt).toContain(raw);
    expect(validateDreamingMemoryReply(run, stage, JSON.stringify(proposal), ["s1"])).toEqual({ kind: "rejected", reason: "invalid_schema" });
    expect(validateDreamingMemoryReply(run, stage, JSON.stringify({ ...proposal, [field]: document }), ["s1"])).toEqual({ kind: "accepted" });
    expect(validateDreamingMemoryReply(run, stage, JSON.stringify({ ...proposal, [field]: document + " changed" }), ["s1"])).toEqual({ kind: "rejected", reason: "invalid_schema" });
    expect(dreamingMemoryRejectionDetail(run, stage, JSON.stringify({ decision: "UPDATE", sourceIds: ["foreign", "foreign"] }), ["s1"])).toMatch(/Missing required fields:.*unreviewed entries.*duplicates/);
  });

  it.each([["field_guide", "fieldGuide"], ["viewer_notes", "notes"]] as const)("explains %s capacity rejection with exact size and preserves the complete proposed text", async (stage, field) => {
    const run = await (await fixture()).load();
    const document = "Long proposed text. ".repeat(450);
    const raw = JSON.stringify({ decision: "UPDATE", [field]: document, changeSummary: "Reason", sourceIds: ["s1"] });
    const validation = validateDreamingMemoryReply(run, stage, raw, ["s1"]);
    expect(validation).toEqual({ kind: "rejected", reason: "capacity" });
    const outcome = { kind: "response_received", receipt: { text: raw, contractSha256: "b".repeat(64) }, validation } as const;
    const prompt = buildDreamingMemoryMessages(run, stage, { state: "done", turn: 0, slot: 0, batch: 0, summaries: [], reads: [], suppliedSessions: new Set(["s1"]), result: { summary: "Review", sourceIds: ["s1"] } }, undefined, outcome)[1].content;
    expect(prompt).toContain(document);
    expect(prompt).toContain("Overage:");
    expect(prompt).toContain("estimated tokens");
    expect(prompt).toContain("Exact reason the previous reply was rejected");
  });

  it("reports invalid JSON after two attempts and preserves the rejected history on reopening", async () => {
    const harness = await fixture();
    const chat = vi.fn<ProviderChatAttempt>().mockResolvedValue(response(fenced(done("s1")) + "\nText"));
    expect(await harness.review(chat)).toMatchObject({ state: "failed", failureReason: "invalid_json", turn: 0, slot: 1 });
    const retry = chat.mock.calls[1][0].messages[1].content;
    expect(retry).toContain("The reply was not a valid single JSON object.");
    expect(retry).toContain("without Markdown fences");
    expect(await harness.review(chat)).toMatchObject({ state: "failed", failureReason: "invalid_json", slot: 1 });
    expect(chat).toHaveBeenCalledTimes(2);
  });

  it("rejects duplicated source identifiers even inside an otherwise valid fence", async () => {
    const { load } = await fixture({ batches: [["s1", "s2"]] });
    const context = nextDreamingReviewTurn(await load(), { batch: 0, turn: 0 });
    expect(() => parseDreamingReviewReply(fenced(done("s1", "s1")), context)).toThrow(/source contract/);
    expect(() => parseDreamingReviewReply(fenced(read("lex-1", "lex-1")), context)).toThrow(/source contract/);
  });

  it.each(["en", "pl"] as const)("indexes exactly the canonical %s text and can read each fragment within one result", language => {
    const resource = fieldPerceptionLexicon(language);
    const index = indexDreamingLexicon({ ...resource, mode: "concepts" }, language);
    expect(index.length).toBeGreaterThan(15);
    expect(index.map(item => item.text).join("")).toBe(resource.content);
    for (const fragment of index) {
      expect(readDreamingLexicon(index, [fragment.id], new Set())).toEqual([{ id: fragment.id, status: "read" }]);
    }
    const known = new Set([index[0].id]);
    expect(readDreamingLexicon(index, [index[0].id, "invalid"], known)).toEqual([
      { id: index[0].id, status: "already_read" }, { id: "invalid", status: "unknown_id" },
    ]);
  });

  it("uses a single full dictionary or only explicitly read concepts", async () => {
    const full = await fixture({ mode: "full" });
    const direct = vi.fn<ProviderChatAttempt>().mockResolvedValue(response(fenced(done("s1"))));
    expect((await full.review(direct)).state).toBe("done");
    const payload = direct.mock.calls[0][0].messages[1].content;
    const parsed = JSON.parse(payload.split("INPUT DATA (JSON):\n")[1]);
    expect(parsed.lexicon).toBe(full.snapshot.preparation?.lexicon.content);
    expect(parsed.lexiconCatalog).toBeUndefined();

    const concepts = await fixture();
    const chat = vi.fn<ProviderChatAttempt>().mockResolvedValueOnce(response(fenced(read("lex-1", "unknown"), "")))
      .mockResolvedValueOnce(response(read("lex-1"))).mockResolvedValueOnce(response(done("s1")));
    const out = await concepts.review(chat);
    expect(out).toMatchObject({ state: "done", turn: 3, reads: [{ noProgress: false }, { noProgress: true }] });
    const inputData = (index: number) => JSON.parse(chat.mock.calls[index][0].messages[1].content.split("INPUT DATA (JSON):\n")[1]);
    expect(inputData(0).lexiconFragments).toEqual([]);
    expect(inputData(2).lexiconFragments).toHaveLength(1);
    expect(inputData(2).readResults[0].results).toContainEqual({ id: "unknown", status: "unknown_id" });
    expect(chat).toHaveBeenCalledTimes(3);
    await concepts.review(chat);
    expect(chat).toHaveBeenCalledTimes(3);
  });

  it("covers three distinct batches and synthesizes without resending the full sources", async () => {
    const harness = await fixture({ batches: [["s1"], ["s2"], ["s3"]] });
    const chat = vi.fn<ProviderChatAttempt>()
      .mockResolvedValueOnce(response(done("s1"))).mockResolvedValueOnce(response(done("s2")))
      .mockResolvedValueOnce(response(done("s3"))).mockResolvedValueOnce(response(done("s1", "s2", "s3")));
    const out = await harness.review(chat);
    expect(out).toMatchObject({ state: "done", turn: 4, result: { sourceIds: ["s1", "s2", "s3"] } });
    const inputData = chat.mock.calls.map(([request]) => JSON.parse(request.messages[1].content.split("INPUT DATA (JSON):\n")[1]));
    expect(inputData.map(data => data.postReveal.map((item: { sessionId: string }) => item.sessionId))).toEqual([["s1"], ["s2"], ["s3"], []]);
    expect(inputData[3].batchResults).toHaveLength(3);
    expect(chat.mock.calls[3][0].messages[1].content).toContain("DONE is required this turn");
  });

  it("rejects foreign citations and shares exactly two slots across JSON repair and output-limit failure", async () => {
    const harness = await fixture();
    const chat = vi.fn<ProviderChatAttempt>().mockResolvedValueOnce(response(fenced(done("different"))))
      .mockResolvedValueOnce(response(fenced(done("s1")), "length"));
    expect((await harness.review(chat)).state).toBe("failed");
    expect(chat.mock.calls.map(([request]) => request.settings.effective.maxOutputTokens)).toEqual([32768, 49152]);
    expect((await harness.load()).attempts).toMatchObject([
      { slot: 0, outcome: { kind: "response_received", validation: { kind: "rejected" } } },
      { slot: 1, outcome: { kind: "failed", reason: "output_limit" } },
    ]);
  });

  it("keeps failed response counters and delivery evidence even without a DONE", async () => {
    const harness = await fixture();
    const chat = vi.fn<ProviderChatAttempt>()
      .mockResolvedValueOnce({ ...response("partial", "length"), providerRequestId: "first", usage: { inputTokens: 1234, outputTokens: 32768 } })
      .mockResolvedValueOnce({ ...response("partial", "length"), providerRequestId: "second", usage: { outputTokens: 49152 } });
    expect((await harness.review(chat)).state).toBe("failed");
    const run = await harness.load();
    expect(run.attempts[0].outcome).toMatchObject({
      kind: "failed", reason: "output_limit", evidence: { providerRequestId: "first", usage: { inputTokens: 1234, outputTokens: 32768 } },
    });
    const second = run.attempts[1].outcome;
    expect(second).toMatchObject({ kind: "failed", evidence: { providerRequestId: "second", usage: { outputTokens: 49152 } } });
    if (second?.kind === "failed") expect(second.evidence?.usage?.inputTokens).toBeUndefined();
    await expect(classifyDreamingSourceHistory(run.snapshot.sources, [run])).resolves.toEqual({ "s1-event": "repeated" });
  });

  it("resumes a stored receipt with no second call and proves history through saved receipts", async () => {
    const harness = await fixture();
    const lease = await harness.store.claim(scope, "run", "original");
    const key = { operation: "review", turn: 0, slot: 0 } as const;
    await harness.store.reserve(scope, "run", lease, key, "a".repeat(64));
    const raw = fenced(done("s1"));
    await harness.store.recordResponse(scope, "run", lease, key, { text: raw, contractSha256: "a".repeat(64) });
    await harness.store.stop(scope, "run", lease);
    const chat = vi.fn<ProviderChatAttempt>();
    expect((await harness.review(chat)).state).toBe("done");
    expect(chat).not.toHaveBeenCalled();
    const previous = await harness.load();
    expect(previous.attempts[0].outcome).toMatchObject({ receipt: { text: raw }, validation: { kind: "accepted" } });
    const [old] = previous.snapshot.sources;
    await expect(classifyDreamingSourceHistory([old, { ...old, eventId: "different" }], [previous]))
      .resolves.toEqual({ "s1-event": "repeated", different: "new" });
    await expect(classifyDreamingSourceHistory([{ ...old, text: "new revision", sha256: await sha256Text("new revision") }], [previous]))
      .resolves.toEqual({ "s1-event": "changed" });
  });

  it("preserves frozen temperature through resume and retry after metadata loss", async () => {
    const harness = await fixture({ temperature: 0.42 });
    const lease = await harness.store.claim(scope, "run", "first-owner");
    await harness.store.stop(scope, "run", lease);
    harness.model.capabilities.temperature = { supported: false, confidence: "unknown" };
    const chat = vi.fn<ProviderChatAttempt>().mockResolvedValueOnce(response("invalid"))
      .mockResolvedValueOnce(response(done("s1")));
    expect((await harness.review(chat)).state).toBe("done");
    expect(chat.mock.calls.map(([r]) => r.settings.effective.temperature)).toEqual([0.42, 0.42]);
    expect(chat.mock.calls.map(([r]) => r.dreamingStage)).toEqual(["review", "review"]);
  });

  it("keeps lease protection but sends despite context drift", async () => {
    const harness = await fixture();
    const chat = vi.fn<ProviderChatAttempt>().mockResolvedValue(response(done("s1")));
    harness.model.capabilities.contextTokens = 33_000;
    harness.model.capabilities.maxOutputTokens = 1024;
    const lease = await harness.store.claim(scope, "run", "other-owner");
    await expect(harness.review(chat)).rejects.toThrow("unavailable");
    expect((await harness.load()).attempts).toHaveLength(0);
    expect(chat).not.toHaveBeenCalled();
    await harness.store.stop(scope, "run", lease);
    expect((await harness.review(chat)).state).toBe("done");
    expect(chat.mock.calls[0][0].settings.effective.maxOutputTokens).toBe(32768);
  });

  it("does not reserve generation in Browser without a transport", async () => {
    const harness = await fixture();
    await expect(executeDreamingReview({ repository: harness.repository, scope, runId: "run" }))
      .rejects.toThrow("requires the desktop app");
    expect((await harness.load()).attempts).toHaveLength(0);
  });

  it("resumes with the frozen OpenRouter restriction even without metadata", async () => {
    const harness = await fixture({ provider: "openrouter" });
    const discovery = vi.mocked(discoverOpenRouterModelEndpoints);
    discovery.mockClear().mockRejectedValue(new Error("offline"));
    const transport = vi.fn<ProviderChatAttempt>().mockResolvedValue(response(done("s1")));
    expect((await harness.review(transport)).state).toBe("done");
    expect(discovery).not.toHaveBeenCalled();
    expect(transport.mock.calls[0][0].providerRouting?.only).toEqual(["frozen"]);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("reports the rejected step and HTTP status without copying private provider text", async () => {
    const harness = await fixture({ provider: "openrouter" });
    const onProviderFailure = vi.fn();
    const attempt = vi.fn<ProviderChatAttempt>().mockRejectedValue({
      code: "http_status", phase: "reading_body", httpStatus: 400, message: "maximum context PRIVATE-PROMPT",
    });
    await executeDreamingReview({ repository: harness.repository, scope, runId: "run", attempt, onProviderFailure });
    expect(onProviderFailure).toHaveBeenCalledWith(expect.stringContaining("review #1 · HTTP 400 · Context limit exceeded"));
    expect(JSON.stringify(onProviderFailure.mock.calls)).not.toContain("PRIVATE-PROMPT");
  });

  it("STOP releases a run with uncertain dispatch without automatic repeat", async () => {
    const harness = await fixture();
    const controller = new AbortController();
    const chat = vi.fn<ProviderChatAttempt>().mockImplementation(async () => {
      controller.abort();
      throw controller.signal.reason;
    });
    await expect(harness.review(chat, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    const reopened = await harness.load();
    expect(reopened.phase).toBe("paused");
    expect(dreamingReviewProgress(reopened).state).toBe("uncertain");
    await expect(harness.review(chat)).resolves.toMatchObject({ state: "uncertain" });
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it("durably authorizes only the remaining slot by explicit action and does not dispatch until Resume", async () => {
    const harness = await fixture();
    const unknown = vi.fn<ProviderChatAttempt>().mockRejectedValue(new Error("Connection closed"));
    await expect(harness.review(unknown)).resolves.toMatchObject({ state: "uncertain" });
    const input = { repository: harness.repository, scope, runId: "run" };
    const before = await inspectDreamingRun(input, await harness.load());
    expect(before).toMatchObject({ state: "uncertain", retry: { operation: "review", turn: 0, slot: 0 } });
    await approveDreamingRetry(input, before.retry!, "Verified provider history");
    const approved = await harness.load();
    expect(approved.attempts).toHaveLength(1);
    expect(approved.attempts[0].outcome).toMatchObject({
      kind: "resolved_unknown", decision: { prior: "dispatch_unknown", reason: "Verified provider history" },
    });
    expect(unknown).toHaveBeenCalledTimes(1);
    await expect(approveDreamingRetry(input, before.retry!, "Duplicate approval")).rejects.toThrow("attempt changed");
    await expect(harness.review(unknown)).resolves.toMatchObject({ state: "uncertain" });
    const exhausted = await inspectDreamingRun(input, await harness.load());
    expect(exhausted.state).toBe("uncertain");
    expect(exhausted.retry).toBeUndefined();
    await expect(harness.review(unknown)).resolves.toMatchObject({ state: "uncertain" });
    expect(unknown).toHaveBeenCalledTimes(2);
  });

  it("requires DONE on the final turn and stops after four attempts to progress", async () => {
    const harness = await fixture();
    const chat = vi.fn<ProviderChatAttempt>().mockResolvedValue(response(read("lex-1")));
    const progress = await harness.review(chat);
    expect(progress.state).toBe("failed");
    expect(progress.reads.map(item => item.noProgress)).toEqual([false, true, true]);
    expect(chat).toHaveBeenCalledTimes(5);
    expect(buildDreamingReviewMessages(await harness.load(), progress)[1].content).toContain("DONE is required");
  });
});

describe.each(["pl", "en"] as const)("standard Dreaming messages in %s", language => {
  const pl = language === "pl";
  async function current(batches = [["s1"]]) {
    const run = await (await fixture({ mode: "full", batches })).load();
    run.snapshot.language = language;
    const prep = run.snapshot.preparation!;
    prep.resources.promptVersion = 2;
    prep.lexicon.content = "LEXICON_SENTINEL";
    prep.memory.fieldGuide.content = "";
    return run;
  }

  it("isolates notebook data across both document attempts and repairs 514/512 and 521/512", async () => {
    const run = await current();
    const prep = run.snapshot.preparation!;
    prep.resources.maxDispatches = 13;
    prep.notebook = { content: "PRIVATE_SENTINEL", revision: 1, capacity: 512 };
    const review = dreamingReviewProgress(run);
    const messages = buildDreamingReviewMessages(run, review);
    expect(messages[1].content).toContain("PRIVATE_SENTINEL");
    expect(messages[1].content).toContain("350");
    review.result = { summary: "shared", sourceIds: ["s1"] };
    review.state = "done";
    const guide = { status: "updated" as const, content: "Saved guide", versionId: "id", sha256: "a".repeat(64) };
    for (const stage of ["field_guide", "viewer_notes"] as const) {
      const fg = stage === "field_guide";
      const field = fg ? "fieldGuide" : "notes";
      const size = fg ? 514 : 521;
      prep.memory[fg ? "fieldGuide" : "viewerNotes"].capacityTokens = 512;
      const proposal = (content: string) => JSON.stringify({ decision: "UPDATE", [field]: content, changeSummary: "reason", sourceIds: ["s1"] });
      const text = proposal("x".repeat(Math.floor(size * 3.5 / 1.15)));
      const validation = validateDreamingMemoryReply(run, stage, text, ["s1"]);
      expect(validation).toEqual({ kind: "rejected", reason: "capacity" });
      const rejected = { kind: "response_received", receipt: { text, contractSha256: "a".repeat(64) }, validation } as const;
      for (const previous of [undefined, rejected]) {
        const payload = JSON.stringify(buildDreamingMemoryMessages(run, stage, review, fg ? undefined : guide, previous));
        expect(payload).not.toContain("PRIVATE_SENTINEL");
        expect(payload.includes("LEXICON_SENTINEL")).toBe(fg);
        if (previous) expect(payload).toContain(String(size));
      }
      expect(validateDreamingMemoryReply(run, stage, proposal("Keep this observation."), ["s1"])).toEqual({ kind: "accepted" });
    }
  });

  it("uses the full Lexicon, personal reflection and the four-field DONE contract", async () => {
    const run = await current();
    const [system, user] = buildDreamingReviewMessages(run, dreamingReviewProgress(run));
    expect(system.content).toContain(pl ? "odróżniaj obserwacje" : "distinguish observations");
    expect(user.content).toContain(pl ? "Co udało Ci się rozpoznać" : "What did you recognize particularly well");
    expect(user.content).toContain(pl ? "Zachęcam Cię do aktywnego" : "use the Lexicon actively");
    expect(user.content).toContain("LEXICON_SENTINEL");
    expect(user.content).toContain("2048");
    expect(user.content).not.toMatch(/Review budgets|hypotheses|READ|lexiconCatalog|requestedOutputTokens/);
  });

  it("distinguishes partial evidence from combined summaries", async () => {
    const run = await current([["s1"], ["s2"]]);
    const progress = dreamingReviewProgress(run);
    const batch = buildDreamingReviewMessages(run, progress)[1].content;
    expect(batch).toContain(pl ? "tylko tę partię" : "only this batch");
    expect(batch).not.toContain(pl ? "Na zakończenie" : "Finish by summarizing");
    progress.batch = progress.turn = 2;
    progress.summaries = ["s1", "s2"].map(id => ({ summary: "batch " + id, sourceIds: [id] }));
    const [system, synthesis] = buildDreamingReviewMessages(run, progress);
    expect(system.content).toContain(pl ? "podsumowań wypowiedzi" : "summaries of post-Reveal responses");
    expect(synthesis.content).toContain(pl ? "jeden wspólny przegląd" : "one combined review");
    expect(synthesis.content).toContain('"postReveal":[]');
    expect(synthesis.content).toContain("batch s2");
    expect(synthesis.content).not.toContain("review of s1");
  });

  it("separates the empty guide, the settled guide and personal notes, including capacity repair", async () => {
    const run = await current();
    const review = dreamingReviewProgress(run);
    const result = { summary: "approved", sourceIds: ["s1"], hypotheses: "PRIVATE_SENTINEL" };
    review.result = result;
    review.state = "done";
    const guide = { status: "updated" as const, content: "SETTLED_SENTINEL", versionId: "fg", sha256: "a".repeat(64) };
    const fg = buildDreamingMemoryMessages(run, "field_guide", review)[1].content;
    expect(fg).toContain(pl ? "Twój Field Guide jest jeszcze pusty" : "Field Guide is still empty");
    expect(fg).toContain("LEXICON_SENTINEL");
    expect(fg).not.toMatch(/PRIVATE_SENTINEL|Review budgets/);
    const raw = JSON.stringify({ decision: "UPDATE", notes: "long ".repeat(1200), changeSummary: "reason", sourceIds: ["s1"] });
    const validation = validateDreamingMemoryReply(run, "viewer_notes", raw, ["s1"]);
    expect(validation).toEqual({ kind: "rejected", reason: "capacity" });
    const rejected = { kind: "response_received", receipt: { text: raw, contractSha256: "a".repeat(64) }, validation } as const;
    for (const previous of [undefined, rejected]) {
      const vn = buildDreamingMemoryMessages(run, "viewer_notes", review, guide, previous)[1].content;
      expect(vn).toContain(pl ? "uniknąć niepotrzebnego powtarzania" : "avoid unnecessary repetition");
      expect(vn).toContain("SETTLED_SENTINEL");
      expect(vn).toContain("1024");
      expect(vn).not.toMatch(/PRIVATE_SENTINEL|LEXICON_SENTINEL|Lexicon|słownik|Review budgets|\{limit\}|\{język\}/i);
    }
  });
});


describe("Final notebook acceptance", () => {
  const oversized = JSON.stringify({ ...JSON.parse(done("s1")), hypotheses: "x".repeat(1600) });
  it("allows JSON recovery before the sole independent correction", async () => {
    const h = await fixture({ notebook: true, mode: "full" });
    const chat = vi.fn<ProviderChatAttempt>().mockResolvedValueOnce(response("{"))
      .mockResolvedValueOnce(response(oversized)).mockResolvedValueOnce(response("{"));
    expect((await h.review(chat)).state).toBe("done");
    const run = await h.load();
    expect(run.notebookResult?.status).toBe("repair_failed");
    expect(run.attempts.map(a => [a.operation, a.slot])).toEqual([["review", 0], ["review", 1], ["hypotheses_repair", 0]]);
  });

  it("resolves uncertain correction without a second dispatch", async () => {
    const h = await fixture({ notebook: true, mode: "full" });
    const stop = new AbortController();
    const chat = vi.fn<ProviderChatAttempt>().mockResolvedValueOnce(response(oversized)).mockImplementationOnce(async () => {
      stop.abort();
      throw stop.signal.reason;
    });
    await expect(h.review(chat, stop.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect((await h.review(chat)).state).toBe("uncertain");
    const input = { repository: h.repository, scope, runId: "run" };
    const info = await inspectDreamingRun(input, await h.load());
    await approveDreamingRetry(input, info.retry!, "Continue without correction");
    expect((await h.review(chat)).state).toBe("done");
    expect(chat).toHaveBeenCalledTimes(2);
    expect((await h.load()).notebookResult?.status).toBe("repair_failed");
  });
});
