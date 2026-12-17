/**
 * The `apply()` observer that marks what navigation must derive again after a Ticket change: the
 * Ticket, any totals that its membership changed, and each conversation it gained or lost. The
 * Ticket mark also covers its blockers and its Worker setup, which its own record shows. The
 * navigation commit step derives the marks at commit.
 */
import type { TransactionSql } from '../../core/database/contracts.ts';
import type { TicketChange } from '../../tickets/core/apply.ts';
import type { TicketImage } from '../../tickets/data/images.ts';

function mark(tx: TransactionSql, kind: string, id: string): void {
  tx.run('INSERT OR IGNORE INTO navigation_dirty(kind,id) VALUES(?,?)', [kind, id]);
}
function parent_totals(image: TicketImage): string {
  return image.manager_id === null ? 'chief:chief' : 'manager:' + image.manager_id;
}

export function observe_ticket_navigation(tx: TransactionSql, change: TicketChange): void {
  for (const { ticket_id, before, after } of change.tickets) {
    mark(tx, 'tickets', ticket_id);
    if (before?.manager_id !== after?.manager_id) {
      if (before) mark(tx, '@totals', parent_totals(before));
      if (after) mark(tx, '@totals', parent_totals(after));
    }
    if (!before || !after) mark(tx, '@totals', 'workspace');
    const had = new Set(before?.linked_conversation_ids);
    const has = new Set(after?.linked_conversation_ids);
    for (const conversation_id of had)
      if (!has.has(conversation_id)) mark(tx, 'ticket_conversations', conversation_id);
    for (const conversation_id of has)
      if (!had.has(conversation_id)) mark(tx, 'ticket_conversations', conversation_id);
  }
}
