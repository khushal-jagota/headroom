/** Ticket completion, deletion and physical workspace ownership. */
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { WorkspaceIdentity, WorkspaceState } from './contracts.ts';
import type { TicketChange } from '../tickets/core/apply.ts';

export function ticket_id_for_conversation(sql: ReadSql, conversation_id: string): string | null {
  return (
    sql.get<{ ticket_id: string }>(
      'SELECT ticket_id FROM ticket_conversations WHERE conversation_id=? UNION ALL ' +
        'SELECT id FROM tickets WHERE conversation_id=? UNION ALL ' +
        'SELECT ticket_id FROM ticket_workspace_conversations WHERE conversation_id=? LIMIT 1',
      [conversation_id, conversation_id, conversation_id],
    )?.ticket_id ?? null
  );
}
export function read_workspace_states_for_tickets(
  sql: ReadSql,
  ids: readonly string[],
): WorkspaceState[] {
  if (!ids.length) return [];
  return sql
    .all<{ ticket_id: string; done_at: number | null; deleted: number }>(
      `WITH requested AS (SELECT value AS id FROM json_each(?))
     SELECT id AS ticket_id,done_at,0 AS deleted FROM tickets WHERE id IN requested
     UNION ALL SELECT ticket_id,NULL,1 FROM ticket_workspace_deletions WHERE ticket_id IN requested`,
      [JSON.stringify(ids)],
    )
    .map((row) => ({ ...row, deleted: Boolean(row.deleted) }));
}

export function register_workspace(
  sql: TransactionSql,
  ticket_id: string,
  conversation_id: string,
  identity: WorkspaceIdentity,
): void {
  sql.run(
    'INSERT INTO ticket_workspace_conversations (conversation_id,ticket_id,machine_id,workspace_id) VALUES(?,?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET machine_id=excluded.machine_id,workspace_id=excluded.workspace_id',
    [conversation_id, ticket_id, identity.machine_id, identity.workspace_id],
  );
}
/** One activity read per batch, including work on another machine's copy of the files. */
export function busy_workspace_tickets(sql: ReadSql): Set<string> {
  const rows = sql.all<{ ticket_id: string }>(
    `WITH busy AS (
      SELECT conversation_id FROM conversation_lifecycle_facts
      WHERE (kind='turn' AND status IN ('intent','running','unknown'))
      OR (kind='attempt' AND status='intent')
      OR (kind='request' AND status IN ('pending','answering'))
      UNION SELECT conversation_id FROM conversation_background_tasks
    )
    SELECT ticket_id FROM ticket_worker_setups
    UNION ALL SELECT ticket_id FROM ticket_step_attempts WHERE state='active'
    UNION ALL SELECT ticket_id FROM ticket_workspace_conversations WHERE conversation_id IN busy
    UNION ALL SELECT ticket_id FROM ticket_conversations WHERE conversation_id IN busy
    UNION ALL SELECT id FROM tickets WHERE conversation_id IN busy
    UNION ALL SELECT json_extract(owner.value,'$[1]') FROM conversations c
    JOIN json_each(c.identity_environment_variables) owner ON json_extract(owner.value,'$[0]')='PLAN_TICKET_ID'
    WHERE c.conversation_id IN busy`,
  );
  return new Set(rows.map((row) => row.ticket_id));
}
export function can_clean_workspace(sql: ReadSql, expected: WorkspaceState): boolean {
  const current = read_workspace_states_for_tickets(sql, [expected.ticket_id])[0];
  return (
    current !== undefined &&
    current.done_at === expected.done_at &&
    current.deleted === expected.deleted &&
    (current.deleted || current.done_at !== null) &&
    !busy_workspace_tickets(sql).has(expected.ticket_id)
  );
}

/** Deletion outlives the Ticket. An unknown folder must never count as a deletion. */
export function observe_ticket_workspace(tx: TransactionSql, change: TicketChange): void {
  for (const { ticket_id, before, after } of change.tickets) {
    if (after === null) {
      if (before !== null)
        tx.run('INSERT INTO ticket_workspace_deletions(ticket_id) VALUES(?)', [ticket_id]);
      continue;
    }
    if (before === null) {
      tx.run('DELETE FROM ticket_workspace_deletions WHERE ticket_id=?', [ticket_id]);
      tx.run(
        'INSERT INTO ticket_workspace_fields SELECT ?, fields.key, 1, length(CAST(fields.value AS BLOB)) FROM json_each(?) fields',
        [ticket_id, after.field_values],
      );
      continue;
    }
    if (before.field_values !== after.field_values) {
      tx.run(
        'INSERT INTO ticket_workspace_fields SELECT ?, fields.key, 1, length(CAST(fields.value AS BLOB)) ' +
          'FROM json_each(?) fields LEFT JOIN json_each(?) prior ON prior.key=fields.key WHERE prior.value IS NOT fields.value ' +
          'ON CONFLICT(ticket_id,field) DO UPDATE SET revision=revision+1,byte_count=excluded.byte_count',
        [ticket_id, after.field_values, before.field_values],
      );
      tx.run(
        'UPDATE ticket_workspace_fields SET revision=revision+1,byte_count=0 WHERE ticket_id=? AND field IN ' +
          '(SELECT prior.key FROM json_each(?) prior WHERE NOT EXISTS (SELECT 1 FROM json_each(?) next WHERE next.key=prior.key))',
        [ticket_id, before.field_values, after.field_values],
      );
    }
  }
}
