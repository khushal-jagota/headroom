import type { CancellationOrigin } from '../conversation/cancellations.ts';
/**
 * The one owner of the `needs` table.
 *
 * `reconcile_ticket_needs` runs inside `apply()` after every intent, for each Ticket the intent
 * touched. It diffs the needs that the rule set derives against the stored rows. The mover takes
 * open needs, marks them in flight under one submission, and the recipient ledger settles them
 * through `settle_submission`, in the same write as the ledger's own settle.
 */
import { randomUUID } from 'node:crypto';
import type { Principal } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import {
  DERIVED_KINDS,
  NOTICE_SUBMISSION_PREFIX,
  type DerivedNeed,
  type NeedKind,
  type NeedState,
  type NoticeRecipient,
} from './contracts.ts';
import { derive_ticket_needs, step_opener_key, type TicketNeedFacts } from './logic/derive.ts';
import { same_principal, type ReviewHandoff } from '../tickets/logic/review_transfer.ts';
import { apply } from '../tickets/core/apply.ts';
import { opener_outcome_from_ledger } from '../tickets/data/step_attempts.ts';
import { MEMORY_NOTICE_MESSAGE_PREFIX } from '../runtime/worker_memory.ts';

/** A refused or dropped notice waits this long before the mover offers it again. */
const RETRY_AFTER_SECONDS = 5;

// A former holder hears about a committed move. Its event must survive the diff for current needs.
const FORMER_REVIEW_PREFIX = 'review_handoff:';
const FORMER_REVIEW = `need_key GLOB '${FORMER_REVIEW_PREFIX}*'`;
const CURRENT_REVIEW = `(kind='review_notice' AND NOT ${FORMER_REVIEW})`;

interface NeedRow {
  readonly need_key: string;
  readonly kind: NeedKind;
  readonly ticket_id: string | null;
  readonly recipient_kind: Principal['kind'];
  readonly recipient_id: string;
  readonly summary: string | null;
  readonly measure_source_id: string | null;
  readonly source_episode: number | null;
  readonly source_responsibility_revision: number | null;
  readonly state: NeedState;
  readonly submission_id: string | null;
}

function ticket_need_facts(sql: ReadSql, ticket_id: string): TicketNeedFacts | null {
  const row = sql.get<{
    title: string;
    parked_field: string | null;
    ceiling_holder: string;
    manager_kind: string;
    manager_id: string | null;
    manager_exists: number;
    holder_manager_exists: number;
    attempt_id: number | null;
    attempt_state: string | null;
    error_reason: string | null;
    opener_message_id: string | null;
    resumed_by_message: number | null;
    compacted_through_sequence: number | null;
    last_closed_attempt_id: number | null;
  }>(
    "SELECT t.title,json_extract(t.pending_proposal,'$.field') AS parked_field," +
      't.ceiling_holder,t.manager_kind,t.manager_id,' +
      'EXISTS (SELECT 1 FROM managers m WHERE m.id=t.manager_id) AS manager_exists,' +
      "EXISTS (SELECT 1 FROM managers m WHERE m.id=json_extract(t.ceiling_holder,'$.id')) AS holder_manager_exists," +
      'a.attempt_id,a.state AS attempt_state,a.error_reason,a.opener_message_id,a.compacted_through_sequence,' +
      '(a.turn_number IS NOT NULL AND a.opener_dispatch IS NULL) AS resumed_by_message,' +
      "(SELECT MAX(c.attempt_id) FROM ticket_step_attempts c WHERE c.ticket_id=t.id AND c.state='closed') AS last_closed_attempt_id " +
      "FROM tickets t LEFT JOIN ticket_step_attempts a ON a.ticket_id=t.id AND a.state!='closed' WHERE t.id=?",
    [ticket_id],
  );
  if (row === undefined) return null;
  const holder = JSON.parse(row.ceiling_holder) as Principal;
  const supervisor: Principal | null =
    row.manager_kind === 'chief'
      ? { kind: 'chief', id: 'chief' }
      : row.manager_id !== null && row.manager_exists
        ? { kind: 'manager', id: row.manager_id }
        : null;
  return {
    ticket_id,
    title: row.title,
    parked_field: row.parked_field,
    holder,
    supervisor,
    holder_can_receive:
      holder.kind === 'chief' || (holder.kind === 'manager' && !!row.holder_manager_exists),
    open_attempt:
      row.attempt_id === null
        ? null
        : {
            attempt_id: Number(row.attempt_id),
            state: row.attempt_state!,
            error_reason: row.error_reason,
            opener_message_id: row.opener_message_id,
            resumed_by_message: !!row.resumed_by_message,
            compacted_through_sequence:
              row.compacted_through_sequence === null
                ? null
                : Number(row.compacted_through_sequence),
          },
    last_closed_attempt_id:
      row.last_closed_attempt_id === null ? null : Number(row.last_closed_attempt_id),
  };
}

