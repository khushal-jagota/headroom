import { WORK_ITEM_TICKET_GROUPS, type WorkItemTicketFacts, type WorkItemTicketGroupKey } from "./workItemPresentation";
import type { ViewOwner, ViewWindowRequest } from "./navigation/contracts";
import { viewWindow } from "./navigation/views/owner";
import { workspaceGroupLabel } from "./workspaceRail";

export type TicketsCardGroupKey = string;
export type TicketsCardGroup<T extends WorkItemTicketFacts = WorkItemTicketFacts, W = unknown> = {
  key: TicketsCardGroupKey;
  label: string;
  tickets: T[];
  /** How many Tickets the group holds, which can be more than its loaded rows. */
  total: number;
  window?: W;
};

/** The active groups, in the sidebar's order. Backlogged and Done follow them. */
export const TICKETS_CARD_ACTIVE_GROUPS = WORK_ITEM_TICKET_GROUPS.filter((group) => group.key !== "backlog" && group.key !== "done");
/** "Needs your approval" and "Paired" start open. A reader's choice lasts for the visit. */
export const ticketsCardGroupOpen = (key: string, chosen: Readonly<Record<string, boolean>>): boolean =>
  chosen[key] ?? (key === "awaiting_approval" || key === "assigned");

/** Closed groups need only their total. */
export function ticketsCardWindow(
  owner: ViewOwner, key: WorkItemTicketGroupKey, total: number, open: boolean,
  page?: Pick<ViewWindowRequest, "anchor" | "direction">,
): ViewWindowRequest {
  const child_filter = key === "backlog" ? "backlogged" : key === "done" ? "done" : "active";
  const maxRows = owner.kind === "chief" && child_filter !== "active" ? 30 : 60;
  return viewWindow("children", owner, {
    child_filter,
    group: child_filter === "active" ? key : "all",
    limit: open ? Math.min(total, maxRows) : 0,
    ...(open ? page : undefined),
  });
}

export function ticketsCardGroups<T extends WorkItemTicketFacts, W>(
  active: readonly { key: string; tickets: T[]; total: number; window?: W }[],
  backlog: { tickets: T[]; total: number; window?: W },
  done: { tickets: T[]; total: number; window?: W },
): TicketsCardGroup<T, W>[] {
  const byKey = new Map(active.map((group) => [group.key, group]));
  const groups: TicketsCardGroup<T, W>[] = TICKETS_CARD_ACTIVE_GROUPS.flatMap((definition) => {
    const group = byKey.get(definition.key);
    return group ? [{ ...group, label: workspaceGroupLabel(definition.key, definition.label) }] : [];
  });
  groups.push({ key: "backlog", label: "Backlogged", ...backlog });
  groups.push({ key: "done", label: "Done", ...done });
  return groups.filter((group) => group.total > 0);
}
