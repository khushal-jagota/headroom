import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';

/** Link the exact saved interruption when the Ticket core opens its resume attempt. */
export function record_resume_attempt(
  tx: TransactionSql,
  conversation_id: string,
  turn_number: number,
  attempt_id: number,
): void {
  tx.run(
    'UPDATE deploy_interruptions SET resume_attempt_id=? WHERE source_conversation_id=? ' +
      'AND turn_number=? AND occurrence_id IS (SELECT occurrence_id FROM conversation_turn_occurrences ' +
      'WHERE conversation_id=? AND turn_number=?) AND exact_match=1 ' +
      "AND owner_kind='ticket' AND owner_id=(SELECT id FROM tickets WHERE conversation_id=?) " +
      "AND recovery_state='awaiting_action' AND resume_attempt_id IS NULL",
    [attempt_id, conversation_id, turn_number, conversation_id, turn_number, conversation_id],
  );
}

export function resume_delivery_pending(sql: ReadSql, attempt_id: number): boolean {
  return (
    sql.get(
      'SELECT 1 FROM deploy_interruptions d JOIN deploy_interruption_deliveries x USING(interruption_id) ' +
        "WHERE d.resume_attempt_id=? AND x.status='intent' LIMIT 1",
      [attempt_id],
    ) !== undefined
  );
}

/** Only the Ticket core calls this, when it replaces an opener that did not reach the Worker. */
export function replace_resume_attempt(tx: TransactionSql, before: number, after: number): void {
  if (resume_delivery_pending(tx, before)) return;
  tx.run(
    "UPDATE deploy_interruptions SET resume_attempt_id=? WHERE resume_attempt_id=? AND recovery_state='awaiting_action'",
    [after, before],
  );
}
