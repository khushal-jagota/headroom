/**
 * The Ticket core door. Every change to a Ticket goes through `apply()`, inside the caller's
 * SQLite transaction. Each intent names one change, and its writer in `tickets/data/` holds the
 * rules for it. Nothing outside `tickets/core/` and `tickets/data/` writes a Ticket table: the
 * writer guard in `tests/ticket_behavior/writer_guard.test.ts` proves it.
 *
 * Reads do not need the door. Read a Ticket with the read functions of `tickets/data/`.
 */
import type { TransactionSql } from '../../core/database/contracts.ts';
import * as data from '../data/index.ts';
import * as blocks from '../data/blocks.ts';
import * as step_attempts from '../data/step_attempts.ts';
import * as decision_messages from '../data/decision_messages.ts';
import * as decide from './decide.ts';

const INTENTS = {
  // A Ticket's life.
  create: data.create_ticket,
  propose: data.file_proposal_with_stage,
  decide: decide.apply,
  edit: data.edit_ticket,
  backlog: data.set_ticket_backlog,
  classify: data.classify_ticket,
  unclassify: data.unclassify_ticket,
  block: blocks.add_ticket_block,
  unblock: blocks.remove_ticket_block,
  move: data.move_ticket,
  delete: data.delete_ticket,
  manager_project_changed: data.touch_manager_tickets,
  // The Worker's launch settings and conversation link.
  employee_configuration: data.write_employee_configuration,
  conversation_started: data.write_ticket_conversation_start,
  conversation_start_removed: data.remove_ticket_conversation_start,
  conversation_link_cleared: data.clear_ticket_conversation_link,
  last_chosen_configuration: data.write_ticket_last_chosen_configuration,
  // Step Attempts: the loop's starts, opener outcomes, restart and deploy recovery.
  start_step: data.start_queued_step,
  opener_dispatched: step_attempts.opener_dispatched,
  opener_not_sent: step_attempts.opener_not_sent,
  opener_outcome: step_attempts.settle_opener,
  opener_settled_by_ledger: step_attempts.settle_step_opener,
  unsent_openers_released: step_attempts.release_unsent_openers,
  step_failed: step_attempts.fail_attempt,
  step_requeued: step_attempts.open_next_attempt,
  recovery_restored: step_attempts.restore_after_recovery,
  notes_rearmed: decision_messages.rearm_after_restart,
} as const;

type Intents = typeof INTENTS;
type Rest<F> = F extends (tx: TransactionSql, ...rest: infer R) => unknown ? R : never;

export function apply<K extends keyof Intents>(
  tx: TransactionSql,
  intent: K,
  ...args: Rest<Intents[K]>
): ReturnType<Intents[K]> {
  const write = INTENTS[intent] as (
    tx: TransactionSql,
    ...rest: unknown[]
  ) => ReturnType<Intents[K]>;
  return write(tx, ...args);
}
