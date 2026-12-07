/**
 * Turn rules: who may start a turn in a Ticket's conversation, and which changes stop a turn
 * that is running. Both are pure. The conversation record asks the first through the
 * `may_start_turn` hook (`tickets/data/index.ts`), and the needs observer reads the second.
 */
import type { Principal } from '../../../core/contracts.ts';

export interface TurnFacts {
  readonly is_terminal: boolean;
  readonly is_backlogged: boolean;
  /** An unfinished Ticket blocks this one. */
  readonly is_blocked: boolean;
}
export type TurnRefusal = 'ticket_is_done' | 'ticket_is_backlogged' | 'ticket_is_blocked';

/** What a refusal says after "the Ticket", for the sender that it refused. */
export const TURN_REFUSAL_TEXT: Readonly<Record<TurnRefusal, string>> = {
  ticket_is_done: 'is Done',
  ticket_is_backlogged: 'is in the backlog',
  ticket_is_blocked: 'is blocked',
};

/**
 * The owner always gets through. The Chief, Managers, other Tickets and Panels itself (no sender,
 * such as an idle compaction) are refused, with the reason, while the Ticket is Done or
 * backlogged. A block stops new work, not a message sent on purpose: while it lasts, only other
 * Tickets and Panels itself are refused.
 */
export function may_start_turn(facts: TurnFacts, sender: Principal | null): TurnRefusal | null {
  if (sender?.kind === 'owner') return null;
  if (facts.is_terminal) return 'ticket_is_done';
  if (facts.is_backlogged) return 'ticket_is_backlogged';
  if (facts.is_blocked && sender?.kind !== 'chief' && sender?.kind !== 'manager')
    return 'ticket_is_blocked';
  return null;
}

export type TicketChange =
  | 'send_back'
  | 'done'
  | 'restart_worker'
  | 'move'
  | 'delete'
  | 'backlog'
  | 'block'
  | 'accept'
  | 'ceiling_edit'
  | 'holder_edit';

/**
 * A change that replaces the turn's work stops it: a send back (its note supersedes the turn),
 * Done, a restart, a move and a delete. Backlog, a block, an accept (an auto-accept runs inside
 * the Worker's own turn) and ceiling or holder edits let the turn finish.
 */
const STOPS_LIVE_TURN: Readonly<Record<TicketChange, boolean>> = {
  send_back: true,
  done: true,
  restart_worker: true,
  move: true,
  delete: true,
  backlog: false,
  block: false,
  accept: false,
  ceiling_edit: false,
  holder_edit: false,
};

export function stops_live_turn(change: TicketChange): boolean {
  return STOPS_LIVE_TURN[change];
}