function insert(
  tx: TransactionSql,
  need: Pick<DerivedNeed, 'need_key' | 'kind' | 'recipient'> & {
    readonly ticket_id: string | null;
    readonly summary: string | null;
    readonly source?: { id: string; episode: number; responsibility_revision: number };
    readonly state?: NeedState;
    readonly submission_id?: string | null;
    readonly turn_stop_origin?: string | null;
  },
  now: number,
): void {
  tx.run(
    'INSERT OR IGNORE INTO needs(need_key,kind,ticket_id,recipient_kind,recipient_id,summary,measure_source_id,source_episode,source_responsibility_revision,state,submission_id,created_at,updated_at,turn_stop_origin) ' +
      'VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [
      need.need_key,
      need.kind,
      need.ticket_id,
      need.recipient.kind,
      need.recipient.id,
      need.summary,
      need.source?.id ?? null,
      need.source?.episode ?? null,
      need.source?.responsibility_revision ?? null,
      need.state ?? 'open',
      need.submission_id ?? null,
      now,
      now,
      need.turn_stop_origin ?? null,
    ],
  );
}

/**
 * Diff one Ticket's derived needs against its rows. A derived key without a row opens. A row whose
 * key is no longer derived goes when it is open or done. A notice in flight moves to `stopping`:
 * delivery still settles it. A step opener in flight is the Worker's running turn: a change that
 * stops a live turn moves it to `stopping`, and the mover interrupts the turn. Any other change
 * lets the turn finish, and the row goes. A done row is never reopened.
 *
 * A step opener also follows its attempt, which is the runner's own record: it goes in flight when
 * the attempt becomes active, and is done once a paired stage's opener ran and the attempt waits.
 */
