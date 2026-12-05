import { describe, expect, it } from "vitest";
import { latestMessageOutcomes, type MessageOutcomeEvent } from "../src/lib/conversation/messageOutcome";
import { conversationSendOutcomeOfFate, fateSentence, recordedMessageFateSentence } from "../src/lib/conversation/composer";
import { workspaceAttentionGroups } from "../src/lib/workspaceRail";

function outcome(sequence: number, kind: "prompt" | "prompt_delivery_uncertain", id: string): MessageOutcomeEvent {
  return {
    conversation_id: "settled", sequence, created_at: sequence, kind,
    payload: { content: [{ piece: "text", text: id }], sender_label: "owner", mode: "send_now", sender_message_id: id }
  };
}

describe("message-specific settlement", () => {
  it.each([
    "model catalogue unavailable and no last-known-good resolution exists",
    "reasoning effort high is unsupported by the resolved model",
    "resolved model gpt-6.1-sol is disabled"
  ])("shows a queued model refusal in the composer: %s", (detail) => {
    const event: MessageOutcomeEvent = {
      conversation_id: "settled", sequence: 1, created_at: 1,
      kind: "prompt_delivery_refused",
      payload: {
        content: [{ piece: "text", text: "Queued request" }], sender_label: "owner",
        mode: "queue", sender_message_id: "queued",
        refusal_reason: "model_resolution_failed", refusal_detail: detail
      }
    };
    expect(recordedMessageFateSentence([event], "queued", null)).toBe("Not delivered. The selected model is unavailable.");
  });

  it("reports intentional suppression with its reason", () => {
    expect(fateSentence({ fate: "suppressed", reason: "proposal_revision_changed" }))
      .toBe("not sent · proposal_revision_changed");
  });

  it("shows no delivery note when a running turn takes the message", () => {
    expect(fateSentence({ fate: "injected" })).toBeNull();
  });

  it("tells the composer to move on only when home holds the message", () => {
    // The composer empties on accepted and gives the words back on the other two.
    for (const fate of [{ fate: "accepted" }, { fate: "started" }, { fate: "queued", queue_position: 1 }, { fate: "injected" }] as const) {
      expect(conversationSendOutcomeOfFate(fate)).toBe("accepted");
    }
    expect(conversationSendOutcomeOfFate({ fate: "refused", refusal_reason: "model_resolution_failed" })).toBe("refused");
    expect(conversationSendOutcomeOfFate({ fate: "suppressed", reason: "proposal_revision_changed" })).toBe("refused");
    expect(conversationSendOutcomeOfFate({ fate: "uncertain" })).toBe("uncertain");
  });

  it("provides a readable model refusal before its persisted detail arrives", () => {
    expect(fateSentence({ fate: "refused", refusal_reason: "model_resolution_failed" }))
      .toBe("Not delivered. The selected model is unavailable.");
  });

  it("uses the latest explicit sequence and preserves unresolved messages", () => {
    const history = [outcome(1, "prompt_delivery_uncertain", "resolved"),
      outcome(2, "prompt_delivery_uncertain", "unknown"), outcome(3, "prompt", "resolved")];
    expect(latestMessageOutcomes([...history].reverse()).get("resolved")?.kind).toBe("prompt");
    expect(recordedMessageFateSentence(history, "resolved", "delivery uncertain")).toBeNull();
    expect(recordedMessageFateSentence(history, "unknown", null)).toBe("delivery uncertain · do not resend");
  });
});

it("keeps errored Tickets in a Manager's nested attention groups", () => {
  const broken = { id: "broken", title: "Broken work", stage: "needs_plan", ticket_status: "agent_owned", group: "errored" as const,
    awaiting_reply: false, awaiting_answer: false, awaiting_approval: false, awaiting_agent_approval: false, assigned: false, agent_state: "errored" as const };
  expect(workspaceAttentionGroups([broken]).map((group) => [group.key, group.cards[0].id]))
    .toEqual([["errored", broken.id]]);
});
