/** The words a decision sends the Worker. They travel on the attempt the decision opens. */
import { PlannerError, type Principal } from '../../core/contracts.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import type { Ticket } from '../contracts.ts';
import { validate_revision_guidance } from '../logic/admission.ts';
import { gating_field } from '../logic/rules/stages.ts';

export function validate_request(message: string | null, proposal_id: number | bigint): void {
  if (message !== null) validate_revision_guidance(message);
  if ((typeof proposal_id !== 'bigint' && !Number.isInteger(proposal_id)) || proposal_id <= 0)
    throw new PlannerError('validation', 'proposal_id must be a positive integer');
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
/** "User sent back the Plan proposal with this note: …", as the next opener says it. */
export function note_text(
  sql: ReadSql,
  ticket: Ticket,
  options: {
    action: string;
    field: string;
    principal: Principal;
    message: string | null;
    proposal_id?: number | bigint;
  },
): string {
  const label =
    ticket.workflow.fields.find((value) => value.id === options.field)?.label ?? options.field;
  return (
    `${actor_name(sql, options.principal)} ${options.action} the ${label} proposal` +
    (options.proposal_id === undefined ? '' : ` #${options.proposal_id}`) +
    (options.message ? ` with this note:\n${options.message}` : '.')
  );
}

export interface SendBack {
  readonly operation_id: string;
  readonly field: string;
  readonly proposal_id: number;
  readonly actor: Principal;
  readonly actor_label: string;
  readonly message: string | null;
  readonly attachment_count: number;
}

/** The current gate's newest applied send-back, even when it supersedes a reason without one. */
export function latest_send_back(sql: ReadSql, ticket: Ticket): SendBack | null {
  const field = gating_field(ticket.workflow, ticket.stage);
  if (field === null) return null;
  const row = sql.get<{
    operation_id: string;
    actor_kind: Principal['kind'];
    actor_id: string;
    proposal_id: number | bigint;
    message: string | null;
    attachment_count: number;
  }>(
    "SELECT operation_id,actor_kind,actor_id,COALESCE(json_extract(command_json,'$.proposal_id')," +
      "json_extract(command_json,'$.expected_proposal_revision')) AS proposal_id," +
      "json_extract(command_json,'$.message') AS message,json_array_length(command_json,'$.attachments') AS attachment_count " +
      "FROM api_operations WHERE ticket_id=? AND json_extract(command_json,'$.field')=? " +
      "AND json_extract(receipt_json,'$.decision')='send_back' AND json_extract(receipt_json,'$.outcome')='applied' " +
      'ORDER BY proposal_id DESC,rowid DESC LIMIT 1',
    [ticket.id, field],
  );
  if (row === undefined) return null;
  const actor = { kind: row.actor_kind, id: row.actor_id } as Principal;
  return {
    operation_id: row.operation_id,
    field,
    proposal_id: Number(row.proposal_id),
    actor,
    actor_label: actor_name(sql, actor),
    message: row.message,
    attachment_count: row.attachment_count ?? 0,
  };
}

export function has_feedback(decision: SendBack | null): decision is SendBack {
  return decision !== null && (decision.message !== null || decision.attachment_count > 0);
}
