import type { TransactionSql } from '../core/database/contracts.ts';
import type { ConversationSystem } from './contracts.ts';
import type { EventMutation } from './record/contracts.ts';

/**
 * Runs a domain write together with the rows it leaves in one chat, such as "Ticket created"
 * or "Approved Plan". The rows are a courtesy, and the domain write never depends on them.
 * When the chat cannot take a write (writes are not admitted, the process does not own the
 * runtime, the chat is gone), the domain write commits alone through `plain`.
 *
 * Every one of those refusals comes before the domain write runs. A failure after it ran
 * rolled the whole transaction back and is the domain write's own failure, so it is thrown.
 */
export async function write_with_chat_rows<T>(
  conversations: ConversationSystem | null | undefined,
  conversation_id: string | null,
  recorded: (tx: TransactionSql) => EventMutation<T>,
  plain: () => T | Promise<T>,
): Promise<T> {
  if (conversation_id === null || !conversations?.record_events_transaction) return plain();
  let ran = false;
  try {
    return await conversations.record_events_transaction(conversation_id, (tx) => {
      ran = true;
      return recorded(tx);
    });
  } catch (error) {
    if (ran) throw error;
    console.error(
      `Chat ${conversation_id} refused its rows; the write commits without them.`,
      error,
    );
    return plain();
  }
}
