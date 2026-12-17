/**
 * Step Attempts: the one owner of every change to a Ticket's attempts.
 *
 * An attempt is one try at the work of a Ticket's current stage. Each entry into a stage, each
 * send back and each restart opens a new one, so an attempt id never repeats and an attempt only
 * moves forward: queued, then active, then waiting or closed, or errored and then closed. A late
 * event names the attempt it belongs to, and an attempt that has moved on ignores it.
 *
 * The attempt's opener carries its decision notes into the conversation. The recipient ledger
 * confirms delivery, and the attempt keeps that receipt with its notes. Notes not yet received
 * travel with the next attempt if they still apply.
 */
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { worker_step_message_id_for_attempt } from '../../runtime/worker_memory.ts';
import type { StepAttempt, StepAttemptState, Ticket } from '../contracts.ts';
import { record_changed_ticket } from './changed_tickets.ts';
import { is_blocked } from './blocks.ts';
import { has_feedback, latest_send_back } from './decision_messages.ts';
import {
  replace_resume_attempt,
  resume_delivery_pending,
} from '../../conversation/deploy_interruptions/resume_attempt.ts';

/** The conversation answered a step opener. */
export type StepOpenerOutcome =
  | { readonly kind: 'accepted' }
  | { readonly kind: 'delivered' }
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

