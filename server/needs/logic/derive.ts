/**
 * The rule set: the needs one Ticket must have now. Pure. Each key holds the kind, the Ticket and
 * the occasion that caused it, so a need for an occasion never repeats, and a new occasion is a
 * new key.
 */
import type { Principal } from '../../core/contracts.ts';
import type { DerivedNeed } from '../contracts.ts';

export interface TicketNeedFacts {
  readonly ticket_id: string;
  readonly title: string;
  /** The field of the parked proposal, or null. */
  readonly parked_field: string | null;
  readonly holder: Principal;
  /** The Manager or the Chief that supervises the Ticket, when it can receive a notice. */
  readonly supervisor: Principal | null;
  /** The holder is a Manager that exists, or the Chief. */
  readonly holder_can_receive: boolean;
  readonly open_attempt: {
    readonly attempt_id: number;
    readonly state: string;
    readonly error_reason: string | null;
    readonly opener_message_id: string | null;
    readonly resumed_by_message: boolean;
    readonly compacted_through_sequence: number | null;
  } | null;
  /** The latest closed attempt: the one whose turn can still run after it closed. */
  readonly last_closed_attempt_id: number | null;
}

/**
 * A review notice is keyed by the parked field and its holder, not by the proposal id. A Worker
 * that files again over its own parked proposal keeps the notice that already went. A decision or
 * send back ends the key, so the next filing is a new notice.
 */
export function review_notice_key(ticket_id: string, parked_field: string, holder: Principal) {
  return `review_notice:${ticket_id}:${parked_field}:${holder.kind}:${holder.id}`;
}

export function step_opener_key(ticket_id: string, attempt_id: number): string {
  return `step_opener:${ticket_id}:${attempt_id}`;
}

/** The attempt states whose stage work a step opener carries. */
export const STEP_ATTEMPT_STATES = ['queued', 'active', 'waiting'];

export function derive_ticket_needs(facts: TicketNeedFacts): DerivedNeed[] {
  const needs: DerivedNeed[] = [];
  // An open attempt carries its stage's work into the Worker's conversation.
  if (facts.open_attempt !== null && STEP_ATTEMPT_STATES.includes(facts.open_attempt.state))
    needs.push({
      need_key: step_opener_key(facts.ticket_id, facts.open_attempt.attempt_id),
      kind: 'step_opener',
      recipient: { kind: 'ticket', id: facts.ticket_id },
      summary: null,
    });
  // A parked proposal: its holder reviews it. The owner has no conversation, so an owner review
  // is attention, not a need.
  if (
    facts.parked_field !== null &&
    (facts.holder.kind === 'manager' || facts.holder.kind === 'chief') &&
    facts.holder_can_receive
  )
    needs.push({
      need_key: review_notice_key(facts.ticket_id, facts.parked_field, facts.holder),
      kind: 'review_notice',
      recipient: facts.holder,
      summary: `Ticket \`${facts.ticket_id}\` (${facts.title}) filed a proposal for \`${facts.parked_field}\`.`,
    });
  // A compaction during the step's turn: the Worker hears once what it lost. The need lasts while
  // the attempt is open, so a sent notice stays done. When to send is the mover's choice.
  if (
    facts.open_attempt !== null &&
    (facts.open_attempt.state === 'active' || facts.open_attempt.state === 'waiting') &&
    facts.open_attempt.compacted_through_sequence !== null
  )
    needs.push({
      need_key: `memory_notice:${facts.ticket_id}:${facts.open_attempt.attempt_id}:${facts.open_attempt.compacted_through_sequence}`,
      kind: 'memory_notice',
      recipient: { kind: 'ticket', id: facts.ticket_id },
      summary: null,
    });
  // An errored attempt: its supervisor hears of it once.
  const attempt = facts.open_attempt;
  if (attempt?.state === 'errored' && facts.supervisor !== null)
    needs.push({
      need_key: `error_alert:${facts.ticket_id}:${attempt.attempt_id}`,
      kind: 'error_alert',
      recipient: facts.supervisor,
      summary: `Ticket \`${facts.ticket_id}\` (${facts.title}) entered the explicit worker-error state: ${attempt.error_reason ?? 'unknown'}.`,
    });
  return needs;
}
