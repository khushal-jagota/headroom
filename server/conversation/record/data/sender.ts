import type { ReadSql } from '../../../core/database/contracts.ts';
import type { StoredConversationEvent } from '../contracts.ts';

// Match the partial index conversation_owner_sender_message exactly, even when the
// caller further restricts the result to accepted prompts.
export const PROMPT_OUTCOMES =
  "kind IN ('prompt','prompt_delivery_refused','prompt_delivery_uncertain','prompt_discarded')";

/** The sender ID can also name a message to the owner. Its separate partial index
 * keeps unrelated events (especially tool output) out of the JSON lookup. */
export function sender_event(
  sql: ReadSql,
  conversation_id: string,
  sender_message_id: string,
  order: 'ASC' | 'DESC',
) {
  const match = `SELECT conversation_id,sequence,kind,payload,created_at FROM conversation_events
    WHERE conversation_id=? AND json_extract(payload,'$.sender_message_id')=?`;
  return sql.get<Omit<StoredConversationEvent, 'payload'> & { payload: string }>(
    `${match} AND ${PROMPT_OUTCOMES}
     UNION ALL
     ${match} AND kind='message_to_owner'
     ORDER BY sequence ${order} LIMIT 1`,
    [conversation_id, sender_message_id, conversation_id, sender_message_id],
  );
}
