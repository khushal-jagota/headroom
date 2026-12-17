import type { CancellationOrigin } from '../../conversation/cancellations.ts';
/**
 * The Ticket core door. Every change to a Ticket goes through `apply()`, inside the caller's
 * SQLite transaction. Each intent names one change, and its writer in `tickets/data/` holds the
 * rules for it. Nothing outside `tickets/core/` and `tickets/data/` writes a Ticket table: the
 * writer guard in `tests/ticket_behavior/writer_guard.test.ts` proves it.
 *
 * After the writer, `apply()` hands the change list to each observer, in order, in the same
 * transaction. The change list names the intent, every Ticket it changed and its time. Each
 * intent says which Tickets it names, before the write. A writer that also changes another
 * Ticket, such as a blocker that reaches Done, reports that Ticket before it writes to it. For
 * each Ticket the list carries its image before and after the write (`tickets/data/images.ts`),
 * so an observer sees what changed. Observers follow from the change list: no writer calls them.
 * They keep every view that Ticket rows feed: navigation, Signal sources, artifact links,
 * conversation history and the Ticket workspace. No SQLite trigger sits on a Ticket table.
 *
 * A Ticket change always emits the change signal, even inside a silent write of the conversation
 * record, so the mover and the screens see it.
 *
 * Reads do not need the door. Read a Ticket with the read functions of `tickets/data/`.
 */
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { Principal } from '../../core/contracts.ts';
import { announce_change_after_commit } from '../../core/database/index.ts';
import { capture_ticket_attention } from '../../notifications/attention.ts';
import * as data from '../data/index.ts';
import * as blocks from '../data/blocks.ts';
import * as step_attempts from '../data/step_attempts.ts';
import * as worker_setups from '../data/worker_setups.ts';
import { collect_changed_tickets } from '../data/changed_tickets.ts';
import { read_ticket_image, type TicketImage } from '../data/images.ts';
import * as decide from './decide.ts';
import {
  reconcile_ticket_needs,
  write_assignment_notice,
  write_completion_notice,
} from '../../needs/data.ts';
import { review_handoff } from '../logic/review_transfer.ts';
import { observe_ticket_workspace } from '../../ticket_workspaces/data.ts';
import { observe_ticket_history } from '../../conversation/history/ticket_catalog.ts';
import { observe_ticket_signal_sources } from '../../conversation/publication/persistence.ts';
import { observe_ticket_artifact_links } from '../../files/catalog/links.ts';
import { observe_ticket_navigation } from '../../navigation/data/ticket_changes.ts';
import { stops_live_turn, type TicketChange as TurnChange } from '../logic/rules/turns.ts';
import type { DecisionOperationResponse } from '../contracts.ts';

type Writer = (tx: TransactionSql, ...rest: never[]) => unknown;
type Rest<F> = F extends (tx: TransactionSql, ...rest: infer R) => unknown ? R : never;
type Named = { ticket_ids: readonly string[]; now: number; actor?: Principal };

/**
 * One intent: its writer, and the Tickets and time it names, read before the write. A writer
 * that creates a Ticket names it from its result.
 */
