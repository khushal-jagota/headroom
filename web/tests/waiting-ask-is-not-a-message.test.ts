/** What each screen says when a worker is waiting on an answer.
 *
 * A pending permission ask and an unread message were one fact. Every screen that read
 * it had one word for both, and the word it said was "message" — which a permission ask
 * is not. The dot said the same thing twice: `needs-me` is documented as the ask, and
 * the ask had no way to reach it on its own.
 *
 * These read what a screen says, not how it decides. The server's rule orders an ask after
 * approval and before assignment (server/navigation/views/logic.test.ts).
 */

import { describe, expect, it } from "vitest";

import { workItemWorkGroups } from "../src/lib/workItemPresentation";
import { conversationSignalReading } from "./support/conversationSignalReading";
import type { BoardCard } from "../src/lib/types";

const quiet = {
  id: "t_1",
  title: "A Ticket",
  stage: "needs_implementation",
  ticket_status: "agent_owned",
  group: "agent",
  awaiting_reply: false,
  awaiting_answer: false,
  awaiting_approval: false,
  awaiting_agent_approval: false,
  assigned: false,
  agent_state: "working"
} as const;

function boardCard(values: Partial<BoardCard>): BoardCard {
  return {
    id: "t_1",
    title: "A Ticket",
    deadline: null,
    activity_at: 0,
    has_pending_proposal: false,
    ticket_status: "agent_owned",
    worker_type: "coding",
    employee_backend: "codex",
    stage: "needs_implementation",
    is_done: false,
    conversation_id: null,
    awaiting_reply: false,
    awaiting_answer: false,
    awaiting_approval: false,
    awaiting_agent_approval: false,
    assigned: false,
    agent_state: "working",
    ...values
  } as BoardCard;
}

describe("a worker waiting on an answer", () => {
  it("is not called a message on the Manager page", () => {
    expect(workItemWorkGroups([{ ...quiet, group: "awaiting_answer", awaiting_answer: true }])[0].label).toBe("Needs your answer");
  });

});

describe("an unread message", () => {
  it("keeps its own mark on every screen", () => {
    const withAMessage = boardCard({ awaiting_reply: true, conversation_signal: {working:false,message_for_owner:true} });
    expect(conversationSignalReading(withAMessage)).toContain('data-conversation-signal="message"');
    // In a work list a message is a mark on the row, never a group of its own.
    expect(workItemWorkGroups([{ ...quiet, awaiting_reply: true }])[0].label).toBe("Agent owned");
  });

  it("keeps its message dot while the answer owns the group", () => {
    const both = boardCard({ awaiting_reply: true, awaiting_answer: true, conversation_signal: {working:false,message_for_owner:true} });
    expect(conversationSignalReading(both)).toContain('data-conversation-signal="message"');
  });

});
