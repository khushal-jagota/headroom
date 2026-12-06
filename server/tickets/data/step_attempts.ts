/**
 * Step Attempts: the one owner of every change to a Ticket's attempts.
 *
 * An attempt is one try at the work of a Ticket's current stage. Each entry into a stage, each
 * send back and each restart opens a new one, so an attempt id never repeats and an attempt only
 * moves forward: queued, then active, then waiting or closed, or errored and then closed. A late
 * event names the attempt it belongs to, and an attempt that has moved on ignores it.
 *
 * Decision notes travel inside an attempt's opener, so the opener's outcome also decides whether
 * its notes travelled. The recipient ledger holds that outcome; a note only records which opener
 * carried it.
 */
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { CHIEF } from '../../core/contracts.ts';
import { create_worker_error_wake } from '../../manager_wakes/data.ts';
import {
  WORKER_STEP_MESSAGE_PREFIX,
  worker_step_message_id_for_attempt,
} from '../../runtime/worker_memory.ts';
import type { StepAttempt, StepAttemptState } from '../contracts.ts';

/** The conversation answered a step opener. */
export type StepOpenerOutcome =
  | { readonly kind: 'accepted' }
  | { readonly kind: 'refused'; readonly reason: string | null }
  | { readonly kind: 'discarded'; readonly reason: string | null }
  | { readonly kind: 'uncertain' };

/** The open attempt a guarded event expects to find: its id and state, or no open attempt. */
export interface ExpectedAttempt {
  readonly attempt_id: number | null;
  readonly state: StepAttempt['state'] | null;
}

/** Refusals that mean the Worker cannot start until someone restarts it. */
const START_FAILURES = new Set(['backend_did_not_start', 'model_resolution_failed']);
/** A queued opener that a finished Ticket dropped. That is the end of the run, not a failure. */
const TERMINAL_STAGE_DISCARD = 'ticket_stage_is_terminal';

interface AttemptRow {
  readonly attempt_id: number;
  readonly ticket_id: string;
  readonly stage: string;
  readonly state: StepAttemptState;
  readonly error_reason: string | null;
  readonly opener_message_id: string | null;
}
const ATTEMPT_COLUMNS = 'attempt_id,ticket_id,stage,state,error_reason,opener_message_id';

function attempt_row(sql: ReadSql, attempt_id: number): AttemptRow | undefined {
  return sql.get<AttemptRow>(
    `SELECT ${ATTEMPT_COLUMNS} FROM ticket_step_attempts WHERE attempt_id=?`,
    [attempt_id],
  );
}
function open_row(sql: ReadSql, ticket_id: string): AttemptRow | undefined {
  return sql.get<AttemptRow>(
    `SELECT ${ATTEMPT_COLUMNS} FROM ticket_step_attempts WHERE ticket_id=? AND state!='closed'`,
    [ticket_id],
  );
}

/** The Ticket's open attempt, or null. */
export function read_open_attempt(sql: ReadSql, ticket_id: string): StepAttempt | null {
  const row = open_row(sql, ticket_id);
  if (row === undefined) return null;
  if (!['queued', 'active', 'waiting', 'errored'].includes(row.state))
    throw new Error('invalid stored Step Attempt state');
  return {
    attempt_id: Number(row.attempt_id),
    stage: row.stage,
    state: row.state as StepAttempt['state'],
    error_reason: row.error_reason,
  };
}

/** Every change touches the Ticket, so its screens follow the attempt. */
function touch(tx: TransactionSql, ticket_id: string, now: number): void {
  tx.run('UPDATE tickets SET updated_at=? WHERE id=?', [now, ticket_id]);
}

function set_state(
  tx: TransactionSql,
  row: AttemptRow,
  state: StepAttemptState,
  now: number,
  error_reason: string | null = null,
): void {
  tx.run('UPDATE ticket_step_attempts SET state=?,error_reason=?,updated_at=? WHERE attempt_id=?', [
    state,
    error_reason,
    now,
    row.attempt_id,
  ]);
}

