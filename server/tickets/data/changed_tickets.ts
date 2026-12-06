/**
 * The Tickets that one `apply()` changed besides the ones its intent names: a write to one Ticket
 * that changes another, such as a blocker that reaches Done. A write runs synchronously inside
 * one transaction, so a stack of open lists is enough. Outside `apply()` no list is open, and a
 * test that calls a writer directly records nothing.
 */
const open_lists: Set<string>[] = [];

export function collect_changed_tickets<T>(work: () => T): {
  result: T;
  ticket_ids: ReadonlySet<string>;
} {
  const ticket_ids = new Set<string>();
  open_lists.push(ticket_ids);
  try {
    return { result: work(), ticket_ids };
  } finally {
    open_lists.pop();
  }
}

export function record_changed_ticket(ticket_id: string): void {
  open_lists.at(-1)?.add(ticket_id);
}
