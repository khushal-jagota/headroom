/** Kept apart from the approval operations so that attention reads import no conversation code. */
import type { ReadSql } from '../core/database/contracts.ts';

/** Conversations with a card that still waits on the owner. A card left at "sending" after a
 *  restart also needs the owner, who checks the Sent folder. */
export function pending_mail_approval_conversations(sql: ReadSql, ids: Set<string>): Set<string> {
  if (ids.size === 0) return new Set();
  const sorted = [...ids].sort();
  return new Set(
    sql
      .all<{ conversation_id: string }>(
        `SELECT DISTINCT e.conversation_id FROM conversation_events e
         WHERE e.kind='mail_approval' AND e.conversation_id IN (${sorted.map(() => '?').join(',')})
         AND json_extract(e.payload,'$.approval.state') IN ('pending','sending')
         AND NOT EXISTS (SELECT 1 FROM conversation_events later
           WHERE later.conversation_id=e.conversation_id AND later.kind='mail_approval'
           AND later.sequence>e.sequence
           AND json_extract(later.payload,'$.approval.approval_id')=json_extract(e.payload,'$.approval.approval_id'))`,
        sorted,
      )
      .map((row) => row.conversation_id),
  );
}
