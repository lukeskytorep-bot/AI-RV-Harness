import type { ProviderStreamEvent } from "../providers/types";

export interface SessionStreamPreview {
  role: "viewer" | "monitor";
  content: string;
  /** Identifies this physical output invocation, independent of text or phase number. */
  invocationId?: string;
  sessionId?: string;
  phase?: number;
  exchangeNumber?: number;
  source?: string;
  /** Full RCP publishes the exact invocation ID after the durable transcript update. */
  publicationRequired?: boolean;
  logicalStepId?: string;
  attemptId?: string;
}

/** A persisted Monitor intervention can remain visible before its Viewer reply
 * becomes part of the accepted transcript. It is UI state, not new evidence. */
export interface PublishedMonitorInstruction {
  sessionId: string;
  invocationId: string;
  phase: number;
  exchangeNumber: number;
  content: string;
}

const nextStreamInvocationId = () => `stream-${crypto.randomUUID()}`;

export type SessionStreamPreviewHandler = ((event: ProviderStreamEvent) => void) & {
  /** Stop accepting late events while leaving the last preview visible. */
  seal(): string | undefined;
};

export function createSessionStreamPreviewHandler(input: {
  emit?: (preview: SessionStreamPreview | null) => void;
  role: SessionStreamPreview["role"];
  phase?: number;
  exchangeNumber?: number;
  source?: string;
  sessionId?: string;
  publicationRequired?: boolean;
  logicalStepId?: string;
  attemptId?: string;
}): SessionStreamPreviewHandler | undefined {
  const emit = input.emit;
  if (!emit) return undefined;
  let content = "";
  let invocationId = nextStreamInvocationId();
  let sealed = false;
  const handler = (event: ProviderStreamEvent) => {
    if (sealed) return;
    if (event.event === "started") {
      invocationId = nextStreamInvocationId();
      content = "";
      emit(null);
      return;
    }
    if (event.event === "contentDelta") content += event.data.content;
    if (event.event !== "contentDelta") return;
    emit({
      role: input.role,
      content,
      invocationId,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.phase !== undefined ? { phase: input.phase } : {}),
      ...(input.exchangeNumber !== undefined ? { exchangeNumber: input.exchangeNumber } : {}),
      ...(input.source ? { source: input.source } : {}),
      ...(input.publicationRequired ? { publicationRequired: true } : {}),
      ...(input.logicalStepId ? { logicalStepId: input.logicalStepId } : {}),
      ...(input.attemptId ? { attemptId: input.attemptId } : {}),
    });
  };
  return Object.assign(handler, { seal: () => { sealed = true; return content ? invocationId : undefined; } });
}
