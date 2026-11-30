import { describe, expect, it } from "vitest";
import { emptyConversationFeed, feedWithCommittedEvents } from "../src/lib/conversation/feed";
import { latestMessageOutcomes, type MessageOutcomeEvent } from "../src/lib/conversation/messageOutcome";
import { conversationSendOutcomeOfFate, fateSentence, recordedMessageFateSentence } from "../src/lib/conversation/composer";
import { transcriptRows } from "../src/lib/conversation/transcript";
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
  ])("shows a queued model refusal in the transcript and composer: %s", (detail) => {
    const event: MessageOutcomeEvent = {
      conversation_id: "settled", sequence: 1, created_at: 1,
      kind: "prompt_delivery_refused",
      payload: {
        content: [{ piece: "text", text: "Queued request" }], sender_label: "owner",
        mode: "queue", sender_message_id: "queued",
        refusal_reason: "model_resolution_failed", refusal_detail: detail
      }
    };
    const row = transcriptRows(feedWithCommittedEvents(emptyConversationFeed(), [event]))[0];
    expect(row.kind).toBe("prompt_refused");
    if (row.kind === "prompt_refused") expect(row.sentence).toBe(detail);
    expect(recordedMessageFateSentence([event], "queued", null)).toBe("Not delivered. The selected model is unavailable.");
  });

  it("reports intentional suppression with its reason", () => {
    expect(fateSentence({ fate: "suppressed", reason: "proposal_revision_changed" }))
      .toBe("not sent · proposal_revision_changed");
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

  it("settles only the referenced unminted uncertain row", () => {
    const original = outcome(1, "prompt_delivery_uncertain", "same text");
    const another = outcome(2, "prompt_delivery_uncertain", "same text");
    delete original.payload.sender_message_id;
    delete another.payload.sender_message_id;
    const receipt = outcome(3, "prompt", "same text");
    delete receipt.payload.sender_message_id;
    if (receipt.kind === "prompt") receipt.payload.reconciles_sequence = 1;
    const feed = feedWithCommittedEvents(emptyConversationFeed(), [original, another, receipt]);
    expect(transcriptRows(feed).map((row) => [row.sequence, row.kind]))
      .toEqual([[2, "prompt_uncertain"], [3, "prompt"]]);
    expect(feed.events).toHaveLength(3);
  });
  it("uses the latest explicit sequence and preserves unresolved messages", () => {
    const history = [outcome(1, "prompt_delivery_uncertain", "resolved"),
      outcome(2, "prompt_delivery_uncertain", "unknown"), outcome(3, "prompt", "resolved")];
    expect(latestMessageOutcomes([...history].reverse()).get("resolved")?.kind).toBe("prompt");
    const feed = feedWithCommittedEvents(emptyConversationFeed(), history);
    expect(transcriptRows(feed).map((row) => [row.sequence, row.kind])).toEqual([
      [2, "prompt_uncertain"], [3, "prompt"]
    ]);
    expect(feed.events).toHaveLength(3);
    expect(recordedMessageFateSentence(history, "resolved", "delivery uncertain")).toBeNull();
    expect(recordedMessageFateSentence(history, "unknown", null)).toBe("delivery uncertain · do not resend");
  });

  it("does not settle an earlier uncertain prompt from a later successful message", () => {
    const feed = feedWithCommittedEvents(emptyConversationFeed(), [
      outcome(1, "prompt_delivery_uncertain", "earlier"), outcome(2, "prompt", "later")
    ]);
    expect(transcriptRows(feed).map((row) => row.kind)).toEqual(["prompt_uncertain", "prompt"]);
  });
});

it("keeps errored Tickets in a Manager's nested attention groups", () => {
  const broken = { id: "broken", title: "Broken work", stage: "needs_plan", ticket_status: "agent_owned", group: "errored" as const,
    awaiting_reply: false, awaiting_answer: false, awaiting_approval: false, awaiting_agent_approval: false, assigned: false, agent_state: "errored" as const };
  expect(workspaceAttentionGroups([broken]).map((group) => [group.key, group.cards[0].id]))
    .toEqual([["errored", broken.id]]);
});
