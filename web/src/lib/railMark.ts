import type { WorkItemTicketFacts } from "./workItemPresentation";

/** What a sidebar row draws in its mark column. */
export type RailMarkKind = "review" | "message" | "answer" | "paired" | "errored" | "working" | "setting_up" | "agent_review";

/** A row's mark, the name its hover tag and its label read, and its place in the card. */
export type RailMark = { kind: RailMarkKind; name: string; place: RailMarkPlace };

/**
 * The card's order. Rows that show the same mark stand together. The dot comes in two places:
 * an approval that has an unread message first, then every other dot. Idle rows come last.
 */
export const RAIL_MARK_PLACES = ["review", "approval_message", "dot", "paired", "errored", "working", "agent_review", "idle"] as const;
export type RailMarkPlace = (typeof RAIL_MARK_PLACES)[number];

/**
 * One mark per row, most important first (owner): an unread message's dot; the Review icon
 * when it waits on your approval; the dot when it waits on your answer; Paired; Errored; the
 * grey Review icon when it waits on an agent and is not working; the working mark; else none.
 */
export function railMark(ticket: WorkItemTicketFacts): RailMark | null {
  const signal = ticket.conversation_signal;
  // A finished Ticket shows no working mark (WorkerRow's `quiet`).
  const live = ticket.stage !== "done";
  if (signal?.message_for_owner) return { kind: "message", name: "Unread message", place: ticket.awaiting_approval ? "approval_message" : "dot" };
  if (ticket.awaiting_approval) return { kind: "review", name: "Needs your approval", place: "review" };
  if (ticket.group === "awaiting_answer") return { kind: "answer", name: "Needs your answer", place: "dot" };
  if (ticket.group === "assigned") return { kind: "paired", name: "Paired", place: "paired" };
  if (ticket.group === "errored") return { kind: "errored", name: "Errored", place: "errored" };
  if (ticket.awaiting_agent_approval && !(live && signal?.working)) return { kind: "agent_review", name: "Awaiting an agent's approval", place: "agent_review" };
  if (live && signal?.working) return { kind: "working", name: "Working", place: "working" };
  if (live && signal?.setting_up) return { kind: "setting_up", name: "Setting up", place: "working" };
  return null;
}

export const railMarkPlace = (ticket: WorkItemTicketFacts): RailMarkPlace => railMark(ticket)?.place ?? "idle";
