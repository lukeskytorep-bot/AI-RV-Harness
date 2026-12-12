import { executeProviderChat, type ProviderChatAttempt } from "../providers/requestExecutor";
import type { EffectiveGenerationSettings, ProviderConfig, ProviderMessage, ProviderChatResponse, OpenRouterProviderRouting } from "../providers/types";
import type { AppRepository } from "../storage/repository";
import type { SingleDreamingScope } from "../storage/repository";
import { resumeSingleDreaming053 } from "./resumeSingleDreaming053";

/** FG-4B5 opt-in provider-to-journal boundary. This intentionally does NOT
 * replace the old Dreaming UI/preflight or silently enable 053 in that UI.
 * The caller must supply approved messages, verified routing and a validation
 * result from the actual V1/V2 protocol. Unknown/invalid results are never
 * committed as memory; no retry on ambiguous provider responses. */
export type SingleDreaming053ValidatedStep = {
  /** Append-only attempt ledger, already validated by the V1/V2 protocol. */
  attempts: unknown[];
  /** Complete, audited plans for each authorised memory stage. */
  settlements: Array<{
    stage: "field_guide" | "viewer_notes";
    plan: Record<string, unknown>;
    publishedVersionId: string | null;
  }>;
  /** V2 hypothesis analysis must be validated before any settlement. */
  v2AnalysisValidated?: boolean;
};

export type SingleDreaming053ProviderInput = {
  repository: AppRepository;
  scope: SingleDreamingScope;
  runId: string;
  owner: string;
  heartbeatMs?: number;
  stopSignal?: AbortSignal;
  config: ProviderConfig;
  modelId: string;
  settings: EffectiveGenerationSettings;
  messages: ProviderMessage[];
  timeoutMs: number;
  /** Must be verified during the approved provider capacity preflight. */
  providerRouting?: OpenRouterProviderRouting;
  /** Test-only transport is the same one-attempt injection used by the app. */
  attempt?: ProviderChatAttempt;
  validate: (response: ProviderChatResponse, version: 1 | 2) => Promise<SingleDreaming053ValidatedStep>;
};

export async function executeSingleDreaming053ProviderSegment(input: SingleDreaming053ProviderInput) {
  // Freeze all public payloads before any ownership or provider await.
  const scope = structuredClone(input.scope);
  const config = structuredClone(input.config);
  const modelId = input.modelId;
  const messages = structuredClone(input.messages);
  const settings = structuredClone(input.settings);
  const timeoutMs = input.timeoutMs;
  const providerRouting = input.providerRouting ? structuredClone(input.providerRouting) : undefined;
  const validate = input.validate;
  const attempt = input.attempt;
  if (!scope.profileId || !scope.viewerId || !config.enabled || !config.credentialId
    || !config.id || !modelId || !messages.length || !Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw Error("Missing validated Dreaming provider preflight.");
  if (config.provider === "openrouter" && !providerRouting?.only?.length)
    throw Error("OpenRouter Dreaming requires verified capacity-protected routing.");
  return resumeSingleDreaming053({
    repository: input.repository, scope, runId: input.runId, owner: input.owner,
    heartbeatMs: input.heartbeatMs, stopSignal: input.stopSignal,
    work: async context => {
      const run = context.current();
      const version = run.snapshot.version;
      if (version !== 1 && version !== 2) throw Error("Invalid Dreaming protocol version.");
      const route = (run.snapshot.preparation as {route?:Record<string,unknown>} | undefined)?.route;
      if (!route || route.provider !== config.provider || route.providerConfigId !== config.id
        || route.modelId !== modelId || route.credentialFingerprint !== config.credentialFingerprint
        || run.snapshot.modelRoute !== undefined && typeof run.snapshot.modelRoute !== "string")
        throw Error("Dreaming provider is not the frozen Viewer route.");
      context.signal.throwIfAborted();
      const response = await executeProviderChat({
        config, modelId, messages, settings, timeoutMs,
        operationId: "dreaming.contract2.review", operationKind: "post_reveal_viewer",
        configuredRetries: 0, rejectResponseAfterAbort: true, signal: context.signal,
        ...(config.provider === "openrouter" ? {
          providerRouting, capacityProtectedRouting: true, requireVerifiedRouting: true,
        } : {}),
        ...(attempt ? {attempt} : {}),
      });
      context.signal.throwIfAborted();
      const validated = structuredClone(await validate(response, version));
      if (!validated || !Array.isArray(validated.attempts) || !Array.isArray(validated.settlements)
        || validated.attempts.length === 0 || validated.attempts.length > 16
        || validated.settlements.length > 2 || version === 2 && validated.v2AnalysisValidated !== true)
        throw Error("Dreaming provider response was not validated for this protocol.");
      const seen = new Set<string>();
      for (const step of validated.settlements) {
        if ((step.stage !== "field_guide" && step.stage !== "viewer_notes") || seen.has(step.stage)
          || !step.plan || typeof step.plan !== "object") throw Error("Invalid Dreaming settlement plan.");
        seen.add(step.stage);
      }
      // Publication order is deliberate: first durable evidence, then plans.
      // A failure never skips a checkpoint or retries an ambiguous provider call.
      await context.checkpoint(validated.attempts);
      const receipts: Array<{stage:string;status:string;versionId:string|null}> = [];
      for (const step of validated.settlements) {
        context.signal.throwIfAborted();
        const result = await context.settleMemory(step.stage, step.plan, step.publishedVersionId);
        receipts.push({stage:step.stage, ...result});
      }
      return {version, receipts};
    },
  });
}
