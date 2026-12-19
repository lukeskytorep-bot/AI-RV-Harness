import type { ProviderModel } from "../providers/types";
import {
  estimateTelepathicConfigProviderCalls,
  summarizeTelepathicParticipantPreflight,
  type TelepathicParticipantPreflight,
} from "./configPreflightSummary";
import { buildReceiverFirstPacket, buildSenderTargetPacket } from "./packets";
import { preflightTelepathicPacket } from "./preflight";
import type { TelepathicSeriesConfig } from "./types";

export type TelepathicConversationParticipantPreflight = TelepathicParticipantPreflight;

export interface TelepathicConversationConfigPreflight {
  ok: boolean;
  estimatedProviderCalls: number;
  estimatedBaselineCostUsd?: number;
  pricingComplete: boolean;
  participants: TelepathicConversationParticipantPreflight[];
}

/**
 * Configuration-time estimate for Conversation Telepathic Exchange.
 *
 * This is intentionally a preview, not the authoritative dispatch guard.
 * Actual target/reveal text and model outputs do not exist before Start, while
 * the shared provider executor still performs the real context-capacity check
 * for every concrete request. We use representative sender/receiver packets to
 * give the operator a useful pre-start view of route capacity and baseline cost.
 */
export function preflightTelepathicConversationConfig(input: {
  config: TelepathicSeriesConfig;
  modelByParticipantId: Record<string, ProviderModel>;
}): TelepathicConversationConfigPreflight {
  if (input.config.mode !== "conversation_exchange") {
    throw new Error("Conversation telepathic preflight requires mode=conversation_exchange.");
  }

  const aiParticipants = input.config.participants.filter((participant) => participant.kind === "ai");
  const participants: TelepathicConversationParticipantPreflight[] = [];
  let estimatedBaselineCostUsd = 0;
  let pricingComplete = true;

  for (const participant of aiParticipants) {
    if (!participant.ai) throw new Error("Conversation telepathic AI participant route snapshot is missing.");
    const model = input.modelByParticipantId[participant.id];
    if (!model) throw new Error(`Conversation preflight model is missing for ${participant.displayName}.`);

    const common = {
      language: input.config.language,
      seriesId: input.config.seriesId,
      roundId: "preflight-round",
      participantId: participant.id,
      name: participant.displayName,
      roundNumber: 1,
      topicLabel: input.config.topic,
    };

    const summary = summarizeTelepathicParticipantPreflight({
      participant,
      model,
      sender: preflightTelepathicPacket({
        packet: buildSenderTargetPacket(common),
        model,
      }),
      receiver: preflightTelepathicPacket({
        packet: buildReceiverFirstPacket({
          ...common,
          discloseTopic: input.config.discloseTopicToReceivers,
        }),
        model,
      }),
      roundCount: input.config.roundCount,
    });
    if (!summary.pricingComplete) {
      pricingComplete = false;
    } else {
      estimatedBaselineCostUsd += summary.baselineCostUsd;
    }
    participants.push(summary.participant);
  }

  return {
    ok: participants.every((item) => !item.exceeded),
    estimatedProviderCalls: estimateTelepathicConfigProviderCalls(input.config.roundCount, aiParticipants.length),
    estimatedBaselineCostUsd: pricingComplete ? estimatedBaselineCostUsd : undefined,
    pricingComplete,
    participants,
  };
}
