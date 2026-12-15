export const DREAMING_V2_DIAGNOSTIC_UNITS = 2048;

export interface DreamingCapacityMeasurement {
  name: "result" | "bytes" | "active" | "catalog" | "terminal" | "context";
  field?: "fieldGuide" | "notes" | "content";
  measured: number;
  limit: number;
}

export class DreamingCapacityError extends Error {
  constructor(readonly measurements: DreamingCapacityMeasurement[], readonly details: string[] = []) {
    super("Dreaming capacity exceeded.");
  }
}

export function formatDreamingV2Diagnostic(language: "pl" | "en", mandatory: DreamingCapacityMeasurement[], details: string[], omitted = false) {
  const pl = language === "pl";
  const names = pl
    ? { result: "Wynik", bytes: "Rozmiar UTF-8", active: "Aktywne hipotezy", catalog: "Katalog", terminal: "Indeks historii", context: "Kontekst hipotez" }
    : { result: "Result", bytes: "UTF-8 size", active: "Active hypotheses", catalog: "Catalog", terminal: "History index", context: "Hypothesis context" };
  const lines = mandatory.map(({ name, field, measured, limit }) => {
    const unit = name === "active" || name === "terminal" ? (pl ? "wpisy" : "entries")
      : name === "bytes" ? (pl ? "bajtów" : "bytes")
      : (pl ? "szac. tokeny" : "estimated tokens");
    const excess = Math.max(0, measured - limit);
    const label = field ? `${names[name]} ($.${field})` : names[name];
    return pl ? `${label}: ${measured} / ${limit} (${unit}), przekroczenie ${excess}.`
      : `${label}: ${measured} / ${limit} (${unit}), excess ${excess}.`;
  });
  if (mandatory.some(item => item.name === "catalog" || item.name === "active")) {
    lines.push(pl ? "Możesz odrzucić nową hipotezę lub zarchiwizować inną z uzasadnieniem."
      : "You can reject a new hypothesis or archive another with a reason.");
  }
  const suffix = pl ? "Pominięto dalsze szczegóły walidacji." : "Additional validation details omitted.";
  const unique = [...new Set(details)];
  let length = lines.join("\n").length;
  for (const [index, detail] of unique.entries()) {
    const cost = Number(lines.length > 0) + detail.length;
    const reserve = omitted || index < unique.length - 1 ? suffix.length + 1 : 0;
    if (length + cost + reserve > DREAMING_V2_DIAGNOSTIC_UNITS) { omitted = true; continue; }
    lines.push(detail);
    length += cost;
  }
  if (omitted) lines.push(suffix);
  return lines.join("\n");
}
