/** What a message between agents calls the other agent: a Ticket by its title, a Manager by
 *  its title, the Chief as "Chief". "Message received · from <name>" and "Message sent · to
 *  <name>" both read it here, so the two directions always name an agent the same way.
 *
 *  A title is read, so the name follows a rename. Until it arrives, or when it cannot be read
 *  (a deleted Ticket), the name comes from the label Panels wrote on the message. */
import { createQuery } from "@tanstack/svelte-query";
import { queries } from "../../../lib/queryCatalogue";
import type { ViewPrincipal } from "../../../lib/conversation/view/contracts";

/** The short name inside a sender label Panels wrote: `Worker on "Title" (ticket t_…), under
 *  Chief` and `Manager "Title" (manager m_…)` give their title; anything else is kept. */
export function nameFromSenderLabel(label: string): string {
  const quoted = /^(?:Worker on|Manager) "(.+)" \((?:ticket|manager) [^)]+\)/.exec(label.trim());
  return quoted?.[1] ?? label.trim();
}

/** Whether a message was written by Panels itself rather than by an agent or a person:
 *  Panels sends with no sender, under a label that starts with "Panels". */
export function sentByPanels(sender: ViewPrincipal | null | undefined, senderLabel: string): boolean {
  if (sender?.kind === "system") return true;
  return (sender === null || sender === undefined) && /^Panels\b/.test(senderLabel.trim());
}

/** The agent `principal` names, read live. Call it while a component starts. */
export function principalName(
  principal: () => ViewPrincipal | null | undefined,
  /** The label Panels wrote, used until a title arrives. */
  senderLabel: () => string = () => ""
): { readonly current: string } {
  const ticketId = $derived(principal()?.kind === "ticket" ? principal()!.id : null);
  const managerId = $derived(principal()?.kind === "manager" ? principal()!.id : null);
  const ticket = createQuery(() => ({ ...queries.workspaceTicket(ticketId ?? ""), enabled: ticketId !== null, retry: false }));
  const manager = createQuery(() => ({ ...queries.managerWorkspace(managerId ?? ""), enabled: managerId !== null, retry: false }));
  const current = $derived.by(() => {
    const who = principal();
    if (who?.kind === "chief") return "Chief";
    const title = who?.kind === "ticket" ? ticket.data?.title : who?.kind === "manager" ? manager.data?.title : undefined;
    if (title?.trim()) return title.trim();
    const fromLabel = nameFromSenderLabel(senderLabel());
    if (fromLabel) return fromLabel;
    if (who?.kind === "ticket") return `Ticket ${who.id}`;
    if (who?.kind === "manager") return `Manager ${who.id}`;
    return who?.id ?? "another agent";
  });
  return { get current() { return current; } };
}
