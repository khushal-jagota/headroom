import { legacyActor, PlannerError, type Principal } from '../../core/contracts.ts';
import {
  BRIEF_FIELD_ID,
  NEEDS_BRIEF_STAGE_ID,
  RETIRED_WORKER_TYPES,
  type WorkflowDefinition,
} from '../../worker_types/contracts.ts';
import type { DecisionCommand, PendingTicketProposal } from '../contracts.ts';
export function validate_manager(manager: Principal): void {
  if (!['chief', 'manager'].includes(manager.kind))
    throw new PlannerError('validation', 'manager must name Chief or a Manager');
}
export function require_creatable_worker_type(worker_type: string): void {
  if (RETIRED_WORKER_TYPES.has(worker_type))
    throw new PlannerError('validation', 'Worker type is retired');
}
export function validate_creation_ceiling(ceiling: string): void {
  if (ceiling === 'done')
    throw new PlannerError(
      'validation',
      'A new Ticket cannot use Done as its ceiling. Choose an earlier stage.',
    );
}
// A Brief from a different Ticket needs its source. A later proposal by the
// new Ticket's own Worker still uses the ordinary 'worker' label.
const SOURCE_TICKET = 'ticket:';
export function brief_author(creator: Principal): string {
  return creator.kind === 'ticket' ? SOURCE_TICKET + creator.id : legacyActor(creator);
}
export function brief_from_another_ticket(proposal: PendingTicketProposal | null): boolean {
  return proposal?.field === BRIEF_FIELD_ID && proposal.proposed_by.startsWith(SOURCE_TICKET);
}
export function validate_worker_creation(
  brief: string | null | undefined,
  ceiling: string,
  manager: string | null,
  supervisor: string | null,
): void {
  if (!brief?.trim()) throw new PlannerError('validation', 'A Worker must supply a written Brief.');
  if (ceiling !== NEEDS_BRIEF_STAGE_ID)
    throw new PlannerError('validation', 'A Worker must leave the ceiling at Brief.');
  if (manager !== null && manager !== supervisor)
    throw new PlannerError(
      'agent_forbidden',
      'A Worker can assign a Ticket only to the Chief or its own Manager.',
    );
}
export function validate_title(title: string, max_chars: number): void {
  if (!title) throw new PlannerError('validation', 'title must be non-empty');
  if (title.split(' ').filter(Boolean).length > 6)
    throw new PlannerError('validation', 'A Ticket title must have at most 6 words.');
  const length = Array.from(title).length;
  if (length > max_chars)
    throw new PlannerError('title_too_long', `title exceeds ${max_chars} characters`, {
      length,
      max: max_chars,
    });
}
export function validate_deadline(deadline: string | null): void {
  if (deadline === null) return;
  let valid = false;
  const calendar = /^(?:\d{8}|\d{4}-\d{2}-\d{2})$/.test(deadline);
  if (calendar) {
    const compact = deadline.replace(/-/g, ''),
      y = Number(compact.slice(0, 4)),
      m = Number(compact.slice(4, 6)),
      d = Number(compact.slice(6));
    const date = new Date(0);
    date.setUTCFullYear(y, m - 1, d);
    valid =
      y >= 1 &&
      date.getUTCFullYear() === y &&
      date.getUTCMonth() === m - 1 &&
      date.getUTCDate() === d;
  } else {
    const week = /^(?:(\d{4})-W(\d{2})(?:-([1-7]))?|(\d{4})W(\d{2})([1-7])?)$/.exec(deadline);
    if (week) {
      const y = Number(week[1] ?? week[4]),
        w = Number(week[2] ?? week[5]),
        day = Number(week[3] ?? week[6] ?? 1);
      const jan = new Date(0);
      jan.setUTCFullYear(y, 0, 1);
      const weekday = (jan.getUTCDay() + 6) % 7;
      const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
      const weeks = weekday === 3 || (weekday === 2 && leap) ? 53 : 52;
      const jan4 = new Date(0);
      jan4.setUTCFullYear(y, 0, 4);
      jan4.setUTCDate(4 - ((jan4.getUTCDay() + 6) % 7) + (w - 1) * 7 + day - 1);
      valid = y >= 1 && w >= 1 && w <= weeks && jan4.getUTCFullYear() <= 9999;
    }
  }
  if (!valid) throw new PlannerError('validation', 'deadline must be an ISO date', { deadline });
}
export function validate_body(body: string, what: string): void {
  if (!body) throw new PlannerError('validation', `${what} must be non-empty`);
}
export function has_revision_attachments(command: DecisionCommand): boolean {
  return (
    command.decision === 'send_back' && command.field !== 'brief' && !!command.attachments?.length
  );
}
export function validate_revision_guidance(message: string): void {
  validate_body(message, 'revision guidance');
}
