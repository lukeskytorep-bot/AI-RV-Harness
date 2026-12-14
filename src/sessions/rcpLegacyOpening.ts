// Immutable suffix for rcp-target-code-v1/v2 replay. Never used in new openings.
export const legacyOpeningSuffix = {
  pl: "\nGdy protokół wymaga rysunku lub szkicu, zawsze wykonaj go jako tekstowy szkic ASCII w bloku kodu (fenced code block), z etykietami umieszczonymi bezpośrednio przy elementach; nie zastępuj szkicu samym opisem słownym.",
  en: "\nWhenever the protocol requires a drawing or sketch, always render it as a text-based ASCII sketch inside a fenced code block, with labels placed directly beside the elements; do not replace the sketch with a verbal description alone.",
} as const;