interface AttemptRow {
  readonly attempt_id: number;
  readonly ticket_id: string;
  readonly stage: string;
  readonly state: StepAttemptState;
  readonly error_reason: string | null;
  readonly opener_message_id: string | null;
  readonly opener_dispatch: string | null;
  readonly turn_number: number | null;
}
const ATTEMPT_COLUMNS =
  'attempt_id,ticket_id,stage,state,error_reason,opener_message_id,opener_dispatch,turn_number';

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
  readonly conversation_id: string | null;
}
function ticket_facts(sql: ReadSql, ticket_id: string): TicketFacts | undefined {
  const row = sql.get<{
    stage: string;
    pending_proposal: string | null;
    is_terminal: number | null;
    ownership_mode: string | null;
    conversation_id: string | null;
  }>(
    "SELECT t.stage,t.pending_proposal,json_extract(s.value,'$.is_terminal') AS is_terminal," +
      "json_extract(s.value,'$.ownership_mode') AS ownership_mode,t.conversation_id " +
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

/** Close the open attempt, if any. Filing a proposal, Done and every new attempt close it. */
export function close_open_attempt(tx: TransactionSql, ticket_id: string, now: number): void {
  const row = open_row(tx, ticket_id);
  if (row === undefined) return;
  set_state(tx, row, 'closed', now, row.error_reason);
  touch(tx, ticket_id, now);
}

/** One decision's words for the Worker, and the decide operation that holds its attachments. */
export interface DecisionNote {
  readonly operation_id: string;
  readonly text: string;
  readonly received?: true;
}

function notes_of(sql: ReadSql, attempt_id: number): DecisionNote[] {
  const row = sql.get<{ decision_notes: string }>(
    'SELECT decision_notes FROM ticket_step_attempts WHERE attempt_id=?',
    [attempt_id],
  );
  return row === undefined ? [] : (JSON.parse(row.decision_notes) as DecisionNote[]);
}

/** Receipt evidence for notes saved before the attempt recorded confirmation itself. */
function opener_delivery(sql: ReadSql, row: AttemptRow): string {
  if (row.opener_message_id === null || row.opener_dispatch !== 'dispatch_started')
    return 'waiting';
  return (
    sql.get<{ state: string }>(
      "SELECT state FROM recipient_deliveries WHERE recipient_kind='ticket' AND recipient_id=? " +
        "AND submission_id=conversation_id||':'||?",
      [row.ticket_id, row.opener_message_id],
    )?.state ??
    (sql.get(
      'SELECT 1 FROM ticket_conversations c JOIN conversation_events e USING(conversation_id) ' +
        "WHERE c.ticket_id=? AND e.kind='prompt' AND json_extract(e.payload,'$.sender_message_id')=?",
      [row.ticket_id, row.opener_message_id],
    )
      ? 'delivered'
      : 'uncertain')
  );
}

function opener_delivered(sql: ReadSql, row: AttemptRow, notes: DecisionNote[]): boolean {
  return notes.every((note) => note.received) || opener_delivery(sql, row) === 'delivered';
}

function send_back_note(sql: ReadSql, ticket_id: string, operation_id: string): boolean {
  return (
    sql.get(
      'SELECT 1 FROM api_operations WHERE operation_id=? AND ticket_id=? ' +
        "AND json_extract(receipt_json,'$.decision')='send_back' " +
        "AND (json_extract(command_json,'$.message') IS NOT NULL OR json_array_length(command_json,'$.attachments')>0)",
      [operation_id, ticket_id],
    ) !== undefined
  );
}

/** Recovery text comes from the decision, and receipt comes from the attempt that carried it. */
export function current_send_back(sql: ReadSql, ticket: Ticket) {
  const decision = latest_send_back(sql, ticket);
  if (!has_feedback(decision)) return null;
  const row = sql.get<AttemptRow>(
    `SELECT ${ATTEMPT_COLUMNS} FROM ticket_step_attempts WHERE ticket_id=? AND EXISTS ` +
      "(SELECT 1 FROM json_each(decision_notes) WHERE json_extract(value,'$.operation_id')=?) " +
      'ORDER BY attempt_id DESC LIMIT 1',
    [ticket.id, decision.operation_id],
  );
  const delivery =
    row === undefined
      ? 'unknown'
      : notes_of(sql, row.attempt_id).some(
            (note) => note.operation_id === decision.operation_id && note.received,
          )
        ? 'delivered'
        : opener_delivery(sql, row);
  return { ...decision, delivery };
}

/** An opener that carries the current revision can enter an already running turn. */
export function opener_carries_send_back(sql: ReadSql, ticket: Ticket): boolean {
  const decision = latest_send_back(sql, ticket);
  return (
    has_feedback(decision) &&
    ticket.step_attempt !== null &&
    notes_of(sql, ticket.step_attempt.attempt_id).some(
      (note) => note.operation_id === decision.operation_id && !note.received,
    )
  );
}

/** A decision's note goes on the attempt it opened, the Ticket's open attempt. */
export function add_decision_note(tx: TransactionSql, ticket_id: string, note: DecisionNote): void {
  const row = open_row(tx, ticket_id);
  if (row === undefined) return;
  tx.run('UPDATE ticket_step_attempts SET decision_notes=? WHERE attempt_id=?', [
    JSON.stringify([...notes_of(tx, row.attempt_id), note]),
    row.attempt_id,
  ]);
}

/** The notes an attempt's opener carries. */
export function decision_notes(sql: ReadSql, attempt_id: number): DecisionNote[] {
  return notes_of(sql, attempt_id);
}

/**
 * The notes the next attempt must carry, taken from the latest attempt that holds notes, whether
 * it is still open or already closed (a filed proposal or a recovery closes one). They move only
 * when that attempt's opener did not reach the agent. Moving them clears the source, so they
 * travel once. A send-back for a completed stage remains in the record.
 */
function take_undelivered_notes(
  tx: TransactionSql,
  ticket_id: string,
  stage: string,
  retry_uncertain: boolean,
  unsent_attempt_id: number | undefined,
): DecisionNote[] {
  const source = tx.get<AttemptRow>(
    `SELECT ${ATTEMPT_COLUMNS} FROM ticket_step_attempts WHERE ticket_id=? AND decision_notes!='[]' ORDER BY attempt_id DESC LIMIT 1`,
    [ticket_id],
  );
  if (source === undefined) return [];
  const notes = notes_of(tx, source.attempt_id);
  if (notes.every((note) => note.received)) return [];
  const delivery = opener_delivery(tx, source);
  if (delivery === 'delivered') return [];
  if (
    !retry_uncertain &&
    source.attempt_id !== unsent_attempt_id &&
    (delivery === 'uncertain' || delivery === 'dispatching')
  )
    return [];
  const carried = notes.filter(
    (note) =>
      !note.received &&
      (source.stage === stage || !send_back_note(tx, ticket_id, note.operation_id)),
  );
  if (carried.length === 0) return [];
  tx.run('UPDATE ticket_step_attempts SET decision_notes=? WHERE attempt_id=?', [
    JSON.stringify(notes.filter((note) => !carried.includes(note))),
    source.attempt_id,
  ]);
  return carried;
}

/**
 * Close the open attempt and open a queued one when the Ticket has stage work due: its stage is
 * not terminal and no proposal waits for review. Stage entry, send back, restart and move use it.
 * The new attempt carries the notes whose opener never reached the agent.
 */
export function open_next_attempt(
  tx: TransactionSql,
  ticket_id: string,
  now: number,
  options: {
    opener_not_delivered?: boolean;
    retry_uncertain?: boolean;
    /** The new attempt resumes cut-off work: its place in a row of resumes, and why. */
    resume?: { count: number; reason: string };
  } = {},
): number | undefined {
  const previous = open_row(tx, ticket_id);
  // A resume whose opener never arrived is still a resume: the next opener keeps its warning,
  // and the cap keeps its count.
  const resume =
    options.resume ??
    (options.opener_not_delivered && previous !== undefined
      ? resume_of(tx, previous.attempt_id)
      : undefined);
  close_open_attempt(tx, ticket_id, now);
  const facts = ticket_facts(tx, ticket_id);
  if (facts === undefined || facts.stage_is_terminal || facts.has_pending_proposal) return;
  const carried = take_undelivered_notes(
    tx,
    ticket_id,
    facts.stage,
    options.retry_uncertain ?? false,
    options.opener_not_delivered ? previous?.attempt_id : undefined,
  );
  const attempt_id = insert_attempt(tx, ticket_id, facts.stage, 'queued', now);
  if (resume !== undefined)
    tx.run('UPDATE ticket_step_attempts SET resume_count=?,resume_reason=? WHERE attempt_id=?', [
      resume.count,
      resume.reason,
      attempt_id,
    ]);
  if (resume !== undefined && options.opener_not_delivered && previous !== undefined)
    replace_resume_attempt(tx, previous.attempt_id, attempt_id);
  if (carried.length)
    tx.run('UPDATE ticket_step_attempts SET decision_notes=? WHERE attempt_id=?', [
      JSON.stringify(carried),
      attempt_id,
    ]);
  touch(tx, ticket_id, now);
  return attempt_id;
}

/**
 * The open attempt errored with notes its opener may not have delivered. The Ticket shows each
 * one, and a restart carries them to the next attempt.
 */
export function unresolved_notes(
  sql: ReadSql,
  ticket_id: string,
): { decision_id: string; status: string; message: string }[] {
  const row = open_row(sql, ticket_id);
  if (row === undefined || row.state !== 'errored') return [];
  const notes = notes_of(sql, row.attempt_id);
  if (opener_delivered(sql, row, notes)) return [];
  const fate = opener_delivery(sql, row);
  const status = ['refused', 'discarded'].includes(fate) ? fate : 'uncertain';
  return notes
    .filter((note) => !note.received)
    .map((note) => ({
      decision_id: note.operation_id,
      status,
      message: note.text,
    }));
}

/** The open attempt holds notes that have not reached the agent. */
export function has_undelivered_notes(sql: ReadSql, ticket_id: string): boolean {
  const row = open_row(sql, ticket_id);
  return row !== undefined && !opener_delivered(sql, row, notes_of(sql, row.attempt_id));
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
 * The opener was handed to delivery. A restart before this point means it was never sent.
 */
export function opener_dispatched(
  tx: TransactionSql,
  attempt_id: number,
  /** The change list of `apply()` carries the time. The writer itself reads none. */
  _now: number,
): void {
  tx.run(
    "UPDATE ticket_step_attempts SET opener_dispatch='dispatch_started' WHERE attempt_id=? AND opener_dispatch='prepared'",
    [attempt_id],
  );
}

export function is_paired_stage(tx: ReadSql, ticket_id: string): boolean {
  return ticket_facts(tx, ticket_id)?.ownership_mode === 'user';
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
  const any = attempt_row(tx, attempt_id);
  if (any === undefined) return;
  if (outcome.kind === 'delivered' && any.opener_dispatch === 'dispatch_started') {
    const notes = notes_of(tx, attempt_id);
    if (notes.some((note) => !note.received)) {
      tx.run('UPDATE ticket_step_attempts SET decision_notes=? WHERE attempt_id=?', [
        JSON.stringify(notes.map((note) => ({ ...note, received: true }))),
        attempt_id,
      ]);
    }
  }
  const row = holds(tx, attempt_id, 'active');
  if (row === null || (row.turn_number !== null && row.opener_dispatch === null)) return;
  const paired = is_paired_stage(tx, row.ticket_id);
  if (outcome.kind === 'accepted' || outcome.kind === 'delivered') {
    if (
      paired &&
      (outcome.kind === 'delivered' ||
        !notes_of(tx, attempt_id).some((note) =>
          send_back_note(tx, row.ticket_id, note.operation_id),
        ))
    ) {
      set_state(tx, row, 'waiting', now);
      touch(tx, row.ticket_id, now);
    }
    return;
  }
  if (outcome.kind === 'uncertain') return fail(tx, row, 'delivery uncertain', now);
  if (outcome.kind === 'refused' && !paired && START_FAILURES.has(outcome.reason ?? ''))
    return fail(tx, row, `could not start (${outcome.reason})`, now);
  // Cut-off work that the conversation will not take back needs a person, not another opener.
  if (outcome.kind === 'refused' && resume_count(tx, attempt_id) > 0)
    return fail(
      tx,
      row,
      `the resume opener was refused (${outcome.reason ?? 'no reason given'})`,
      now,
    );
  open_next_attempt(tx, row.ticket_id, now, { opener_not_delivered: true });
}

/** The opener was never handed to the conversation. The step is due again. */
export function opener_not_sent(tx: TransactionSql, attempt_id: number, now: number): void {
  const row = holds(tx, attempt_id, 'active');
  if (row === null || row.turn_number !== null) return;
  if (resume_count(tx, attempt_id) > 0 && resume_delivery_pending(tx, attempt_id)) return;
  open_next_attempt(tx, row.ticket_id, now, { opener_not_delivered: true });
}

/** The attempt errors. Its supervisor hears of it once, through the error alert the rule set derives. */
function fail(tx: TransactionSql, row: AttemptRow, reason: string, now: number): void {
  set_state(tx, row, 'errored', now, reason);
  touch(tx, row.ticket_id, now);
}

/**
 * The step failed: a restart that could not finish, or a test's setup. Changes nothing unless the
 * Ticket still holds the expected attempt. With no open attempt, an errored one opens, so nothing
 * starts until someone restarts the Worker.
 */
export function fail_attempt(
  tx: TransactionSql,
  ticket_id: string,
  expected: ExpectedAttempt,
  reason: string,
  now: number,
): void {
  const row = open_row(tx, ticket_id);
  if (expected.attempt_id === null) {
    if (row !== undefined) return;
    const facts = ticket_facts(tx, ticket_id);
    if (facts === undefined) return;
    insert_attempt(tx, ticket_id, facts.stage, 'errored', now, reason);
    touch(tx, ticket_id, now);
    return;
  }
  if (row === undefined || row.attempt_id !== expected.attempt_id || row.state !== expected.state)
    return;
  fail(tx, row, reason, now);
}

/** The attempt the Ticket holds now, as a guarded event expects it. */
export function expected_open_attempt(sql: ReadSql, ticket_id: string): ExpectedAttempt {
  const row = open_row(sql, ticket_id);
  return row === undefined
    ? { attempt_id: null, state: null }
    : { attempt_id: Number(row.attempt_id), state: row.state as StepAttempt['state'] };
}

/**
 * A work move ends the attempt that it moved, active or waiting: the move stops the old turn, and
 * a stop leaves the attempt waiting. The step starts again on the new machine.
 */
export function release_for_move(
  tx: TransactionSql,
  ticket_id: string,
  attempt_id: number,
  now: number,
): void {
  const row = open_row(tx, ticket_id);
  if (row === undefined || row.attempt_id !== attempt_id) return;
  if (row.state !== 'active' && row.state !== 'waiting') return;
  open_next_attempt(tx, ticket_id, now);
}

/**
 * A turn started in the Ticket's conversation while this attempt is open on a Worker-owned stage:
 * the opener's own turn, or a later one, such as a person's message to a Worker that waits. The
 * attempt is active and follows that turn. A queued or errored attempt is not the turn's.
 */
export function attempt_started(
  tx: TransactionSql,
  attempt_id: number,
  turn_number: number,
  now: number,
): void {
  const row = attempt_row(tx, attempt_id);
  if (row === undefined || (row.state !== 'active' && row.state !== 'waiting')) return;
  if (row.state === 'active' && row.turn_number === turn_number) return;
  // A Paired stage's attempt waits once its opener ran. Its turns are the conversation's.
  if (is_paired_stage(tx, row.ticket_id)) return;
  tx.run(
    "UPDATE ticket_step_attempts SET state='active',turn_number=?,updated_at=? WHERE attempt_id=?",
    [turn_number, now, attempt_id],
  );
  touch(tx, row.ticket_id, now);
}

/** The attempt is active and follows this turn. */
function following(tx: ReadSql, attempt_id: number, turn_number: number): AttemptRow | null {
  const row = holds(tx, attempt_id, 'active');
  return row !== null && row.turn_number === turn_number ? row : null;
}

/**
 * The turn the attempt follows ended without a proposal. That is not an error: the Worker can
 * have good reasons to stop (incident #34). The attempt waits, and a later turn takes it up again.
 */
export function attempt_waiting(
  tx: TransactionSql,
  attempt_id: number,
  turn_number: number,
  now: number,
): void {
  const row = following(tx, attempt_id, turn_number);
  if (row === null) return;
  set_state(tx, row, 'waiting', now);
  touch(tx, row.ticket_id, now);
}

/** The turn the attempt follows failed. The attempt errors, and its supervisor hears of it once. */
export function attempt_failed(
  tx: TransactionSql,
  attempt_id: number,
  turn_number: number,
  reason: string,
  now: number,
): void {
  const row = following(tx, attempt_id, turn_number);
  if (row === null) return;
  fail(tx, row, reason, now);
}

/**
 * The conversation compacted its working context during the turn the attempt follows. The rule
 * set derives one memory notice from it, so the Worker hears what it lost.
 */
export function conversation_compacted(
  tx: TransactionSql,
  attempt_id: number,
  turn_number: number,
  sequence: number,
  now: number,
): void {
  const row = following(tx, attempt_id, turn_number);
  if (row === null) return;
  tx.run('UPDATE ticket_step_attempts SET compacted_through_sequence=? WHERE attempt_id=?', [
    sequence,
    attempt_id,
  ]);
  touch(tx, row.ticket_id, now);
}

/** Resumes in a row for one step, after which an interruption errors the attempt instead. */
export const MAX_RESUMES_IN_A_ROW = 2;

/**
 * The turn the attempt follows was cut off: a deploy, a crash, or a lost process. The one recovery
 * rule: the attempt closes, and a resume attempt queues for the same stage, carrying the notes
 * whose opener never reached the agent. Its opener tells the Worker that the last turn was cut
 * off. After two resumes in a row the attempt errors with the reason instead, and its supervisor
 * hears of it once. A Ticket that reached Done or parked a proposal has no open attempt, so the
 * report finds nothing to resume.
 */
export function attempt_interrupted(
  tx: TransactionSql,
  attempt_id: number,
  turn_number: number,
  reason: string,
  now: number,
): number | undefined {
  const row = following(tx, attempt_id, turn_number);
  if (row === null) return;
  const resumes = resume_count(tx, attempt_id);
  if (resumes >= MAX_RESUMES_IN_A_ROW) {
    fail(
      tx,
      row,
      `the step was cut off ${resumes + 1} times in a row, the last time because ${reason}`,
      now,
    );
    return;
  }
  return open_next_attempt(tx, row.ticket_id, now, { resume: { count: resumes + 1, reason } });
}

/** Whether the captured attempt can take up a new turn in its original Worker conversation. */
export function read_resume_attempt(
  sql: ReadSql,
  attempt_id: number,
  conversation_id: string,
  at_admission = false,
): AttemptRow | null {
  const row = attempt_row(sql, attempt_id);
  if (!row || (row.state !== 'queued' && row.state !== 'active') || row.turn_number !== null)
    return null;
  const facts = ticket_facts(sql, row.ticket_id);
  if (
    !facts ||
    facts.stage !== row.stage ||
    facts.stage_is_terminal ||
    facts.has_pending_proposal ||
    (facts.ownership_mode !== 'worker' && facts.ownership_mode !== 'paired') ||
    facts.conversation_id !== conversation_id ||
    !sql.get(
      'SELECT 1 FROM tickets t JOIN conversations c ON c.conversation_id=t.conversation_id ' +
        'WHERE t.id=? AND t.machine_id=c.machine_id AND (?=0 OR t.is_backlogged=0)',
      [row.ticket_id, Number(at_admission)],
    ) ||
    (at_admission && is_blocked(sql, row.ticket_id))
  )
    return null;
  return row;
}

/** The backend settled an ordinary delivery that carried the captured attempt's recovery notice. */
export function settle_resume_attempt(
  tx: TransactionSql,
  attempt_id: number,
  conversation_id: string,
  turn_number: number,
  error_reason: string | null,
  now: number,
): boolean {
  const row = read_resume_attempt(tx, attempt_id, conversation_id);
  if (row === null) return false;
  if (error_reason !== null) fail(tx, row, error_reason, now);
  else {
    tx.run(
      "UPDATE ticket_step_attempts SET state='active',turn_number=?,opener_dispatch=NULL,updated_at=? WHERE attempt_id=?",
      [turn_number, now, attempt_id],
    );
    touch(tx, row.ticket_id, now);
  }
  return true;
}

function resume_count(sql: ReadSql, attempt_id: number): number {
  return Number(
    sql.get<{ resume_count: number }>(
      'SELECT resume_count FROM ticket_step_attempts WHERE attempt_id=?',
      [attempt_id],
    )?.resume_count ?? 0,
  );
}

function resume_of(
  sql: ReadSql,
  attempt_id: number,
): { count: number; reason: string } | undefined {
  const row = sql.get<{ resume_count: number; resume_reason: string | null }>(
    'SELECT resume_count,resume_reason FROM ticket_step_attempts WHERE attempt_id=?',
    [attempt_id],
  );
  return row !== undefined && row.resume_count > 0 && row.resume_reason !== null
    ? { count: Number(row.resume_count), reason: row.resume_reason }
    : undefined;
}

/** Why the attempt's opener resumes cut-off work, or null for an ordinary step. */
export function resume_reason(sql: ReadSql, attempt_id: number): string | null {
  return (
    sql.get<{ resume_reason: string | null }>(
      'SELECT resume_reason FROM ticket_step_attempts WHERE attempt_id=?',
      [attempt_id],
    )?.resume_reason ?? null
  );
}

/** Reaching Done ends the step: the attempt closes, and its notes with it. */
export function end_for_done(tx: TransactionSql, ticket_id: string, now: number): void {
  close_open_attempt(tx, ticket_id, now);
}

/** Read a ledger state as an opener outcome. Unsettled states are not outcomes yet. */
export function opener_outcome_from_ledger(
  state: string,
  reason: string | null,
): StepOpenerOutcome | null {
  switch (state) {
    case 'delivered':
      return { kind: 'delivered' };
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
 * Openers prepared before a crash that never reached delivery: their steps are due again.
 * Returns the Tickets whose openers it released.
 */
export function release_unsent_openers(tx: TransactionSql, now: number): string[] {
  const rows = tx.all<{ attempt_id: number; ticket_id: string }>(
    "SELECT attempt_id,ticket_id FROM ticket_step_attempts WHERE state='active' AND opener_dispatch='prepared' ORDER BY attempt_id",
  );
  for (const row of rows) {
    record_changed_ticket(row.ticket_id);
    opener_not_sent(tx, Number(row.attempt_id), now);
  }
  return rows.map((row) => row.ticket_id);
}
