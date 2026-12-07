/**
 * The Ticket core door. Every change to a Ticket goes through `apply()`, inside the caller's
 * SQLite transaction. Each intent names one change, and its writer in `tickets/data/` holds the
 * rules for it. Nothing outside `tickets/core/` and `tickets/data/` writes a Ticket table: the
 * writer guard in `tests/ticket_behavior/writer_guard.test.ts` proves it.
 *
 * After the writer, `apply()` hands the change list to each observer, in order, in the same
 * transaction. The change list names the intent, every Ticket it changed and its time. Each
 * intent says which Tickets it names. A writer that also changes another Ticket, such as a
 * blocker that reaches Done, adds that Ticket itself. Observers follow from the change list:
 * no writer calls them.
 *
 * A Ticket change always emits the change signal, even inside a silent write of the conversation
 * record, so the mover and the screens see it.
 *
 * Reads do not need the door. Read a Ticket with the read functions of `tickets/data/`.
 */
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { announce_change_after_commit } from '../../core/database/index.ts';
import { observe_ticket_attention } from '../../notifications/attention.ts';
import * as data from '../data/index.ts';
import * as blocks from '../data/blocks.ts';
import * as step_attempts from '../data/step_attempts.ts';
import { collect_changed_tickets } from '../data/changed_tickets.ts';
import * as decide from './decide.ts';
import { reconcile_ticket_needs } from '../../needs/data.ts';
import { stops_live_turn, type TicketChange as TurnChange } from '../logic/rules/turns.ts';
import type { DecisionOperationResponse } from '../contracts.ts';

type Writer = (tx: TransactionSql, ...rest: never[]) => unknown;
type Rest<F> = F extends (tx: TransactionSql, ...rest: infer R) => unknown ? R : never;
type Named = { ticket_ids: readonly string[]; now: number };