export function reconcile_ticket_needs(
  tx: TransactionSql,
  ticket_id: string,
  now: number,
  options: { turn_stop_origin?: CancellationOrigin | null; handoff?: ReviewHandoff | null } = {},
): void {
  const facts = ticket_need_facts(tx, ticket_id);
  const derived = facts === null ? [] : derive_ticket_needs(facts);
  const keys = new Set(derived.map((need) => need.need_key));
  // When the Ticket is deleted, stop its completion and former-holder notices too.
  const kinds = facts === null ? [...DERIVED_KINDS, 'completion_notice'] : DERIVED_KINDS;
  const placeholders = kinds.map(() => '?').join(',');
  const rows = tx.all<Pick<NeedRow, 'need_key' | 'kind' | 'state'>>(
    `SELECT need_key,kind,state FROM needs WHERE ticket_id=? AND kind IN (${placeholders})` +
      (facts === null ? '' : ` AND NOT ${FORMER_REVIEW}`),
    [ticket_id, ...kinds],
  );
  const stored = new Map(rows.map((row) => [row.need_key, row.state]));
  const turn_stop_origin = options.turn_stop_origin
    ? JSON.stringify(options.turn_stop_origin)
    : null;
  let turn_stopping = rows.some((row) => row.kind === 'step_opener' && row.state === 'stopping');
  for (const row of rows) {
    if (keys.has(row.need_key)) continue;
    const stop =
      row.state === 'in_flight' && (row.kind !== 'step_opener' || turn_stop_origin !== null);
    if (stop) {
      // Free the current key. If the review returns before this submission settles, the old
      // submission must still drop and the new one must name the latest mover.
      tx.run(
        "UPDATE needs SET state='stopping',updated_at=?,turn_stop_origin=?," +
          'need_key=CASE WHEN ' +
          CURRENT_REVIEW +
          " THEN need_key||':stopping:'||submission_id ELSE need_key END WHERE need_key=?",
        [now, row.kind === 'step_opener' ? turn_stop_origin : null, row.need_key],
      );
      if (row.kind === 'step_opener') turn_stopping = true;
    } else if (row.state !== 'stopping')
      tx.run('DELETE FROM needs WHERE need_key=?', [row.need_key]);
  }
  // The turn of an attempt that already closed, such as one that filed the proposal now sent
  // back, can still be running. A change that stops a live turn stops that one too.
  if (turn_stop_origin !== null && !turn_stopping && facts?.last_closed_attempt_id != null)
    insert(
      tx,
      {
        need_key: step_opener_key(ticket_id, facts.last_closed_attempt_id),
        kind: 'step_opener',
        ticket_id,
        recipient: { kind: 'ticket', id: ticket_id },
        summary: null,
        state: 'stopping',
        turn_stop_origin,
      },
      now,
    );
  const attempt = facts?.open_attempt ?? null;
  for (const need of derived) {
    const state = stored.get(need.need_key);
    if (need.kind !== 'step_opener') {
      if (state === undefined) {
        const handoff = options.handoff;
        const summary =
          need.kind === 'review_notice' && handoff && facts
            ? `${new_review_holder_text(tx, facts.title, handoff)} ${need.summary}`
            : need.summary;
        insert(tx, { ...need, ticket_id, summary }, now);
      }
      // The occasion came back while its notice was still in delivery: it is wanted again.
      else if (state === 'stopping')
        tx.run("UPDATE needs SET state='in_flight',updated_at=? WHERE need_key=?", [
          now,
          need.need_key,
        ]);
      continue;
    }
    const running = attempt!.state === 'active';
    const ran = attempt!.state === 'waiting' || attempt!.resumed_by_message;
    if (state === undefined)
      insert(
        tx,
        {
          ...need,
          ticket_id,
          state: ran ? 'done' : running ? 'in_flight' : 'open',
          submission_id: running && !ran ? attempt!.opener_message_id : null,
        },
        now,
      );
    else if (running && !ran && state === 'open')
      tx.run("UPDATE needs SET state='in_flight',submission_id=?,updated_at=? WHERE need_key=?", [
        attempt!.opener_message_id,
        now,
        need.need_key,
      ]);
    else if (ran && (state === 'open' || state === 'in_flight'))
      tx.run("UPDATE needs SET state='done',submission_id=NULL,updated_at=? WHERE need_key=?", [
        now,
        need.need_key,
      ]);
  }
  if (facts !== null && options.handoff)
    write_former_review_notice(tx, ticket_id, facts.title, options.handoff, now);
}

/** Tickets whose step opener is open: their stage work waits for the mover. */
export function open_step_tickets(sql: ReadSql): string[] {
  return sql
    .all<{ id: string }>(
      "SELECT t.id FROM needs n JOIN tickets t ON t.id=n.ticket_id WHERE n.kind='step_opener' AND n.state='open' " +
        'AND t.integrity_error_reason IS NULL AND t.is_backlogged=0 ORDER BY t.updated_at,t.id',
    )
    .map((row) => row.id);
}

/** Running turns that a change asked to stop, with the conversation each runs in. */
export function stopping_turns(sql: ReadSql): {
  need_key: string;
  ticket_id: string;
  conversation_id: string | null;
  turn_stop_origin: string | null;
}[] {
  return sql.all(
    "SELECT n.need_key,n.ticket_id,t.conversation_id,n.turn_stop_origin FROM needs n LEFT JOIN tickets t ON t.id=n.ticket_id WHERE n.kind='step_opener' AND n.state='stopping'",
  );
}

