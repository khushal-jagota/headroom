import { describe, expect, it } from "vitest";
import type { PendingTicketProposal } from "../src/lib/types";
import {
  buildProposalApproveDecision,
  buildProposalSendBackDecision,
  proposalContentIdentity,
  proposalNote
} from "../src/lib/review/proposalState";

const baseProposal: PendingTicketProposal = {
  field: "what_changes",
  body: "Original proposal body",
  proposed_by: "worker",
  created_at: 1_700_000_000,
  proposal_id: 4
};

function proposalWith(overrides: Partial<PendingTicketProposal>): PendingTicketProposal {
  return { ...baseProposal, ...overrides };
}

describe("WorkerProposalCard draft retention and revision tracking", () => {
  it("keeps proposal content identity unchanged across proposal id bumps and changes on any content change", () => {
    const base = proposalContentIdentity(baseProposal);
    expect(proposalContentIdentity(proposalWith({ proposal_id: 5 }))).toBe(base);
    expect(proposalContentIdentity(proposalWith({ field: "plan" }))).not.toBe(base);
    expect(proposalContentIdentity(proposalWith({ created_at: baseProposal.created_at + 1 }))).not.toBe(base);
    expect(proposalContentIdentity(proposalWith({ proposed_by: "chief" }))).not.toBe(base);
    expect(proposalContentIdentity(proposalWith({ body: "Revised body" }))).not.toBe(base);
  });

  it("keeps unsaved note drafts and submits the latest proposal id after a holder change", () => {
    const card = proposalNote("t_1", baseProposal);
    card.text = "Keep this draft note across holder change";
    const current = proposalWith({ proposal_id: 5 });
    const afterHolderTransfer = proposalNote("t_1", current);
    const approvePayload = buildProposalApproveDecision({
      proposal: current,
      message: afterHolderTransfer.text,
      finalApproval: false,
      nextCeiling: "needs_implementation",
      nextHolder: { kind: "owner", id: "owner" }
    });
    expect(approvePayload).toEqual({
      action: "approve",
      body: {
        message: "Keep this draft note across holder change",
        next_ceiling: "needs_implementation",
        next_holder: { kind: "owner", id: "owner" },
        proposal_id: 5
      }
    });

    const sendBackPayload = buildProposalSendBackDecision({
      proposal: current,
      message: afterHolderTransfer.text
    });
    expect(sendBackPayload).toEqual({
      action: "send_back",
      body: {
        message: "Keep this draft note across holder change",
        proposal_id: 5
      }
    });
  });

  it("shares the note only with the same proposal and keeps edits made during a decision", () => {
    const card = proposalNote("t_2", baseProposal);
    const page = proposalNote("t_2", baseProposal);
    card.text = "Check the link";
    const sent = page.text;
    expect(sent).toBe("Check the link");
    expect(proposalNote("t_3", baseProposal).text).toBe("");
    expect(proposalNote("t_2", proposalWith({ body: "New plan", proposal_id: 6 })).text).toBe("");
    page.text = "One more thing";
    card.clearSubmitted(sent);
    expect(card.text).toBe("One more thing");
    page.clearSubmitted(page.text);
    expect(card.text).toBe("");
  });
});
