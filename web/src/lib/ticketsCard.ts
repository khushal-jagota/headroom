/* The Tickets card on Manager and Chief pages (owner). It shows the same groups as the sidebar,
 * with the same labels, order and row marks, but it stands alone: it never follows Focus, each
 * heading opens and closes its own group, and Backlogged and Done are groups like the others, at
 * the end. A group with no Tickets is not drawn. */
import { WORK_ITEM_TICKET_GROUPS, workItemTicketOrder, type WorkItemTicketFacts, type WorkItemTicketGroupKey } from "./workItemPresentation";
import type { ViewOwner, ViewWindowRequest } from "./navigation/contracts";
import { viewWindow } from "./navigation/views/owner";
import { workspaceGroupLabel } from "./workspaceRail";

export type TicketsCardGroupKey = string;
export type TicketsCardGroup<T extends WorkItemTicketFacts = WorkItemTicketFacts, W = unknown> = {
  key: TicketsCardGroupKey;
  label: string;
  /** Attention groups draw their working mark in blue; the others in grey. */
  attention: boolean;
  tickets: T[];
  /** How many Tickets the group holds, which can be more than its loaded rows. */
  total: number;
  /** The parent's unread Tickets in this group. They can sit past the group's loaded rows. */
  unread: T[];
  window?: W;
};

/** The active groups, in the sidebar's order. Backlogged and Done follow them. */
export const TICKETS_CARD_ACTIVE_GROUPS = WORK_ITEM_TICKET_GROUPS.filter((group) => group.key !== "backlog" && group.key !== "done");
const FOLDERS = new Set(["backlog", "done"]);

/** "Needs your approval" and "Paired" start open. A reader's choice lasts for the visit. */
export const ticketsCardGroupOpen = (key: string, chosen: Readonly<Record<string, boolean>>): boolean =>
  chosen[key] ?? (key === "awaiting_approval" || key === "assigned");

/** Closed groups read totals. Owner approvals still need rows, and unread rows have their own window. */
export function ticketsCardWindow(
  owner: ViewOwner, key: WorkItemTicketGroupKey, total: number, open: boolean,
  page?: Pick<ViewWindowRequest, "anchor" | "direction">,
): ViewWindowRequest {
  const child_filter = key === "backlog" ? "backlogged" : key === "done" ? "done" : "active";
  const maxRows = owner.kind === "chief" && child_filter !== "active" ? 30 : 60;
  return viewWindow("children", owner, {
    child_filter,
    group: child_filter === "active" ? key : "all",
    limit: open || key === "awaiting_approval" ? Math.min(total, maxRows) : 0,
    ...(open ? page : undefined),
  });
}

export const ticketsCardRowApproval = (ticket: WorkItemTicketFacts): "owner" | "agent" | null =>
  ticket.awaiting_approval ? "owner" : ticket.awaiting_agent_approval ? "agent" : null;

/** A blue mark: the row waits on your approval, or holds a message for you. */
const blueMark = (ticket: WorkItemTicketFacts): boolean =>
  ticketsCardRowApproval(ticket) === "owner" || ticket.conversation_signal?.message_for_owner === true;

/** The rows a group draws: all of them when open. A closed active group keeps its blue-mark rows,
 *  with its unread Tickets from past its loaded rows, in the group's order. A closed Backlogged or
 *  Done group draws none. */
export function ticketsCardRows<T extends WorkItemTicketFacts>(group: Pick<TicketsCardGroup<T>, "key" | "tickets" | "unread">, open: boolean): T[] {
  if (open) return group.tickets;
  if (FOLDERS.has(group.key)) return [];
  const loaded = new Set(group.tickets.map((ticket) => ticket.id));
  return [...group.tickets, ...group.unread.filter((ticket) => !loaded.has(ticket.id))].filter(blueMark).sort(workItemTicketOrder);
}

/** The card's groups: the active groups in order, then Backlogged and Done, without empty ones.
 *  `unread` is the parent's unread Tickets, and each active group takes the ones in it. */
export function ticketsCardGroups<T extends WorkItemTicketFacts, W>(
  active: readonly { key: string; tickets: T[]; total: number; window?: W }[],
  backlog: { tickets: T[]; total: number; window?: W },
  done: { tickets: T[]; total: number; window?: W },
  unread: readonly T[] = [],
): TicketsCardGroup<T, W>[] {
  const byKey = new Map(active.map((group) => [group.key, group]));
  const groups: TicketsCardGroup<T, W>[] = TICKETS_CARD_ACTIVE_GROUPS.flatMap((definition) => {
    const group = byKey.get(definition.key);
    return group ? [{ ...group, label: workspaceGroupLabel(definition.key, definition.label), attention: definition.attention,
      unread: unread.filter((ticket) => ticket.group === definition.key) }] : [];
  });
  groups.push({ key: "backlog", label: "Backlogged", attention: false, unread: [], ...backlog });
  groups.push({ key: "done", label: "Done", attention: false, unread: [], ...done });
  return groups.filter((group) => group.total > 0);
}
