/**
 * Memory-loss reads that delivery uses for idle compaction, and the message ids of Worker steps and
 * memory notices. A compaction during a step's turn is an outcome on its attempt: see the
 * `memory_notice` need.
 */
import { randomUUID } from 'node:crypto';
import type { ReadSql } from '../core/database/contracts.ts';
export const WORKER_STEP_MESSAGE_PREFIX = 'worker_step_message_';
export const ANSWERING_SENDER_MESSAGE_PREFIX = 'worker_step_';
export function worker_step_message_id_for_attempt(ticket_id: string, attempt_id: number): string {
  return `${WORKER_STEP_MESSAGE_PREFIX}${ticket_id}:${attempt_id}`;
}
export function new_worker_step_message_id(): string {
  return WORKER_STEP_MESSAGE_PREFIX + randomUUID().replaceAll('-', '');
}
export function memory_was_lost_unanswered(options: {
  automatically_compacted_through_sequence: number;
  latest_answering_prompt_sequence: number | null;
}): boolean {
  return (
    options.latest_answering_prompt_sequence !== null &&
    options.automatically_compacted_through_sequence > options.latest_answering_prompt_sequence
  );
}
export function conversation_holds_an_unanswered_memory_loss(
  sql: ReadSql,
  conversation_id: string | null,
): boolean {
  if (conversation_id === null) return false;
  const row = sql.get<{ boundary: number }>(
    'SELECT automatically_compacted_through_sequence AS boundary FROM conversations WHERE conversation_id=?',
    [conversation_id],
  );
  if (!row) return false;
  return memory_was_lost_unanswered({
    automatically_compacted_through_sequence: row.boundary,
    latest_answering_prompt_sequence: _latest_answering_prompt_sequence(sql, conversation_id),
  });
}
function _latest_answering_prompt_sequence(sql: ReadSql, conversation_id: string): number | null {
  const row = sql.get<{
    sequence: number | null;
  }>(
    // The literal text matches the partial index conversation_events_answering_prompt (schema
    // step ts_0022), so the newest prompt is read from one index row.
    "SELECT MAX(sequence) sequence FROM conversation_events WHERE conversation_id=? AND kind='prompt' " +
      "AND substr(json_extract(payload,'$.sender_message_id'),1,12)='worker_step_'",
    [conversation_id],
  );
  return row?.sequence ?? null;
}

export const MEMORY_NOTICE_MESSAGE_PREFIX = 'worker_step_memory_notice_';
export function new_memory_notice_message_id(): string {
  return MEMORY_NOTICE_MESSAGE_PREFIX + randomUUID().replaceAll('-', '');
}
/** Delivery origin distinguishes maintenance from work, regardless of its text. */
export function is_memory_notice_sender_message_id(sender_message_id: string | null): boolean {
  return sender_message_id !== null && sender_message_id.startsWith(MEMORY_NOTICE_MESSAGE_PREFIX);
}
export function an_answer_is_already_waiting(
  sender_message_ids_awaiting_outcome: Iterable<string>,
): boolean {
  return [...sender_message_ids_awaiting_outcome].some((identity) =>
    identity.startsWith(ANSWERING_SENDER_MESSAGE_PREFIX),
  );
}
