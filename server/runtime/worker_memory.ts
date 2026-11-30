/** Route-required memory reads. Automatic scans and notice dispatch belong to Unit 9. */
import { randomUUID } from 'node:crypto';
import { can_execute_machine } from '../tickets/locale_configuration.ts';
import { automated_maintenance_suppression_reason } from '../tickets/data/index.ts';
import type { ReadSql } from '../core/database/contracts.ts';
export const WORKER_STEP_MESSAGE_PREFIX = 'worker_step_message_';
export const ANSWERING_SENDER_MESSAGE_PREFIX = 'worker_step_';
export function worker_step_message_id_for_claim(
  ticket_id: string,
  claim_revision: number,
): string {
  return `${WORKER_STEP_MESSAGE_PREFIX}${ticket_id}:${claim_revision}`;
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
  return boundary_is_unanswered(sql, conversation_id, 'automatically_compacted_through_sequence');
}
function boundary_is_unanswered(
  sql: ReadSql,
  conversation_id: string | null,
  boundary: 'automatically_compacted_through_sequence' | 'working_turn_compacted_through_sequence',
): boolean {
  if (conversation_id === null) return false;
  const row = sql.get<{ boundary: number }>(
    `SELECT ${boundary} AS boundary FROM conversations WHERE conversation_id=?`,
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
    // step ts_0021), so the newest prompt is read from one index row.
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
export function ticket_ids_holding_an_unanswered_memory_loss(sql: ReadSql): string[] {
  return sql
    .all<{ id: string }>(
      // A claimed Ticket is never done: filing a proposal gives the claim back, and direct
      // completion refuses a claimed Ticket. The stage index skips done Tickets' large rows.
      `SELECT id FROM tickets INDEXED BY idx_tickets_stage
    WHERE (stage<'done' OR stage>'done') AND worker_step_claim='out' AND conversation_id IS NOT NULL`,
    )
    .filter((row) => ticket_needs_memory_notice(sql, row.id))
    .map((row) => row.id);
}
export function ticket_needs_memory_notice(sql: ReadSql, ticket_id: string): boolean {
  const row = sql.get<{
    conversation_id: string | null;
    machine_id: string;
  }>("SELECT conversation_id,machine_id FROM tickets WHERE id=? AND worker_step_claim='out'", [
    ticket_id,
  ]);
  if (!row || !can_execute_machine(row.machine_id, sql)) return false;
  if (!boundary_is_unanswered(sql, row.conversation_id, 'working_turn_compacted_through_sequence'))
    return false;
  if (
    row.conversation_id !== null &&
    automated_maintenance_suppression_reason(sql, row.conversation_id) !== null
  )
    return false;
  return (
    sql.get(
      `SELECT 1 FROM conversation_events e JOIN conversations c USING(conversation_id)
    WHERE e.conversation_id=? AND e.kind='prompt_delivery_uncertain'
      AND e.sequence>c.working_turn_compacted_through_sequence
      AND substr(json_extract(e.payload,'$.sender_message_id'),1,?)=? LIMIT 1`,
      [row.conversation_id, MEMORY_NOTICE_MESSAGE_PREFIX.length, MEMORY_NOTICE_MESSAGE_PREFIX],
    ) === undefined
  );
}