function intent<F extends Writer>(
  write: F,
  named: (args: Rest<F>, sql: ReadSql) => Named,
  created?: (result: ReturnType<F>) => string,
) {
  return { write, named, created };
}
/** The one Ticket and time of a writer called as `(tx, ticket_id, { now, ... })`. */
const ticket_and_options = ([id, o]: readonly [string, { now: number }, ...unknown[]]): Named => ({
  ticket_ids: [id],
  now: o.now,
});
/** The same, with the principal who asked for the change. */
const ticket_options_and_actor = ([id, o]: readonly [
  string,
  { now: number; principal: Principal },
  ...unknown[],
]): Named => ({ ticket_ids: [id], now: o.now, actor: o.principal });
function attempt_ticket(sql: ReadSql, attempt_id: number): string[] {
  const row = sql.get<{ ticket_id: string }>(
    'SELECT ticket_id FROM ticket_step_attempts WHERE attempt_id=?',
    [attempt_id],
  );
  return row ? [row.ticket_id] : [];
}
const INTENTS = {
  // A Ticket's life.
  create: intent(
    data.create_ticket,
    ([o]) => ({ ticket_ids: [], now: o.now }),
    (ticket) => ticket.id,
  ),
  propose: intent(data.file_proposal_with_stage, ticket_and_options),
  decide: intent(decide.apply, ([id, , , actor, now]) => ({ ticket_ids: [id], now, actor })),
  edit: intent(data.edit_ticket, ticket_options_and_actor),
  backlog: intent(data.set_ticket_backlog, ticket_and_options),
  classify: intent(data.classify_ticket, ticket_options_and_actor),
  unclassify: intent(data.unclassify_ticket, ticket_options_and_actor),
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
  manager_project_changed: intent(data.touch_manager_tickets, ([manager_id, now], sql) => ({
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
  opener_dispatched: intent(step_attempts.opener_dispatched, ([attempt_id, now], sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  opener_not_sent: intent(step_attempts.opener_not_sent, ([attempt_id, now], sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  opener_outcome: intent(step_attempts.settle_opener, ([attempt_id, , now], sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  // The writer reports each Ticket it releases.
  unsent_openers_released: intent(step_attempts.release_unsent_openers, ([now]) => ({
    ticket_ids: [],
    now,
  })),
  step_failed: intent(step_attempts.fail_attempt, ([ticket_id, , , now]) => ({
    ticket_ids: [ticket_id],
    now,
  })),
  // The agent runner's reports on the turn an attempt follows, each stamped with the attempt.
  attempt_started: intent(step_attempts.attempt_started, ([attempt_id, , now], sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  attempt_waiting: intent(step_attempts.attempt_waiting, ([attempt_id, , now], sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  attempt_failed: intent(step_attempts.attempt_failed, ([attempt_id, , , now], sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  conversation_compacted: intent(
    step_attempts.conversation_compacted,
    ([attempt_id, , , now], sql) => ({ ticket_ids: attempt_ticket(sql, attempt_id), now }),
  ),
  attempt_interrupted: intent(step_attempts.attempt_interrupted, ([attempt_id, , , now], sql) => ({
    ticket_ids: attempt_ticket(sql, attempt_id),
    now,
  })),
  resume_delivery_settled: intent(
    step_attempts.settle_resume_attempt,
    ([attempt_id, , , , now], sql) => ({ ticket_ids: attempt_ticket(sql, attempt_id), now }),
  ),
  // Delivery proved that the old Worker stopped.
  worker_restarted: intent(data.restart_worker_step, ticket_and_options),
  // The Worker setup that a machine declares, and its end.
  worker_setup_declared: intent(worker_setups.declare_worker_setup, ticket_and_options),
  worker_setup_closed: intent(worker_setups.close_worker_setup, ticket_and_options),
  // The startup audit's finding: a saved Ticket no longer loads, or loads again.
  integrity_recorded: intent(data.record_integrity_error, ticket_and_options),
} as const;

type Intents = typeof INTENTS;
export type TicketIntent = keyof Intents;

/** One Ticket the change touched, as stored before and after the writer. */
export interface ChangedTicket {
  readonly ticket_id: string;
  /** Null when the change created the Ticket. */
  readonly before: TicketImage | null;
  /** Null when the change deleted the Ticket. */
  readonly after: TicketImage | null;
}

/** What one `apply()` changed. Each Ticket appears once. */
export interface TicketChange {
  readonly intent: TicketIntent;
  readonly ticket_ids: readonly string[];
  /** The same Tickets, in the same order, with their images. */
  readonly tickets: readonly ChangedTicket[];
  readonly now: number;
  /** Who asked for the change, when its intent names them. */
  readonly actor: Principal | null;
  /** The change stops a turn that is running in the Ticket's conversation (`turns.ts`). */
  readonly turn_stop_origin: CancellationOrigin | null;
}
export type TicketObserver = (tx: TransactionSql, change: TicketChange) => void;

/**
 * A saved Ticket that no longer loads keeps the needs and attention it had: its stored values
 * may not parse, so no rule reads them until the startup audit finds that it loads again.
 */
function loads(ticket: ChangedTicket): boolean {
  return !ticket.after?.integrity_error_reason;
}

/** The Manager or the Chief that a Ticket image belongs to. */
function assignee(image: TicketImage): Principal {
  return image.manager_kind === 'chief'
    ? { kind: 'chief', id: 'chief' }
    : { kind: 'manager', id: image.manager_id! };
}

/**
 * The needs the rule set derives, for each Ticket the change touched. A Ticket that moved to
 * another Manager or the Chief writes an assignment notice. Entry into a terminal Stage writes
 * a completion notice using the accepted field and the approval that advanced the Ticket.
 */
const observe_ticket_needs: TicketObserver = (tx, change) => {
  for (const ticket of change.tickets) {
    if (!loads(ticket)) continue;
    const { before, after } = ticket;
    reconcile_ticket_needs(tx, ticket.ticket_id, change.now, {
      turn_stop_origin: change.turn_stop_origin,
      handoff: review_handoff(before, after, change.actor),
    });
    if (before === null || after === null) continue;
    const from = assignee(before);
    const to = assignee(after);
    if (from.kind !== to.kind || from.id !== to.id)
      write_assignment_notice(tx, {
        ticket_id: ticket.ticket_id,
        from,
        to,
        actor: change.actor,
        now: change.now,
      });
    if (before.stage === after.stage) continue;
    const updated = data.read_ticket(tx, ticket.ticket_id);
    const end = updated.workflow.stages.find((stage) => stage.id === updated.stage);
    if (!end?.is_terminal) continue;
    const field = updated.workflow.stages.find((stage) => stage.id === before.stage)?.gating_field;
    if (field == null) continue;
    write_completion_notice(tx, {
      ticket_id: updated.id,
      title: updated.title,
      stage: end.label,
      recipient: to,
      actor: updated.field_approvals[field]?.principal ?? null,
      body: updated.field_values[field] ?? '',
      now: change.now,
    });
  }
};

/** The attention flags of each Ticket the change touched. */
const observe_ticket_attention: TicketObserver = (tx, change) => {
  for (const ticket of change.tickets)
    if (loads(ticket)) capture_ticket_attention(tx, ticket.ticket_id, change.now);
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
  const command = decide.decided_in_this_call(response);
  if (receipt === null || receipt.outcome !== 'applied' || command === undefined) return null;
  if (receipt.decision === 'send_back')
    return command.message != null || command.attachments?.length ? null : 'send_back';
  return receipt.transition?.stage === 'done' ? 'done' : 'accept';
}

/** A Ticket belongs to the Chief, with no manager, or to exactly one Manager. */
const check_ticket_assignment: TicketObserver = (_, change) => {
  for (const { after } of change.tickets)
    if (
      after !== null &&
      !(after.manager_kind === 'chief'
        ? after.manager_id === null
        : after.manager_kind === 'manager' && after.manager_id !== null)
    )
      throw new Error('invalid manager assignment');
};

/**
 * The `apply()` observer that moves the revision an open Ticket workspace reads, for every Ticket
 * a write changed. A new or removed blocker changes the blocked Ticket, so its revision moves too.
 */
const observe_ticket_resource_versions: TicketObserver = (tx, change) => {
  for (const { ticket_id } of change.tickets)
    tx.run(
      "INSERT INTO resource_source_versions(source_kind,source_id,revision) VALUES ('workspace-ticket',?,1) ON CONFLICT(source_kind,source_id) DO UPDATE SET revision=revision+1",
      [ticket_id],
    );
};

/** The observers, in the order they run. The assignment check runs first, then attention. */
const OBSERVERS: readonly TicketObserver[] = [
  check_ticket_assignment,
  observe_ticket_attention,
  observe_ticket_needs,
  observe_ticket_workspace,
  observe_ticket_history,
  observe_ticket_signal_sources,
  observe_ticket_artifact_links,
  observe_ticket_navigation,
  observe_ticket_resource_versions,
];

export function apply<K extends TicketIntent>(
  tx: TransactionSql,
  intent: K,
  ...args: Rest<Intents[K]['write']>
): ReturnType<Intents[K]['write']> {
  const entry = INTENTS[intent] as unknown as {
    write: (tx: TransactionSql, ...rest: unknown[]) => ReturnType<Intents[K]['write']>;
    named: (args: unknown[], sql: ReadSql) => Named;
    created?: (result: unknown) => string;
  };
  const named = entry.named(args, tx);
  const before = new Map<string, TicketImage | null>();
  const take_before = (ticket_id: string) => {
    if (!before.has(ticket_id)) before.set(ticket_id, read_ticket_image(tx, ticket_id));
  };
  for (const ticket_id of named.ticket_ids) take_before(ticket_id);
  const { result, ticket_ids } = collect_changed_tickets(take_before, () =>
    entry.write(tx, ...args),
  );
  const created = entry.created?.(result);
  // A writer that adds a blocker to the new Ticket reports it after the insert.
  if (created !== undefined) before.set(created, null);
  const ids = [
    ...new Set([...named.ticket_ids, ...(created === undefined ? [] : [created]), ...ticket_ids]),
  ];
  const turn = turn_change(intent, result);
  const change: TicketChange = {
    intent,
    ticket_ids: ids,
    tickets: ids.map((ticket_id) => ({
      ticket_id,
      before: before.get(ticket_id) ?? null,
      after: read_ticket_image(tx, ticket_id),
    })),
    now: named.now,
    actor: named.actor ?? null,
    turn_stop_origin:
      turn !== null && stops_live_turn(turn)
        ? {
            reason: turn === 'done' ? 'ticket_completed' : 'ticket_sent_back',
            principal: named.actor,
            subsystem: 'worker_mover',
          }
        : null,
  };
  for (const observe of OBSERVERS) observe(tx, change);
  if (change.ticket_ids.length > 0) announce_change_after_commit(tx);
  return result;
}
