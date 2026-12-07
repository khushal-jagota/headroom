/** Test hosts: make a conversation the Ticket's current one, through `apply()`, as a start does. */
import type { TransactionSql } from '../../core/database/contracts.ts';
import { apply } from '../core/apply.ts';

export function link_ticket_conversation(
  tx: TransactionSql,
  ticket_id: string,
  conversation_id: string,
  now: number,
): void {
  const current =
    tx.get<{ conversation_id: string | null }>('SELECT conversation_id FROM tickets WHERE id=?', [
      ticket_id,
    ])?.conversation_id ?? null;
  if (current === conversation_id) return;
  if (current !== null)
    apply(tx, 'conversation_link_cleared', ticket_id, { expected_conversation_id: current, now });
  apply(tx, 'conversation_started', ticket_id, {
    conversation_id,
    backend: 'codex',
    model: null,
    reasoning_effort: null,
    now,
  });
}