/** A Ticket's turn is still being stopped, so its next opener waits. */
export function turn_is_stopping(sql: ReadSql, ticket_id: string): boolean {
  return (
    sql.get("SELECT 1 FROM needs WHERE ticket_id=? AND kind='step_opener' AND state='stopping'", [
      ticket_id,
    ]) !== undefined
  );
}

/** The turn has stopped, or was not running: the stop is done. */
export function turn_stopped(tx: TransactionSql, need_key: string): void {
  tx.run("DELETE FROM needs WHERE need_key=? AND state='stopping'", [need_key]);
}

/** A measure source failed. Its responsible Manager or the Chief hears of each episode once. */
export function write_source_failure_notice(
  tx: TransactionSql,
  notice: {
    source_id: string;
    episode: number;
    responsibility_revision: number;
    recipient: Principal;
    summary: string;
    now: number;
  },
): void {
  insert(
    tx,
    {
      need_key: `source_failure_notice:${notice.source_id}:${notice.episode}:${notice.responsibility_revision}`,
      kind: 'source_failure_notice',
      ticket_id: null,
      recipient: notice.recipient,
      summary: notice.summary,
      source: {
        id: notice.source_id,
        episode: notice.episode,
        responsibility_revision: notice.responsibility_revision,
      },
    },
    notice.now,
  );
}

/** A source notice is current while its episode is open under the same responsibility. */
function source_notice_is_current(sql: ReadSql, row: NeedRow): boolean {
  const source = sql.get<{ responsibility_revision: number }>(
    'SELECT responsibility_revision FROM measure_sources WHERE id=?',
    [row.measure_source_id],
  );
  if (!source || source.responsibility_revision !== row.source_responsibility_revision)
    return false;
  return (
    sql.get(
      'SELECT 1 FROM measure_source_failure_episodes WHERE source_id=? AND episode=? AND closed_at IS NULL',
      [row.measure_source_id, row.source_episode],
    ) !== undefined
  );
}

/**
 * An agent's message did not arrive: its sender hears once. A notice to a Ticket's Worker waits
 * while that Ticket is backlogged or blocked, and a Done Ticket's goes unsent.
 */
export function write_delivery_failure_notice(
  tx: TransactionSql,
  notice: { submission_id: string; sender: Principal; summary: string; now: number },
): void {
  insert(
    tx,
    {
      need_key: `delivery_failure_notice:${notice.submission_id}`,
      kind: 'delivery_failure_notice',
      ticket_id: notice.sender.kind === 'ticket' ? notice.sender.id : null,
      recipient: notice.sender,
      summary: notice.summary,
    },
    notice.now,
  );
}

/** How a notice names a principal. */
function principal_name(sql: ReadSql, principal: Principal): string {
  if (principal.kind === 'owner') return 'The owner';
  if (principal.kind === 'chief') return 'The Chief';
  const table = principal.kind === 'manager' ? 'managers' : 'tickets';
  const title = sql.get<{ title: string }>(`SELECT title FROM ${table} WHERE id=?`, [
    principal.id,
  ])?.title;
  return `${principal.kind === 'manager' ? 'Manager' : 'Ticket'} ${title ?? principal.id}`;
}

function review_holder_name(sql: ReadSql, principal: Principal): string {
  if (principal.kind === 'owner') return 'The user';
  return principal_name(sql, principal).replace(/^Manager /, '');
}

function new_review_holder_text(sql: ReadSql, title: string, handoff: ReviewHandoff): string {
  return same_principal(handoff.actor, handoff.next)
    ? `You now hold the review of ${title}.`
    : `${review_holder_name(sql, handoff.actor)} moved the review of ${title} to you.`;
}

function write_former_review_notice(
  tx: TransactionSql,
  ticket_id: string,
  title: string,
  handoff: ReviewHandoff,
  now: number,
): void {
  const { actor, previous, next, proposal_id } = handoff;
  if (same_principal(actor, next) || same_principal(actor, previous)) return;
  const to =
    next.kind === 'owner' || next.kind === 'chief'
      ? review_holder_name(tx, next).replace(/^The /, 'the ')
      : review_holder_name(tx, next);
  insert(
    tx,
    {
      need_key: `${FORMER_REVIEW_PREFIX}${ticket_id}:${proposal_id}:${previous.kind}:${previous.id}`,
      kind: 'review_notice',
      ticket_id,
      // For the user, the destination is this Ticket's conversation, with no Worker prompt.
      recipient: previous.kind === 'owner' ? { kind: 'ticket', id: ticket_id } : previous,
      summary: `${review_holder_name(tx, actor)} moved the review of ${title} to ${to}.`,
    },
    now,
  );
}

