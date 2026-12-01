import type { FieldGuideBundle } from "../aiCenter/fieldGuideTypes";
import { factoryViewerFieldGuide, isExactLegacyFactoryViewerEditable, stripKnownLockedBaseVocabulary } from "../resources/systemPrompts";

type Language = "pl" | "en";

function substantive(bundle?: FieldGuideBundle | null): boolean {
  const active = bundle?.activeVersion;
  if (!active) return false;
  const content = active.content;
  const language = active.language;
  return Boolean(content.trim()) && content !== factoryViewerFieldGuide(language)
    && isExactLegacyFactoryViewerEditable(content) !== language
    && stripKnownLockedBaseVocabulary(content, language) !== factoryViewerFieldGuide(language);
}

export function commonGuideChoice(
  bundles: Record<Language, FieldGuideBundle | null>, sessionLanguage: Language, pinned: Language | null, chosen?: Language,
) {
  if (pinned) return { language: pinned, needsChoice: false };
  const pl = substantive(bundles.pl);
  const en = substantive(bundles.en);
  if (pl && en && bundles.pl?.activeVersion?.content !== bundles.en?.activeVersion?.content) {
    return { language: chosen ?? sessionLanguage, needsChoice: !chosen };
  }
  const other = sessionLanguage === "pl" ? "en" : "pl";
  const language = pl !== en ? (pl ? "pl" : "en")
    : bundles[sessionLanguage]?.activeVersion || !bundles[other]?.activeVersion ? sessionLanguage : other;
  return { language, needsChoice: false };
}
