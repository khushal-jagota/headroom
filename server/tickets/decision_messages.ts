/** Immutable decisions share the transaction that settles their proposal. */
import { createHash } from 'node:crypto';
import { PlannerError, type Principal } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { Ticket } from './contracts.ts';
import { validate_revision_guidance } from './logic/admission.ts';
import { stringify_python_json } from '../core/http/numeric_json.ts';

export function validate_request(
  message: string | null,
  revision: number | bigint | null,
  decision_id: string | null,
): void {
  if (message !== null) validate_revision_guidance(message);
  if (
    revision !== null &&
    ((typeof revision !== 'bigint' && !Number.isInteger(revision)) || revision <= 0)
  )
    throw new PlannerError('validation', 'expected_proposal_revision must be a positive integer');
  if (decision_id !== null && (!decision_id.trim() || Array.from(decision_id).length > 200))
    throw new PlannerError('validation', 'decision_id must contain 1 to 200 characters');
}
export function request_json(principal: Principal, values: Record<string, unknown>): string {
  // Stable decision fingerprints sort every object level, including the next holder.
  return stringify_python_json(
    { sender_kind: principal.kind, sender_id: principal.id, ...values },
    { sort_keys: true, compact: true, ensure_ascii: false },
  );
}
export function is_replay(sql: ReadSql, decision_id: string | null, request: string): boolean {
  if (decision_id === null) return false;
  const row = sql.get<{ request_json: string }>(
    'SELECT request_json FROM ticket_decision_messages WHERE decision_id=?',
    [decision_id],
  );
  if (!row) return false;
  if (row.request_json !== request)
    throw new PlannerError('validation', 'decision_id already names a different decision');
  return true;
}
export function actor_name(sql: ReadSql, principal: Principal): string {
  if (principal.kind === 'owner') return 'User';
  if (principal.kind === 'chief') return 'Chief';
  if (principal.kind === 'manager') {
    const row = sql.get<{ title: string }>('SELECT title FROM managers WHERE id=?', [principal.id]);
    return row ? `Manager ${row.title}` : 'Manager';
  }
  return 'Worker';
}
export function save(
  sql: TransactionSql,
  ticket: Ticket,
  options: {
    action: string;
    field: string;
    principal: Principal;
    message: string | null;
    decision_id: string | null;
    request: string;
    now: number;
  },
): void {
  const identity =
    options.decision_id ??
    `legacy:${ticket.id}:${ticket.pending_proposal_revision}:${options.action}`;
  const label =
    ticket.workflow.fields.find((value) => value.id === options.field)?.label ?? options.field;
  const text =
    `${actor_name(sql, options.principal)} ${options.action} the ${label} proposal` +
    (options.message ? ` with this note:\n${options.message}` : '.');
  const sender_message_id =
    'ticket_decision_' + createHash('sha256').update(identity).digest('hex');
  sql.run(
    'INSERT INTO ticket_decision_messages (decision_id,ticket_id,action,field,proposal_revision,sender_kind,sender_id,request_json,message,model_text,created_at,sender_message_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    [
      identity,
      ticket.id,
      options.action,
      options.field,
      ticket.pending_proposal_revision,
      options.principal.kind,
      options.principal.id,
      options.request,
      options.message,
      text,
      options.now,
      sender_message_id,
    ],
  );
}
// A combined step has one receipt. Each decision retains a unique durable alias.
export function receipt_sender_message_id(sender_message_id: string): string {
  return sender_message_id.split('|decision|', 1)[0]!;
}
/**
 * A note waits for the next step opener, has been sent inside one, or is closed. Whether a sent
 * note reached the agent is its opener's outcome, which the recipient ledger holds. The ledger
 * drops a settled row after a week. By then a refused or discarded opener has returned its notes
 * to waiting, so a sent note without a row was delivered.
 */
const OPENER_LEDGER_STATE =
  '(SELECT r.state FROM recipient_deliveries r WHERE r.submission_id=m.conversation_id||' +
  "':'||CASE WHEN instr(m.sender_message_id,'|decision|')>0 THEN " +
  "substr(m.sender_message_id,1,instr(m.sender_message_id,'|decision|')-1) " +
  'ELSE m.sender_message_id END)';
/**
 * Sent notes whose opener settled without reaching the agent for certain: uncertain, or a
 * refusal or drop that did not return them. They hold the next step back, and only a restart
 * resolves them, so the Ticket shows each one.
 */
export function unresolved_notes(
  sql: ReadSql,
  ticket_id: string,
): { decision_id: string; status: string; message: string }[] {
  return sql.all(
    `SELECT m.decision_id,${OPENER_LEDGER_STATE} AS status,m.model_text AS message FROM ticket_decision_messages m ` +
      `WHERE m.ticket_id=? AND m.travel_state='sent' AND ${OPENER_LEDGER_STATE} IN ('uncertain','refused','discarded') ` +
      'ORDER BY m.created_at,m.rowid',
    [ticket_id],
  );
}
/** A sent note whose opener has no outcome yet, or an uncertain one, holds the next step back. */
export function has_note_without_outcome(sql: ReadSql, ticket_id: string): boolean {
  return (
    sql.get(
      'SELECT 1 FROM ticket_decision_messages m ' +
        `WHERE m.ticket_id=? AND m.travel_state='sent' AND ${OPENER_LEDGER_STATE}!='delivered' LIMIT 1`,
      [ticket_id],
    ) !== undefined
  );
}
/** A note is undelivered while it waits, or while its opener's outcome is not delivered. */
export function has_undelivered(sql: ReadSql, ticket_id: string): boolean {
  return (
    sql.get(
      "SELECT 1 FROM ticket_decision_messages m WHERE m.ticket_id=? AND (m.travel_state='waiting' OR " +
        `(m.travel_state='sent' AND ${OPENER_LEDGER_STATE}!='delivered')) LIMIT 1`,
      [ticket_id],
    ) !== undefined
  );
}
/** After a restart, every sent note that did not reach the agent travels with the next opener. */
export function rearm_after_restart(sql: TransactionSql, ticket_id: string): void {
  sql.run(
    "UPDATE ticket_decision_messages AS m SET travel_state='waiting',conversation_id=NULL " +
      `WHERE m.ticket_id=? AND m.travel_state='sent' AND ${OPENER_LEDGER_STATE}!='delivered'`,
    [ticket_id],
  );
}