/**
 * A Ticket moved to another Manager or the Chief. The new one hears once, unless it made the move
 * itself. The old one is not told.
 */
export function write_assignment_notice(
  tx: TransactionSql,
  move: {
    ticket_id: string;
    from: Principal;
    to: Principal;
    actor: Principal | null;
    now: number;
  },
): void {
  if (move.actor?.kind === move.to.kind && move.actor.id === move.to.id) return;
  const title = tx.get<{ title: string }>('SELECT title FROM tickets WHERE id=?', [
    move.ticket_id,
  ])?.title;
  const by = move.actor === null ? 'Panels' : principal_name(tx, move.actor);
  insert(
    tx,
    {
      need_key: `assignment_notice:${move.ticket_id}:${move.to.kind}:${move.to.id}:${move.now}`,
      kind: 'assignment_notice',
      ticket_id: move.ticket_id,
      recipient: move.to,
      summary: `${by} moved Ticket \`${move.ticket_id}\` (${title}) to you from ${principal_name(tx, move.from).replace(/^The /, 'the ')}.`,
    },
    move.now,
  );
}

/** A Ticket finished. Its assignee hears once, unless it approved the final field itself. */
export function write_completion_notice(
  tx: TransactionSql,
  completion: {
    ticket_id: string;
    title: string;
    stage: string;
    recipient: Principal;
    actor: Principal | null;
    body: string;
    now: number;
  },
): void {
  const { ticket_id, title, stage, recipient, actor, body, now } = completion;
  if (actor?.kind === recipient.kind && actor.id === recipient.id) return;
  const decision =
    actor === null ? 'Panels accepted automatically' : `${principal_name(tx, actor)} approved`;
  const line = body.trim().split(/\r?\n/, 1)[0]!;
  const excerpt = line.length > 160 ? line.slice(0, 159).trimEnd() + '…' : line;
  insert(
    tx,
    {
      need_key: `completion_notice:${ticket_id}`,
      kind: 'completion_notice',
      ticket_id,
      recipient,
      summary: `Ticket \`${ticket_id}\` (${title}) reached ${stage}. ${decision}.${excerpt ? ` ${excerpt}` : ''}`,
    },
    now,
  );
}

/** A recipient Ticket that a Panels message must not reach now. */
const TICKET_PAUSED =
  "EXISTS (SELECT 1 FROM tickets r WHERE r.id=n.recipient_id AND (r.is_backlogged=1 OR EXISTS (SELECT 1 FROM ticket_blocks b JOIN tickets blocker ON blocker.id=b.blocking_ticket_id WHERE b.blocked_ticket_id=r.id AND blocker.stage!='done')))";

const OWNER_REVIEW = "(n.recipient_kind='ticket' AND n.kind='review_notice')";
const NOTICE_RECIPIENT_KIND = `CASE WHEN ${OWNER_REVIEW} THEN 'owner' ELSE n.recipient_kind END`;

/** Open notices the mover may offer now. Backlog pauses reviews, but not former-holder notices. */
const OFFERABLE =
  "n.state='open' AND (n.not_before IS NULL OR n.not_before<=?) " +
  `AND (n.recipient_kind IN ('chief','manager') OR ${OWNER_REVIEW} OR (n.recipient_kind='ticket' AND n.kind='delivery_failure_notice' AND NOT ` +
  TICKET_PAUSED +
  ')) ' +
  `AND NOT (${CURRENT_REVIEW} AND EXISTS (SELECT 1 FROM tickets t WHERE t.id=n.ticket_id AND t.is_backlogged=1))`;

