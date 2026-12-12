/**
 * A Ticket image: the stored values that the observers of `apply()` compare before and after a
 * write. JSON columns stay as stored text, so an observer compares and reads them the same way
 * SQLite does.
 */
import type { ReadSql } from '../../core/database/contracts.ts';

export interface TicketImage {
  readonly manager_kind: string;
  readonly manager_id: string | null;
  readonly conversation_id: string | null;
  /** Every conversation the Ticket has had, from `ticket_conversations`. */
  readonly linked_conversation_ids: readonly string[];
  readonly field_values: string;
  readonly pending_proposal: string | null;
  readonly ceiling_holder: string;
  readonly proposal_id: number;
  readonly stage: string;
  readonly workflow_json: string;
  readonly updated_at: number;
  /** Set when the startup audit found that the saved Ticket no longer loads. */
  readonly integrity_error_reason: string | null;
}

/** The Ticket as stored now, or null when it does not exist. */
export function read_ticket_image(sql: ReadSql, ticket_id: string): TicketImage | null {
  const row = sql.get<Omit<TicketImage, 'linked_conversation_ids'>>(
    'SELECT manager_kind,manager_id,conversation_id,field_values,pending_proposal,ceiling_holder,proposal_id,stage,workflow_json,updated_at,integrity_error_reason FROM tickets WHERE id=?',
    [ticket_id],
  );
  if (row === undefined) return null;
  return {
    ...row,
    linked_conversation_ids: sql
      .all<{
        conversation_id: string;
      }>(
        'SELECT conversation_id FROM ticket_conversations WHERE ticket_id=? ORDER BY conversation_id',
        [ticket_id],
      )
      .map((link) => link.conversation_id),
  };
}
