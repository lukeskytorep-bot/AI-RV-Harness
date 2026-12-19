import type { ProviderModel } from "../providers/types";
import type { TelepathicPacketPreflight, TelepathicHardCostLimitEligibility } from "./preflight";
import type { TelepathicParticipant } from "./types";

export interface TelepathicParticipantPreflight {
  participantId: string;
  displayName: string;
  modelId: string;
  route: string;
  estimatedInputTokens: number;
  estimatedTotalTokens: number;
  contextLimit?: number;
  estimatedCostPerRepresentativeCallUsd?: number;
  hardCostLimitEligibility: TelepathicHardCostLimitEligibility;
  exceeded: boolean;
}

export interface TelepathicParticipantPreflightSummary {
  participant: TelepathicParticipantPreflight;
  pricingComplete: boolean;
  baselineCostUsd: number;
}

/**
 * Summarizes representative sender/receiver packet preflights for a single AI
 * participant in a Telepathic Exchange configuration preview.
 */
export function summarizeTelepathicParticipantPreflight(input: {
  participant: TelepathicParticipant;
  model: ProviderModel;
  sender: TelepathicPacketPreflight;
  receiver: TelepathicPacketPreflight;
  roundCount: number;
}): TelepathicParticipantPreflightSummary {
  const { participant, model, sender, receiver, roundCount } = input;
  const representative = sender.budget.estimatedTotalTokens >= receiver.budget.estimatedTotalTokens ? sender : receiver;
  const pricingComplete = sender.estimatedCostUsd !== undefined && receiver.estimatedCostUsd !== undefined;
  const representativeCost = Math.max(sender.estimatedCostUsd ?? 0, receiver.estimatedCostUsd ?? 0);

  // Upper-bound workflow estimate: up to five AI calls per participant per
  // round, plus one final-series reflection after all rounds.
  const baselineCostUsd = pricingComplete ? representativeCost * (roundCount * 5 + 1) : 0;

  return {
    participant: {
      participantId: participant.id,
      displayName: participant.displayName,
      modelId: model.modelId,
      route: model.route,
      estimatedInputTokens: Math.max(sender.budget.estimatedInputTokens, receiver.budget.estimatedInputTokens),
      estimatedTotalTokens: representative.budget.estimatedTotalTokens,
      contextLimit: representative.budget.contextLimit,
      estimatedCostPerRepresentativeCallUsd: pricingComplete ? representativeCost : undefined,
      hardCostLimitEligibility: sender.hardCostLimitEligibility === "eligible"
        ? receiver.hardCostLimitEligibility
        : sender.hardCostLimitEligibility,
      exceeded: sender.budget.exceeded || receiver.budget.exceeded,
    },
    pricingComplete,
    baselineCostUsd,
  };
}

export function estimateTelepathicConfigProviderCalls(roundCount: number, aiParticipantCount: number): number {
  return roundCount * aiParticipantCount * 5 + aiParticipantCount;
}
