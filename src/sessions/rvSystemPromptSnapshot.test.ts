import { describe, expect, it } from "vitest";
import type { InterfaceLanguage, ViewerSystemPromptSnapshot } from "../types";
import {
  LOCKED_BASE_VOCABULARY_VERSION,
  LOCKED_IDENTITY_VERSION,
  lockedViewerBaseVocabulary,
  lockedViewerIdentity,
} from "../resources/systemPrompts";
import { sha256Text } from "./controller";
import { buildRvSystemPromptSnapshot } from "./rvSystemPromptSnapshot";

async function referenceInlineBuilder(
  rvSystemPrompt: ViewerSystemPromptSnapshot,
  sessionLanguage: InterfaceLanguage,
) {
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
        contentSha256: await sha256Text(lockedViewerIdentity(sessionLanguage)),
        fullContent: lockedViewerIdentity(sessionLanguage),
      },
      ...(rvSystemPrompt.baseVocabularyEnabled === false ? [] : [
        {
          id: "locked-viewer-base-vocabulary",
          version: LOCKED_BASE_VOCABULARY_VERSION,
          contentSha256: await sha256Text(lockedViewerBaseVocabulary(sessionLanguage)),
          fullContent: lockedViewerBaseVocabulary(sessionLanguage),
        },
      ]),
    ],
    ...(rvSystemPrompt.baseVocabularyEnabled === false ? { baseVocabularyEnabled: false as const } : {}),
    ...(rvSystemPrompt.fieldGuide ? { fieldGuide: rvSystemPrompt.fieldGuide } : {}),
  };
}

const SAMPLE_FIELD_GUIDE: NonNullable<ViewerSystemPromptSnapshot["fieldGuide"]> = {
  aiIdentityId: "viewer-1",
  language: "pl",
  versionId: "fg-1",
  versionNumber: 2,
  content: "Field guide body",
  contentSha256: "f".repeat(64),
  estimatedTokens: 6,
  estimatorVersion: "conservative-char-v1",
  capacityTokens: 1024,
  modelRoute: "custom_openai:test",
  capturedAt: "2026-01-01T00:00:00Z",
  sourceKind: "training-reflection",
};

// Research omission is exercised in controller.test.ts and rvLiteController.test.ts.
describe("buildRvSystemPromptSnapshot identity matrix", () => {
  for (const language of ["pl", "en"] as const) {
    for (const vocabulary of [{}, { baseVocabularyEnabled: false }] as const) {
      for (const withFieldGuide of [false, true]) {
        const disabled = "baseVocabularyEnabled" in vocabulary;
        it(`matches original snapshot (${language}, vocabulary disabled=${disabled}, FG=${withFieldGuide})`, async () => {
          const prompt: ViewerSystemPromptSnapshot = {
            id: "sys-1",
            version: "3",
            content: "Viewer system prompt content",
            contentSha256: "a".repeat(64),
            ...vocabulary,
            ...(withFieldGuide ? { fieldGuide: { ...SAMPLE_FIELD_GUIDE, language } } : {}),
          };
          const expected = await referenceInlineBuilder(prompt, language);
          const actual = await buildRvSystemPromptSnapshot(prompt, language, sha256Text);
          expect(actual).toStrictEqual(expected);
          expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
          expect(actual.lockedBlocks).toHaveLength(disabled ? 1 : 2);
          expect("baseVocabularyEnabled" in actual).toBe(disabled);
          expect("fieldGuide" in actual).toBe(withFieldGuide);
        });
      }
    }
  }
});