/** A Done Ticket's Worker no longer hears of its undelivered messages. */
function drop_notices_to_done_tickets(tx: TransactionSql): void {
  tx.run(
    "DELETE FROM needs WHERE kind='delivery_failure_notice' AND state='open' AND recipient_kind='ticket' " +
      "AND EXISTS (SELECT 1 FROM tickets t WHERE t.id=needs.recipient_id AND t.stage='done')",
  );
}

function cutoff_filter(cutoff: number | undefined): string {
  return cutoff === undefined
    ? ''
    : ' AND EXISTS (SELECT 1 FROM tickets s WHERE s.id=n.ticket_id AND s.created_at>=?)';
}

/** The recipients with open notices, oldest first. */
export function notice_recipients(
  sql: ReadSql,
  options: { now: number; automatic_tickets_created_after?: number },
): NoticeRecipient[] {
  const cutoff = options.automatic_tickets_created_after;
  return sql
    .all<{ destination_kind: NoticeRecipient['kind']; recipient_id: string }>(
      `SELECT ${NOTICE_RECIPIENT_KIND} AS destination_kind,n.recipient_id,MIN(n.created_at) AS first ` +
        `FROM needs n WHERE ${OFFERABLE}${cutoff_filter(cutoff)} ` +
        'GROUP BY destination_kind,n.recipient_id ORDER BY first,destination_kind,n.recipient_id',
      cutoff === undefined ? [options.now] : [options.now, cutoff],
    )
    .map((row) => ({ kind: row.destination_kind, id: row.recipient_id }));
}

/** One message for one recipient, carrying every notice it holds. */
export interface NoticeSubmission {
  readonly submission_id: string;
  readonly recipient: NoticeRecipient;
  readonly message: string;
}

function compose_message(summaries: readonly string[]): string {
  return (
    'Review these new events that need your attention:\n\n' +
    summaries.map((summary) => `- ${summary}`).join('\n') +
    '\n\nRead the canonical source or Ticket state before you act. These events can share one turn.'
  );
}

/**
 * Take every offerable notice of one recipient into one submission: they go in flight under one
 * submission id. A source notice whose episode ended goes first. Returns null when nothing is left.
 */
export function claim_notice_submission(
  tx: TransactionSql,
  recipient: NoticeRecipient,
  options: { now: number; automatic_tickets_created_after?: number },
): NoticeSubmission | null {
  if (recipient.kind === 'ticket') drop_notices_to_done_tickets(tx);
  const cutoff = options.automatic_tickets_created_after;
  const rows = tx.all<NeedRow>(
    `SELECT n.* FROM needs n WHERE ${OFFERABLE}${cutoff_filter(cutoff)} AND ${NOTICE_RECIPIENT_KIND}=? AND n.recipient_id=? ` +
      'ORDER BY n.created_at,n.rowid',
    [options.now, ...(cutoff === undefined ? [] : [cutoff]), recipient.kind, recipient.id],
  );
  const current = rows.filter((row) => {
    if (row.kind !== 'source_failure_notice' || source_notice_is_current(tx, row)) return true;
    tx.run('DELETE FROM needs WHERE need_key=?', [row.need_key]);
    return false;
  });
  if (current.length === 0) return null;
  const submission_id = NOTICE_SUBMISSION_PREFIX + randomUUID().replaceAll('-', '');
  for (const row of current)
    tx.run("UPDATE needs SET state='in_flight',submission_id=?,updated_at=? WHERE need_key=?", [
      submission_id,
      options.now,
      row.need_key,
    ]);
  const summaries = current.map((row) => row.summary!);
  return {
    submission_id,
    recipient,
    message: recipient.kind === 'owner' ? summaries.join('\n') : compose_message(summaries),
  };
}

/** A derived need is kept as done; a written one has nothing left to do and goes. */
function finish(tx: TransactionSql, submission_id: string, now: number): void {
  tx.run(
    `DELETE FROM needs WHERE submission_id=? AND (state='stopping' OR ${FORMER_REVIEW} OR kind NOT IN (${DERIVED_KINDS.map(() => '?').join(',')}))`,
    [submission_id, ...DERIVED_KINDS],
  );
  tx.run(
    "UPDATE needs SET state='done',submission_id=NULL,updated_at=? WHERE submission_id=? AND state='in_flight'",
    [now, submission_id],
  );
}

