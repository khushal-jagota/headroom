/** Cleanup clocks and physical Ticket workspace registrations. */
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { WorkspaceIdentity, WorkspaceState } from './contracts.ts';
import { read_worker_setup } from './worker_setup.ts';

type StateRow = { ticket_id: string; ended_at: number | null; deleted: number };
function state(row: StateRow): WorkspaceState {
  return { ...row, deleted: Boolean(row.deleted) };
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
    expected.ended_at === null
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
