import type { PendingTicketProposal, Principal } from "../types";
import { textDraft } from "../conversation/composerDraft";
import type { SentMessagePiece } from "../conversation/wire";
import type { ReviewDecision } from "./decision";

/** Stable identity of a proposal's content, independent of holder-transfer revision bumps. */
export function proposalContentIdentity(
  proposal: Pick<PendingTicketProposal, "field" | "created_at" | "proposed_by" | "body">
): string {
  return JSON.stringify([proposal.field, proposal.created_at, proposal.proposed_by, proposal.body]);
}

/** Both the Ticket and Review can show the same note under an open file. */
export function proposalNote(ticketId: string, proposal: PendingTicketProposal) {
  return textDraft(`proposal:${ticketId}:${proposalContentIdentity(proposal)}`);
}

/** Build the canonical approve payload from the card's current revision and note. */
export function buildProposalApproveDecision(input: {
  proposal: Pick<PendingTicketProposal, "proposal_id">;
  message: string;
  attachments?: SentMessagePiece[];
  finalApproval: boolean;
  nextCeiling?: string;
  nextHolder: Principal;
}): ReviewDecision {
  return {
    action: "approve",
    body: {
      message: input.message || null,
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      ...(!input.finalApproval ? { next_ceiling: input.nextCeiling, next_holder: input.nextHolder } : {}),
      proposal_id: input.proposal.proposal_id
    }
  };
}

/** Build the canonical send-back payload from the card's current revision and preserved note. */
export function buildProposalSendBackDecision(input: {
  proposal: Pick<PendingTicketProposal, "proposal_id">;
  message: string;
  attachments?: SentMessagePiece[];
}): ReviewDecision {
  return {
    action: "send_back",
    body: {
      message: input.message,
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      proposal_id: input.proposal.proposal_id
    }
  };
}