interface TicketFacts {
  readonly stage: string;
  readonly has_pending_proposal: boolean;
  readonly stage_is_terminal: boolean;
  readonly ownership_mode: string | null;
  readonly manager_kind: string;
  readonly manager_id: string | null;
  readonly title: string;
  readonly conversation_id: string | null;
}
function ticket_facts(sql: ReadSql, ticket_id: string): TicketFacts | undefined {
  const row = sql.get<{
    stage: string;
    pending_proposal: string | null;
    is_terminal: number | null;
    ownership_mode: string | null;
    manager_kind: string;
    manager_id: string | null;
    title: string;
    conversation_id: string | null;
  }>(
    "SELECT t.stage,t.pending_proposal,json_extract(s.value,'$.is_terminal') AS is_terminal," +
      "json_extract(s.value,'$.ownership_mode') AS ownership_mode,t.manager_kind,t.manager_id,t.title,t.conversation_id " +
      "FROM tickets t LEFT JOIN json_each(t.workflow_json,'$.stages') s ON json_extract(s.value,'$.id')=t.stage " +
      'WHERE t.id=?',
    [ticket_id],
  );
  if (row === undefined) return undefined;
  return {
    stage: row.stage,
    has_pending_proposal: row.pending_proposal !== null,
    stage_is_terminal: !!row.is_terminal,
    ownership_mode: row.ownership_mode,
    manager_kind: row.manager_kind,
    manager_id: row.manager_id,
    title: row.title,
    conversation_id: row.conversation_id,
  };
}

function insert_attempt(
  tx: TransactionSql,
  ticket_id: string,
  stage: string,
  state: StepAttempt['state'],
  now: number,
  error_reason: string | null = null,
): number {
  return Number(
    tx.run(
      'INSERT INTO ticket_step_attempts(ticket_id,stage,state,error_reason,opened_at,updated_at) VALUES (?,?,?,?,?,?)',
      [ticket_id, stage, state, error_reason, now, now],
    ).lastInsertRowid,
  );
}

/** Tell the Ticket's supervisor once that an attempt errored. The owner has no conversation. */
function notify_supervisor_of_error(
  tx: TransactionSql,
  ticket_id: string,
  attempt_id: number,
  reason: string,
  now: number,
): void {
  const facts = ticket_facts(tx, ticket_id)!;
  const target =
    facts.manager_kind === 'chief'
      ? CHIEF
      : facts.manager_id && tx.get('SELECT 1 FROM managers WHERE id=?', [facts.manager_id])
        ? { kind: 'manager' as const, id: facts.manager_id }
        : null;
  if (target)
    create_worker_error_wake(tx, {
      target,
      ticket_id,
      attempt_id,
      ticket_title: facts.title,
      error_reason: reason,
      now,
    });
}

/** Close the open attempt, if any. Filing a proposal, Done and every new attempt close it. */
export function close_open_attempt(tx: TransactionSql, ticket_id: string, now: number): void {
  const row = open_row(tx, ticket_id);
  if (row === undefined) return;
  set_state(tx, row, 'closed', now, row.error_reason);
  touch(tx, ticket_id, now);
}

/**
 * Close the open attempt and open a queued one when the Ticket has stage work due: its stage is
 * not terminal and no proposal waits for review. Stage entry, send back, restart and move use it.
 */
export function open_next_attempt(tx: TransactionSql, ticket_id: string, now: number): void {
  close_open_attempt(tx, ticket_id, now);
  const facts = ticket_facts(tx, ticket_id);
  if (facts === undefined || facts.stage_is_terminal || facts.has_pending_proposal) return;
  insert_attempt(tx, ticket_id, facts.stage, 'queued', now);
  touch(tx, ticket_id, now);
}

/**
 * Take the queued attempt for its opener: it becomes active and records the opener it will send.
 * Returns null when no attempt is queued or the caller's readiness check refuses.
 */
export function start_queued_attempt(
  tx: TransactionSql,
  ticket_id: string,
  now: number,
): { readonly attempt_id: number; readonly opener_message_id: string } | null {
  const row = open_row(tx, ticket_id);
  if (row === undefined || row.state !== 'queued') return null;
  const opener_message_id = worker_step_message_id_for_attempt(ticket_id, row.attempt_id);
  tx.run(
    "UPDATE ticket_step_attempts SET state='active',opener_message_id=?,opener_dispatch='prepared',updated_at=? WHERE attempt_id=?",
    [opener_message_id, now, row.attempt_id],
  );
  touch(tx, ticket_id, now);
  return { attempt_id: Number(row.attempt_id), opener_message_id };
}

/**
 * The opener was handed to delivery, with the decision notes it carries. A restart before this
 * point means it was never sent.
 */
