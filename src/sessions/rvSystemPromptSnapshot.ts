import type { InterfaceLanguage, ViewerSystemPromptSnapshot } from "../types";
import type { SessionSnapshot } from "./types";
import {
  LOCKED_BASE_VOCABULARY_VERSION,
  LOCKED_IDENTITY_VERSION,
  lockedViewerBaseVocabulary,
  lockedViewerIdentity,
} from "../resources/systemPrompts";

export async function buildRvSystemPromptSnapshot(
  rvSystemPrompt: ViewerSystemPromptSnapshot,
  sessionLanguage: InterfaceLanguage,
  sha256: (text: string) => Promise<string>,
): Promise<NonNullable<SessionSnapshot["rvSystemPrompt"]>> {
  const identityContent = lockedViewerIdentity(sessionLanguage);
  return {
    id: rvSystemPrompt.id,
    version: rvSystemPrompt.version,
    language: sessionLanguage,
    contentSha256: rvSystemPrompt.contentSha256,
    fullContent: rvSystemPrompt.content,
    lockedBlocks: [
      {
        id: "locked-viewer-identity",
        version: LOCKED_IDENTITY_VERSION,
        contentSha256: await sha256(identityContent),
        fullContent: identityContent,
      },
      ...(rvSystemPrompt.baseVocabularyEnabled === false ? [] : [
        {
          id: "locked-viewer-base-vocabulary",
          version: LOCKED_BASE_VOCABULARY_VERSION,
          contentSha256: await sha256(lockedViewerBaseVocabulary(sessionLanguage)),
          fullContent: lockedViewerBaseVocabulary(sessionLanguage),
        },
      ]),
    ],
    ...(rvSystemPrompt.baseVocabularyEnabled === false ? { baseVocabularyEnabled: false as const } : {}),
    ...(rvSystemPrompt.fieldGuide ? { fieldGuide: rvSystemPrompt.fieldGuide } : {}),
  };
}
