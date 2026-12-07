/**
 * The `apply()` observer that keeps a Ticket's entries in `conversation_history_catalog`: one for
 * each conversation the Ticket has had. A deleted Ticket's entries go.
 */
import type { TransactionSql } from '../../core/database/contracts.ts';
import type { TicketChange } from '../../tickets/core/apply.ts';

export function observe_ticket_history(tx: TransactionSql, change: TicketChange): void {
  for (const { ticket_id, before, after } of change.tickets) {
    const was = new Set(before?.linked_conversation_ids);
    const is = new Set(after?.linked_conversation_ids);
    for (const conversation_id of was)
      if (!is.has(conversation_id))
        tx.run(
          "DELETE FROM conversation_history_catalog WHERE owner_kind='ticket' AND owner_id=? AND conversation_id=?",
          [ticket_id, conversation_id],
        );
    for (const conversation_id of is)
      if (!was.has(conversation_id))
        tx.run(
          "INSERT OR IGNORE INTO conversation_history_catalog SELECT 'ticket',?,conversation_id,created_at FROM conversations WHERE conversation_id=?",
          [ticket_id, conversation_id],
        );
  }
}