export function opener_dispatched(
  tx: TransactionSql,
  attempt_id: number,
  conversation_id: string,
  notes: readonly { decision_id: string; sender_message_id: string }[],
  /** The change list of `apply()` carries the time. The writer itself reads none. */
  _now: number,
): void {
  tx.run(
    "UPDATE ticket_step_attempts SET opener_dispatch='dispatch_started' WHERE attempt_id=? AND opener_dispatch='prepared'",
    [attempt_id],
  );
  for (const note of notes)
    tx.run(
      "UPDATE ticket_decision_messages SET travel_state='sent',conversation_id=?,sender_message_id=? WHERE decision_id=? AND travel_state='waiting'",
      [conversation_id, note.sender_message_id, note.decision_id],
    );
}

/** Notes that an opener carried and that did not reach the agent wait for the next opener. */
function return_notes(tx: TransactionSql, row: AttemptRow): void {
  if (row.opener_message_id === null) return;
  const prefix = `${row.opener_message_id}|decision|`;
  tx.run(
    "UPDATE ticket_decision_messages SET travel_state='waiting',conversation_id=NULL WHERE ticket_id=? AND travel_state='sent' AND substr(sender_message_id,1,?)=?",
    [row.ticket_id, prefix.length, prefix],
  );
}

function is_paired_stage(tx: ReadSql, row: AttemptRow): boolean {
  return ticket_facts(tx, row.ticket_id)?.ownership_mode === 'user';
}

/** The open attempt, when it is still the one named. */
function holds(tx: ReadSql, attempt_id: number, state: StepAttemptState): AttemptRow | null {
  const row = attempt_row(tx, attempt_id);
  return row !== undefined && row.state === state ? row : null;
}

/** The conversation answered the attempt's opener. */
export function settle_opener(
  tx: TransactionSql,
  attempt_id: number,
  outcome: StepOpenerOutcome,
  now: number,
): void {
  if (outcome.kind === 'discarded' && outcome.reason === TERMINAL_STAGE_DISCARD) return;
  const any = attempt_row(tx, attempt_id);
  if (any === undefined) return;
  if (outcome.kind === 'refused' || outcome.kind === 'discarded') return_notes(tx, any);
  const row = holds(tx, attempt_id, 'active');
  if (row === null) return;
  const paired = is_paired_stage(tx, row);
  if (outcome.kind === 'accepted') {
    if (paired) {
      set_state(tx, row, 'waiting', now);
      touch(tx, row.ticket_id, now);
    }
    return;
  }
  if (outcome.kind === 'uncertain') return fail(tx, row, 'delivery uncertain', now, {});
  if (outcome.kind === 'refused' && !paired && START_FAILURES.has(outcome.reason ?? ''))
    return fail(tx, row, `could not start (${outcome.reason})`, now, {});
  open_next_attempt(tx, row.ticket_id, now);
}

/** The opener was never handed to the conversation. The step is due again. */
export function opener_not_sent(tx: TransactionSql, attempt_id: number, now: number): void {
  const any = attempt_row(tx, attempt_id);
  if (any === undefined) return;
  return_notes(tx, any);
  if (holds(tx, attempt_id, 'active') === null) return;
  open_next_attempt(tx, any.ticket_id, now);
}

function fail(
  tx: TransactionSql,
  row: AttemptRow,
  reason: string,
  now: number,
  options: { notify_supervisor?: boolean; notify_existing_error?: boolean },
): void {
  const was_errored = row.state === 'errored';
  set_state(tx, row, 'errored', now, reason);
  touch(tx, row.ticket_id, now);
  if (options.notify_supervisor !== false && (!was_errored || options.notify_existing_error))
    notify_supervisor_of_error(tx, row.ticket_id, row.attempt_id, reason, now);
}

/**
 * The step failed: a restart, a recovery after a deploy, or a failed delivery. Changes nothing
 * unless the Ticket still holds the expected attempt. With no open attempt, an errored one opens,
 * so nothing starts until someone restarts the Worker.
 */
export function fail_attempt(
  tx: TransactionSql,
  ticket_id: string,
  expected: ExpectedAttempt,
  reason: string,
  now: number,
  options: { notify_supervisor?: boolean; notify_existing_error?: boolean } = {},
): void {
  const row = open_row(tx, ticket_id);
  if (expected.attempt_id === null) {
    if (row !== undefined) return;
    const facts = ticket_facts(tx, ticket_id);
    if (facts === undefined) return;
    const attempt_id = insert_attempt(tx, ticket_id, facts.stage, 'errored', now, reason);
    touch(tx, ticket_id, now);
    if (options.notify_supervisor !== false)
      notify_supervisor_of_error(tx, ticket_id, attempt_id, reason, now);
    return;
  }
  if (row === undefined || row.attempt_id !== expected.attempt_id || row.state !== expected.state)
    return;
  fail(tx, row, reason, now, options);
}

