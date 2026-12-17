/** Cleanup clocks and physical Ticket workspace registrations. */
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { WorkspaceIdentity, WorkspaceState } from './contracts.ts';
import { read_worker_setup } from './worker_setup.ts';
import type { TicketChange } from '../tickets/core/apply.ts';

type StateRow = { ticket_id: string; ended_at: number | null; deleted: number };
function state(row: StateRow): WorkspaceState {
  return { ...row, deleted: Boolean(row.deleted) };
}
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
export function read_workspace_states(sql: ReadSql): Map<string, WorkspaceState> {
  return new Map(
    sql
      .all<StateRow>('SELECT ticket_id,ended_at,deleted FROM ticket_workspace_lifecycle')
      .map((row) => [row.ticket_id, state(row)]),
  );
}
export function read_workspace_states_for_tickets(
  sql: ReadSql,
  ids: readonly string[],
): WorkspaceState[] {
  if (ids.length === 0) return [];
  return sql
    .all<StateRow>(
      `SELECT ticket_id,ended_at,deleted FROM ticket_workspace_lifecycle WHERE ticket_id IN (${ids.map(() => '?').join(',')})`,
      ids,
    )
    .map(state);
}
export function ensure_workspace_activity(
  sql: TransactionSql,
  ticket_id: string,
  now: number,
): WorkspaceState {
  sql.run(
    'UPDATE ticket_workspace_lifecycle SET ended_at=? WHERE ticket_id=? AND ended_at IS NOT NULL AND deleted=0',
    [now, ticket_id],
  );
  const current = read_workspace_states_for_tickets(sql, [ticket_id])[0];
  if (!current) throw new Error(`Unknown Ticket workspace: ${ticket_id}`);
  return current;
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
function has_workspace_activity(sql: ReadSql, ticket_id: string): boolean {
  return (
    sql.get(
      `SELECT 1 FROM conversations c JOIN json_each(c.identity_environment_variables) owner
    ON json_extract(owner.value,'$[0]')='PLAN_TICKET_ID'
    WHERE json_extract(owner.value,'$[1]')=? AND (EXISTS(
    SELECT 1 FROM conversation_lifecycle_facts f WHERE f.conversation_id=c.conversation_id
    AND ((f.kind='turn' AND f.status IN ('intent','running','unknown'))
    OR (f.kind='attempt' AND f.status='intent')
    OR (f.kind='request' AND f.status IN ('pending','answering')))) OR EXISTS(
    SELECT 1 FROM conversation_background_tasks b WHERE b.conversation_id=c.conversation_id)) LIMIT 1`,
      [ticket_id],
    ) !== undefined
  );
}
export function can_clean_workspace(sql: ReadSql, expected: WorkspaceState): boolean {
  const current = read_workspace_states_for_tickets(sql, [expected.ticket_id])[0];
  if (
    !current ||
    current.ended_at !== expected.ended_at ||
    current.deleted !== expected.deleted ||
    (!expected.deleted && expected.ended_at === null)
  )
    return false;
  return (
    sql.get("SELECT 1 FROM ticket_step_attempts WHERE ticket_id=? AND state='active'", [
      expected.ticket_id,
    ]) === undefined &&
    read_worker_setup(sql, expected.ticket_id) === null &&
    !has_workspace_activity(sql, expected.ticket_id)
  );
}

const TERMINAL_STAGE = `EXISTS (SELECT 1 FROM json_each(?, '$.stages') AS stage
  WHERE json_extract(stage.value, '$.id') = ? AND json_extract(stage.value, '$.is_terminal') = 1)`;

/**
 * The `apply()` observer that keeps the workspace cleanup clock and the field revisions. A Ticket
 * that ends starts its clock, a deleted one is marked, and each changed field takes a new
 * revision with its size.
 */
export function observe_ticket_workspace(tx: TransactionSql, change: TicketChange): void {
  for (const { ticket_id, before, after } of change.tickets) {
    if (after === null) {
      if (before !== null)
        tx.run(
          'INSERT INTO ticket_workspace_lifecycle(ticket_id,ended_at,deleted) VALUES(?,unixepoch(),1) ' +
            'ON CONFLICT(ticket_id) DO UPDATE SET ended_at=COALESCE(ended_at,unixepoch()),deleted=1',
          [ticket_id],
        );
      continue;
    }
    if (before === null) {
      tx.run(
        `INSERT INTO ticket_workspace_lifecycle(ticket_id,ended_at,deleted) VALUES (?, CASE WHEN ${TERMINAL_STAGE} THEN ? ELSE NULL END, 0) ` +
          'ON CONFLICT(ticket_id) DO UPDATE SET ended_at=excluded.ended_at,deleted=0',
        [ticket_id, after.workflow_json, after.stage, after.updated_at],
      );
      tx.run(
        'INSERT INTO ticket_workspace_fields SELECT ?, fields.key, 1, length(CAST(fields.value AS BLOB)) FROM json_each(?) fields',
        [ticket_id, after.field_values],
      );
      continue;
    }
    if (before.stage !== after.stage || before.workflow_json !== after.workflow_json)
      tx.run(
        `UPDATE ticket_workspace_lifecycle SET ended_at=CASE WHEN ${TERMINAL_STAGE} THEN COALESCE(ended_at,?) ELSE NULL END,deleted=0 WHERE ticket_id=?`,
        [after.workflow_json, after.stage, after.updated_at, ticket_id],
      );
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
