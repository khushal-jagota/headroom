/** The words a decision sends the Worker. They travel on the attempt the decision opens. */
import { PlannerError, type Principal } from '../../core/contracts.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import type { Ticket } from '../contracts.ts';
import { validate_revision_guidance } from '../logic/admission.ts';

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
  options: { action: string; field: string; principal: Principal; message: string | null },
): string {
  const label =
    ticket.workflow.fields.find((value) => value.id === options.field)?.label ?? options.field;
  return (
    `${actor_name(sql, options.principal)} ${options.action} the ${label} proposal` +
    (options.message ? ` with this note:\n${options.message}` : '.')
  );
}