/**
 * The submission never reached a conversation, or the conversation refused it. Its needs are
 * open again; with `retry_after`, only after the retry wait. Needs whose occasion ended go.
 */
export function return_submission(
  tx: TransactionSql,
  submission_id: string,
  now: number,
  options: { retry_after?: boolean } = {},
): void {
  tx.run("DELETE FROM needs WHERE submission_id=? AND state='stopping'", [submission_id]);
  tx.run(
    "UPDATE needs SET state='open',submission_id=NULL,not_before=?,updated_at=? WHERE submission_id=? AND state='in_flight'",
    [options.retry_after ? now + RETRY_AFTER_SECONDS : null, now, submission_id],
  );
}

/**
 * The recipient ledger settled a prompt. A step opener's fate goes to the attempt that sent it,
 * through `apply()`. Notices settle here: delivered and uncertain finish them (an uncertain notice
 * may have arrived, so it is not sent again), a refusal or a drop returns them after the retry
 * wait. Called in the same write as the ledger's settle.
 */
export function settle_submission(
  tx: TransactionSql,
  sender_message_id: string,
  state: string,
  now: number,
  reason: string | null = null,
): void {
  if (!sender_message_id.startsWith(NOTICE_SUBMISSION_PREFIX)) {
    settle_step_opener(tx, sender_message_id, state, reason, now);
    return;
  }
  if (state === 'delivered' || state === 'uncertain') finish(tx, sender_message_id, now);
  else if (state === 'refused' || state === 'discarded')
    return_submission(tx, sender_message_id, now, { retry_after: true });
}

/** A step opener in flight under this submission: its attempt hears the ledger's outcome. */
function settle_step_opener(
  tx: TransactionSql,
  submission_id: string,
  state: string,
  reason: string | null,
  now: number,
): void {
  const step = tx.get<{ attempt_id: number }>(
    "SELECT a.attempt_id FROM needs n JOIN ticket_step_attempts a ON a.opener_message_id=n.submission_id WHERE n.kind='step_opener' AND n.submission_id=?",
    [submission_id],
  );
  if (step === undefined) return;
  const outcome = opener_outcome_from_ledger(state, reason);
  if (outcome !== null) apply(tx, 'opener_outcome', Number(step.attempt_id), outcome, now);
}

/** Delivery recognises a notice by its submission id. */
export function is_notice_submission(sender_message_id: string | null): boolean {
  return sender_message_id !== null && sender_message_id.startsWith(NOTICE_SUBMISSION_PREFIX);
}

/**
 * A queued notice is about to leave delivery's queue. It goes only if every notice in it is still
 * wanted now. Otherwise delivery drops it, the notices that are still wanted open again, and the
 * mover sends them in a fresh message. Returns the drop reason, or null to send.
 */
export function admit_notice_submission(
  tx: TransactionSql,
  sender_message_id: string,
  now: number,
): string | null {
  const rows = tx.all<NeedRow>('SELECT * FROM needs WHERE submission_id=?', [sender_message_id]);
  const reasons = new Set<string>();
  if (rows.length === 0) reasons.add('notice_needs_ended');
  for (const row of rows) {
    if (row.state === 'stopping') reasons.add('notice_occasion_ended');
    else if (row.kind === 'source_failure_notice' && !source_notice_is_current(tx, row)) {
      tx.run('DELETE FROM needs WHERE need_key=?', [row.need_key]);
      reasons.add('source_failure_changed');
    } else if (
      row.kind === 'review_notice' &&
      !row.need_key.startsWith(FORMER_REVIEW_PREFIX) &&
      tx.get('SELECT 1 FROM tickets WHERE id=? AND is_backlogged=1', [row.ticket_id])
    )
      reasons.add('ticket_backlogged');
  }
  if (reasons.size === 0) return null;
  return_submission(tx, sender_message_id, now);
  return [...reasons].sort().join(',');
}

