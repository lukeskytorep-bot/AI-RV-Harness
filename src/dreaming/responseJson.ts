import type { DreamingAttemptOutcome, DreamingResponseValidation } from "./run";

export function decodeDreamingJson(text: string) {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
  const json = fenced?.[1] ?? trimmed;
  const value: unknown = JSON.parse(json);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Dreaming requires a single JSON object.");
  }
  return { json, value: value as Record<string, unknown> };
}

export type DreamingReplyFailure = Extract<DreamingResponseValidation, { kind: "rejected" }>["reason"]
  | Extract<DreamingAttemptOutcome, { kind: "failed" }>["reason"] | "resolved_unknown";

export function dreamingReplyFailure(outcome?: DreamingAttemptOutcome | null): DreamingReplyFailure | undefined {
  if (outcome?.kind === "response_received" && outcome.validation?.kind === "rejected") return outcome.validation.reason;
  if (outcome?.kind === "failed") return outcome.reason;
  if (outcome?.kind === "resolved_unknown") return outcome.kind;
}

export function dreamingJsonInstruction(pl: boolean): string {
  return pl ? "Zwróć dokładnie jeden obiekt JSON, bez bloków Markdown i bez komentarza przed nim lub po nim."
    : "Return exactly one JSON object, without Markdown fences or commentary before or after it.";
}

export function dreamingRetryInstruction(pl: boolean, reason?: DreamingReplyFailure): string {
  const descriptions = {
    invalid_json: pl ? "Odpowiedź nie była poprawnym pojedynczym obiektem JSON." : "The reply was not a valid single JSON object.",
    invalid_schema: pl ? "Odpowiedź nie spełniała kontraktu pól, akcji lub identyfikatorów źródeł." : "The reply did not satisfy the required fields, action, or source identifiers.",
    capacity: pl ? "Dokument przekroczył pojemność." : "The document exceeded its capacity.",
    output_limit: pl ? "Odpowiedź osiągnęła limit wyjścia." : "The reply reached the output limit.",
    invalid_output: pl ? "Nie otrzymano poprawnej odpowiedzi końcowej." : "A valid final answer was missing.",
    provider_failure: pl ? "Poprzednie wywołanie providera zakończyło się błędem." : "The previous provider call failed.",
    resolved_unknown: pl ? "Wynik poprzedniego wywołania był niepewny. Operator zatwierdził ponowienie."
      : "The previous call outcome was uncertain. The operator approved a retry.",
  };
  return [pl ? "To ostatnia próba tej operacji." : "This is the final attempt for this operation.",
    reason ? descriptions[reason] : undefined, dreamingJsonInstruction(pl)].filter(Boolean).join(" ");
}
