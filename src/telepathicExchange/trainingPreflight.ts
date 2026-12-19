import type { ProviderModel } from "../providers/types";
import type { AppRepository } from "../storage/repository";
import {
  estimateTelepathicConfigProviderCalls,
  summarizeTelepathicParticipantPreflight,
  type TelepathicParticipantPreflight,
} from "./configPreflightSummary";
import { buildReceiverFirstPacket, buildSenderTargetPacket } from "./packets";
import { preflightTelepathicPacket } from "./preflight";
import { freezeTelepathicTrainingLearning, withTelepathicTrainingLearning } from "./trainingLearning";
import type { TelepathicParticipant, TelepathicSeriesConfig } from "./types";

export type TelepathicTrainingParticipantPreflight = TelepathicParticipantPreflight;

export interface TelepathicTrainingConfigPreflight {
  ok: boolean;
  estimatedProviderCalls: number;
  estimatedBaselineCostUsd?: number;
  pricingComplete: boolean;
  participants: TelepathicTrainingParticipantPreflight[];
  frozenLearningSignature: string;
}

/**
 * Configuration-time preflight for AI-AI telepathic training.
 *
 * It intentionally does not claim to predict the exact cost of a finished
 * series: target/reveal text and provider output sizes do not exist yet.
 * Instead it freezes the exact current Viewer Learning, runs the normal
 * context estimator against representative sender/receiver packets, and
 * reports a baseline cost using the more expensive representative packet.
 *
 * The engine still performs its authoritative per-call/final-series checks.
 */
export async function preflightTelepathicTrainingConfig(input: {
  repository: AppRepository;
  config: TelepathicSeriesConfig;
  modelByParticipantId: Record<string, ProviderModel>;
}): Promise<TelepathicTrainingConfigPreflight> {
  if (input.config.mode !== "ai_ai_training") {
    throw new Error("Telepathic Training preflight requires mode=ai_ai_training.");
  }

  const frozen = await freezeTelepathicTrainingLearning({
    repository: input.repository,
    config: input.config,
  });

  const participants: TelepathicTrainingParticipantPreflight[] = [];
  let totalBaselineCost = 0;
  let pricingComplete = true;

  for (const participant of frozen.participants) {
    if (participant.kind !== "ai" || !participant.ai) {
      throw new Error("Telepathic Training preflight requires AI participants.");
    }
    const model = input.modelByParticipantId[participant.id];
    if (!model) throw new Error(`Preflight model is missing for ${participant.displayName}.`);

    const common = {
      language: frozen.language,
      seriesId: frozen.seriesId,
      roundId: "preflight-round",
      participantId: participant.id,
      name: participant.displayName,
      roundNumber: 1,
      topicLabel: frozen.topic,
    };

    const senderPacket = await withTelepathicTrainingLearning({
      participant,
      language: frozen.language,
      packet: buildSenderTargetPacket(common),
    });
    const receiverPacket = await withTelepathicTrainingLearning({
      participant,
      language: frozen.language,
      packet: buildReceiverFirstPacket({
        ...common,
        discloseTopic: frozen.discloseTopicToReceivers,
      }),
    });

    const summary = summarizeTelepathicParticipantPreflight({
      participant,
      model,
      sender: preflightTelepathicPacket({ packet: senderPacket, model }),
      receiver: preflightTelepathicPacket({ packet: receiverPacket, model }),
      roundCount: frozen.roundCount,
    });
    if (!summary.pricingComplete) {
      pricingComplete = false;
    } else {
      totalBaselineCost += summary.baselineCostUsd;
    }
    participants.push(summary.participant);
  }

  const signature = frozen.participants.map((participant: TelepathicParticipant) => [
    participant.id,
    participant.fieldGuide?.id ?? "",
    participant.fieldGuide?.contentSha256 ?? "",
    participant.viewerNotes?.id ?? "",
    participant.viewerNotes?.contentSha256 ?? "",
  ].join(":")).join("|");

  return {
    ok: participants.every((item) => !item.exceeded),
    estimatedProviderCalls: estimateTelepathicConfigProviderCalls(frozen.roundCount, frozen.participants.length),
    estimatedBaselineCostUsd: pricingComplete ? totalBaselineCost : undefined,
    pricingComplete,
    participants,
    frozenLearningSignature: signature,
  };
}