/**
 * The `pre_dispatch_validate` hook: a held message is about to leave delivery's queue. A notice
 * goes as `admit_notice_submission` decides. A step opener or a memory notice goes only while its
 * need is still wanted: a send back, Done or a restart that ended its attempt drops it, and the
 * next attempt's opener carries the work. Any other message is not a need's, and goes. Returns
 * the drop reason, or null to send.
 */
export function pre_dispatch_validate(
  tx: TransactionSql,
  sender_message_id: string | null,
  now: number,
): string | null {
  if (sender_message_id === null) return null;
  if (is_notice_submission(sender_message_id))
    return admit_notice_submission(tx, sender_message_id, now);
  const need = tx.get<{ state: string }>(
    "SELECT state FROM needs WHERE submission_id=? AND kind IN ('step_opener','memory_notice')",
    [sender_message_id],
  );
  if (need !== undefined) {
    if (need.state !== 'stopping') return null;
    tx.run("DELETE FROM needs WHERE submission_id=? AND state='stopping'", [sender_message_id]);
    return 'need_ended';
  }
  // The need has gone with its attempt.
  if (sender_message_id.startsWith(MEMORY_NOTICE_MESSAGE_PREFIX)) return 'need_ended';
  const opener = tx.get(
    'SELECT 1 FROM ticket_step_attempts WHERE opener_message_id=? AND ' +
      "(state IN ('closed','errored') OR (turn_number IS NOT NULL AND opener_dispatch IS NULL))",
    [sender_message_id],
  );
  return opener === undefined ? null : 'need_ended';
}

/**
 * Tickets whose memory notice is open and can go now: the step's turn runs, so the notice steers
 * into it, and the Ticket is not backlogged. A waiting attempt's notice goes in its next turn,
 * so the notice never wakes an idle Worker on its own.
 */
export function open_memory_notice_tickets(sql: ReadSql): string[] {
  return sql
    .all<{ ticket_id: string }>(
      "SELECT n.ticket_id FROM needs n JOIN tickets t ON t.id=n.ticket_id JOIN ticket_step_attempts a ON a.ticket_id=n.ticket_id AND a.state='active' " +
        "WHERE n.kind='memory_notice' AND n.state='open' AND t.is_backlogged=0 ORDER BY n.created_at,n.ticket_id",
    )
    .map((row) => row.ticket_id);
}

/**
 * The mover takes a Ticket's open memory notice to send under `submission_id`. It is done at
 * once: a memory notice is sent at most once, whatever its fate. Its row keeps the submission id
 * while the need is wanted, so `pre_dispatch_validate` can still drop a held copy. False when no
 * memory notice is open.
 */
export function take_memory_notice(
  tx: TransactionSql,
  ticket_id: string,
  submission_id: string,
  now: number,
): boolean {
  return (
    tx.run(
      "UPDATE needs SET state='done',submission_id=?,updated_at=? WHERE ticket_id=? AND kind='memory_notice' AND state='open'",
      [submission_id, now, ticket_id],
    ).changes > 0
  );
}

/**
 * Notices that a stopped process took and never handed to delivery are open again. A notice that
 * reached the recipient ledger stays in flight: the ledger's own recovery settles it.
 */
export function release_unsent_submissions(tx: TransactionSql, now: number): void {
  tx.run(
    "UPDATE needs SET state='open',submission_id=NULL,updated_at=? WHERE state='in_flight' AND submission_id LIKE ? " +
      "AND NOT EXISTS (SELECT 1 FROM recipient_deliveries r WHERE substr(r.submission_id,instr(r.submission_id,':')+1)=needs.submission_id)",
    [now, NOTICE_SUBMISSION_PREFIX + '%'],
  );
  tx.run(
    "DELETE FROM needs WHERE state='stopping' AND submission_id LIKE ? AND NOT EXISTS " +
      "(SELECT 1 FROM recipient_deliveries r WHERE substr(r.submission_id,instr(r.submission_id,':')+1)=needs.submission_id)",
    [NOTICE_SUBMISSION_PREFIX + '%'],
  );
}
