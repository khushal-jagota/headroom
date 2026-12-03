import { navigationWorkspacePresentation, type NavigationTicket } from "../presentation";
import { createScopedNavigationOwner, defaultViewRequest } from "./owner";

/** One Ticket's row facts, as the workspace rail has them, for a surface whose page may not
 *  hold that Ticket. It reads through its own view, so the page's view keeps its own
 *  selection. The view is open while `ticketId` answers; the last facts stay after that, so a
 *  preview can fade out with its content. */
export function selectedTicket(ticketId: () => string | null) {
  let facts = $state.raw<NavigationTicket | null>(null);
  $effect(() => {
    const id = ticketId();
    if (!id) return;
    const owner = createScopedNavigationOwner({
      request: { ...defaultViewRequest(), selected: { kind: "ticket", id }, windows: [] },
    });
    const unsubscribe = owner.subscribe(({ effective }) => {
      const found = effective && navigationWorkspacePresentation(effective).tickets.find((ticket) => ticket.id === id);
      if (found) facts = found;
    });
    void owner.start().catch(() => undefined);
    return () => { unsubscribe(); owner.dispose(); };
  });
  return { get current() { return facts; } };
}