/** One intent: its writer, and the Tickets and time it names, read after the write. */
function intent<F extends Writer>(
  write: F,
  named: (args: Rest<F>, result: ReturnType<F>, sql: ReadSql) => Named,
) {
  return { write, named };
}
/** The one Ticket and time of a writer called as `(tx, ticket_id, { now, ... })`. */
const ticket_and_options = ([id, o]: readonly [string, { now: number }, ...unknown[]]): Named => ({
  ticket_ids: [id],
  now: o.now,
});
function attempt_ticket(sql: ReadSql, attempt_id: number): string[] {
  const row = sql.get<{ ticket_id: string }>(
    'SELECT ticket_id FROM ticket_step_attempts WHERE attempt_id=?',
    [attempt_id],
  );
  return row ? [row.ticket_id] : [];
}
const INTENTS = {
  // A Ticket's life.
  create: intent(data.create_ticket, ([o], ticket) => ({ ticket_ids: [ticket.id], now: o.now })),
  propose: intent(data.file_proposal_with_stage, ticket_and_options),
  decide: intent(decide.apply, ([id, , , , now]) => ({ ticket_ids: [id], now })),
  edit: intent(data.edit_ticket, ticket_and_options),
  backlog: intent(data.set_ticket_backlog, ticket_and_options),
  classify: intent(data.classify_ticket, ticket_and_options),
  unclassify: intent(data.unclassify_ticket, ticket_and_options),
  block: intent(blocks.add_ticket_block, ([blocking, blocked, now]) => ({
    ticket_ids: [blocking, blocked],
    now,
  })),
  unblock: intent(blocks.remove_ticket_block, ([blocking, blocked, now]) => ({
    ticket_ids: [blocking, blocked],
    now,
  })),
  move: intent(data.move_ticket, ticket_and_options),
  delete: intent(data.delete_ticket, ticket_and_options),
  manager_project_changed: intent(data.touch_manager_tickets, ([manager_id, now], _, sql) => ({
    ticket_ids: sql
      .all<{ id: string }>('SELECT id FROM tickets WHERE manager_id=? ORDER BY id', [manager_id])
      .map((row) => row.id),
    now,
  })),
  // The Worker's launch settings and conversation link.
  employee_configuration: intent(data.write_employee_configuration, ticket_and_options),
  conversation_started: intent(data.write_ticket_conversation_start, ticket_and_options),
  conversation_start_removed: intent(data.remove_ticket_conversation_start, ticket_and_options),
  conversation_link_cleared: intent(data.clear_ticket_conversation_link, ticket_and_options),
  last_chosen_configuration: intent(
    data.write_ticket_last_chosen_configuration,
    ticket_and_options,
  ),
  // Step Attempts: the mover's starts, opener outcomes, runner reports, restart and recovery.
  start_step: intent(data.start_queued_step, ticket_and_options),
  opener_dispatched: intent(step_attempts.opener_dispatched, ([attempt_id, now], _, sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  opener_not_sent: intent(step_attempts.opener_not_sent, ([attempt_id, now], _, sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  opener_outcome: intent(step_attempts.settle_opener, ([attempt_id, , now], _, sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  unsent_openers_released: intent(step_attempts.release_unsent_openers, ([now], ticket_ids) => ({
    ticket_ids,
    now,
  })),
  step_failed: intent(step_attempts.fail_attempt, ([ticket_id, , , now]) => ({
    ticket_ids: [ticket_id],
    now,
  })),
  // The agent runner's reports on the turn an attempt follows, each stamped with the attempt.
  attempt_started: intent(step_attempts.attempt_started, ([attempt_id, , now], _, sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  attempt_waiting: intent(step_attempts.attempt_waiting, ([attempt_id, , now], _, sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  attempt_failed: intent(step_attempts.attempt_failed, ([attempt_id, , , now], _, sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  conversation_compacted: intent(
    step_attempts.conversation_compacted,
    ([attempt_id, , , now], _, sql) => ({ ticket_ids: attempt_ticket(sql, attempt_id), now }),
  ),
  attempt_interrupted: intent(
    step_attempts.attempt_interrupted,
    ([attempt_id, , , now], _, sql) => ({ ticket_ids: attempt_ticket(sql, attempt_id), now }),
  ),
  // Delivery proved that the old Worker stopped.
  worker_restarted: intent(data.restart_worker_step, ticket_and_options),
} as const;

type Intents = typeof INTENTS;
export type TicketIntent = keyof Intents;

/** What one `apply()` changed. Each Ticket appears once. */
export interface TicketChange {
  readonly intent: TicketIntent;
  readonly ticket_ids: readonly string[];
  readonly now: number;
  /** The change stops a turn that is running in the Ticket's conversation (`turns.ts`). */
  readonly stops_live_turn: boolean;
}
export type TicketObserver = (tx: TransactionSql, change: TicketChange) => void;

/** The needs the rule set derives, for each Ticket the change touched. */
const observe_ticket_needs: TicketObserver = (tx, change) => {
  for (const ticket_id of change.ticket_ids)
    reconcile_ticket_needs(tx, ticket_id, change.now, {
      stops_live_turn: change.stops_live_turn,
    });
};

/**
 * The turn rule's name for what an intent did, when a decision did it in this call. A replayed
 * decision returns its saved receipt and changes nothing. Restart, move and delete stop their
 * conversation through their own paths, so the mover has nothing to carry for them.
 */
function turn_change(intent: TicketIntent, result: unknown): TurnChange | null {
  if (intent !== 'decide') return null;
  const response = result as DecisionOperationResponse;
  const receipt = response.receipt;
  if (receipt === null || receipt.outcome !== 'applied' || !decide.decided_in_this_call(response))
    return null;
  if (receipt.decision === 'send_back') return 'send_back';
  return receipt.transition?.stage === 'done' ? 'done' : 'accept';
}

/** The observers, in the order they run. Attention runs first. */
const OBSERVERS: readonly TicketObserver[] = [observe_ticket_attention, observe_ticket_needs];

export function apply<K extends TicketIntent>(
  tx: TransactionSql,
  intent: K,
  ...args: Rest<Intents[K]['write']>
): ReturnType<Intents[K]['write']> {
  const entry = INTENTS[intent] as unknown as {
    write: (tx: TransactionSql, ...rest: unknown[]) => ReturnType<Intents[K]['write']>;
    named: (args: unknown[], result: unknown, sql: ReadSql) => Named;
  };
  const { result, ticket_ids } = collect_changed_tickets(() => entry.write(tx, ...args));
  const named = entry.named(args, result, tx);
  const change: TicketChange = {
    intent,
    ticket_ids: [...new Set([...named.ticket_ids, ...ticket_ids])],
    now: named.now,
    stops_live_turn: ((turn) => turn !== null && stops_live_turn(turn))(
      turn_change(intent, result),
    ),
  };
  for (const observe of OBSERVERS) observe(tx, change);
  if (change.ticket_ids.length > 0) announce_change_after_commit(tx);
  return result;
}