/** The attempt the Ticket holds now, as a guarded event expects it. */
export function expected_open_attempt(sql: ReadSql, ticket_id: string): ExpectedAttempt {
  const row = open_row(sql, ticket_id);
  return row === undefined
    ? { attempt_id: null, state: null }
    : { attempt_id: Number(row.attempt_id), state: row.state as StepAttempt['state'] };
}

/** A work move ends the active attempt that it moved. The step starts again on the new machine. */
export function release_for_move(
  tx: TransactionSql,
  ticket_id: string,
  attempt_id: number,
  now: number,
): void {
  const row = open_row(tx, ticket_id);
  if (row === undefined || row.attempt_id !== attempt_id || row.state !== 'active') return;
  open_next_attempt(tx, ticket_id, now);
}

/** A recovery prompt resumed a paired stage, whose opener needs no open step. */
export function recovery_resumed_paired_stage(
  tx: TransactionSql,
  attempt_id: number,
  now: number,
): void {
  const row = holds(tx, attempt_id, 'active');
  if (row === null) return;
  set_state(tx, row, 'waiting', now);
  touch(tx, row.ticket_id, now);
}

/**
 * A recovery prompt continues an interrupted step. The errored attempt closes and a new active
 * attempt carries the step on. Returns the new attempt id, or null when the Ticket moved on.
 */
export function restore_after_recovery(
  tx: TransactionSql,
  ticket_id: string,
  conversation_id: string,
  errored_attempt_id: number,
  now: number,
): number | null {
  const row = holds(tx, errored_attempt_id, 'errored');
  if (row === null || row.ticket_id !== ticket_id) return null;
  if (ticket_facts(tx, ticket_id)?.conversation_id !== conversation_id) return null;
  set_state(tx, row, 'closed', now, row.error_reason);
  const attempt_id = insert_attempt(tx, ticket_id, row.stage, 'active', now);
  touch(tx, ticket_id, now);
  return attempt_id;
}

/** Reaching Done ends the step: the attempt closes and every note that has not closed closes. */
export function end_for_done(tx: TransactionSql, ticket_id: string, now: number): void {
  tx.run(
    "UPDATE ticket_decision_messages SET travel_state='closed' WHERE ticket_id=? AND travel_state!='closed'",
    [ticket_id],
  );
  close_open_attempt(tx, ticket_id, now);
}

/** Read a ledger state as an opener outcome. Unsettled states are not outcomes yet. */
export function opener_outcome_from_ledger(
  state: string,
  reason: string | null,
): StepOpenerOutcome | null {
  switch (state) {
    case 'delivered':
      return { kind: 'accepted' };
    case 'refused':
      return { kind: 'refused', reason };
    case 'discarded':
      return { kind: 'discarded', reason };
    case 'uncertain':
      return { kind: 'uncertain' };
    default:
      return null;
  }
}

/**
 * The recipient ledger settled a prompt. If it was a step opener, apply its outcome to the attempt
 * that sent it. Called in the same write as the ledger's own settle.
 */
export function settle_step_opener(
  tx: TransactionSql,
  sender_message_id: string,
  state: string,
  reason: string | null,
  now: number,
): void {
  // Most prompts are not step openers.
  if (!sender_message_id.startsWith(WORKER_STEP_MESSAGE_PREFIX)) return;
  const attempt = tx.get<{ attempt_id: number }>(
    'SELECT attempt_id FROM ticket_step_attempts WHERE opener_message_id=?',
    [sender_message_id],
  );
  if (attempt === undefined) return;
  const outcome = opener_outcome_from_ledger(state, reason);
  if (outcome === null) return;
  settle_opener(tx, Number(attempt.attempt_id), outcome, now);
}

/**
 * Openers prepared before a crash that never reached delivery: their steps are due again.
 * Returns the Tickets whose openers it released.
 */
export function release_unsent_openers(tx: TransactionSql, now: number): string[] {
  const rows = tx.all<{ attempt_id: number; ticket_id: string }>(
    "SELECT attempt_id,ticket_id FROM ticket_step_attempts WHERE state='active' AND opener_dispatch='prepared' ORDER BY attempt_id",
  );
  for (const row of rows) opener_not_sent(tx, Number(row.attempt_id), now);
  return rows.map((row) => row.ticket_id);
}
