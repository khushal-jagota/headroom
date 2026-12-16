import { createHash } from 'node:crypto';
import { conversation_awaiting_answer } from '../conversation/publication/coordinator.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { notice_after_commit } from '../core/database/index.ts';
import { ATTENTION_CHANGED } from '../core/changes/index.ts';
import { capture_gate } from '../attention/history.ts';
import { optional_edge_context_json } from './context.ts';
import { workflow_from_row } from '../worker_types/store.ts';
import { ticket_actions, derive_ticket_status } from '../tickets/logic/status_presentation.ts';
import type { EdgeKey } from './contracts.ts';
// Task alerts describe a current obligation; message and error edges remain facts.
export const TASK_ALERT_IS_CURRENT = `(d.subject_kind!='ticket'
  OR d.notification_type NOT IN ('awaiting_approval','assigned','awaiting_answer')
  OR (EXISTS (SELECT 1 FROM tickets t WHERE t.id=d.subject_id AND t.is_backlogged=0)
    AND EXISTS (SELECT 1 FROM notification_attention_state a
      WHERE a.subject_kind=d.subject_kind AND a.subject_id=d.subject_id
        AND a.notification_type=d.notification_type AND a.active=1 AND a.generation=d.generation)))`;
export function task_alert_is_current(sql: ReadSql, edge: EdgeKey): boolean {
  return !!sql.get<{ current: number }>(
    `SELECT ${TASK_ALERT_IS_CURRENT} AS current FROM
      (SELECT ? AS subject_kind,? AS subject_id,? AS notification_type,? AS generation) d`,
    [edge.subject_kind, edge.subject_id, edge.notification_type, edge.generation],
  )?.current;
}
export interface ConversationAttention {
  unread_message: boolean;
  pending_ask: boolean;
  errored: boolean;
  latest_sequence: number;
  occurred_at: number;
}
export interface ConversationAttentionSnapshot {
  conversation_id: string;
  latest_sequence: number;
  owner_read_through_sequence: number;
  error_acknowledged_through_sequence: number;
  latest_message_sequence: number;
  pending_permission_ask_ids: ReadonlySet<string>;
  pending_user_input_request_ids: ReadonlySet<string>;
  errored: boolean;
  /** The later of the conversation's creation and its newest event. */
  occurred_at: number;
  /** The newest event's time, or the creation time when there are no events. */
  latest_event_at: number;
}
export const NOTHING_WAITING: ConversationAttention = {
  unread_message: false,
  pending_ask: false,
  errored: false,
  latest_sequence: 0,
  occurred_at: 0,
};
interface AttentionEvent {
  kind: string;
  ask_id?: string;
  request_id?: string;
  ending?: string;
  dangerous_mode_option_id?: string | null;
}
export interface AttentionEventRecord {
  sequence: number;
  created_at: number;
  payload: AttentionEvent;
}
function advance_pending(permission: Set<string>, input: Set<string>, event: AttentionEvent): void {
  if (event.kind === 'turn_ended') {
    permission.clear();
    input.clear();
  } else if (
    event.kind === 'permission_asked' &&
    event.ask_id != null &&
    // Dangerous mode answers this ask at once, so it raises no alert unless it is released.
    event.dangerous_mode_option_id == null
  )
    permission.add(event.ask_id);
  // Dangerous mode did not answer it after all, so from now on it waits like any other ask.
  else if (event.kind === 'dangerous_mode_released' && event.ask_id != null)
    permission.add(event.ask_id);
  else if (event.kind === 'permission_answered' && event.ask_id != null)
    permission.delete(event.ask_id);
  else if (event.kind === 'user_input_requested' && event.request_id != null)
    input.add(event.request_id);
  else if (
    ['user_input_answered', 'user_input_failed'].includes(event.kind) &&
    event.request_id != null
  )
    input.delete(event.request_id);
}
/** The one fold from events to attention. A replay and an advance both use it. */
function fold_events(
  snapshot: ConversationAttentionSnapshot,
  events: Iterable<AttentionEventRecord>,
): ConversationAttentionSnapshot {
  const permission = new Set(snapshot.pending_permission_ask_ids);
  const input = new Set(snapshot.pending_user_input_request_ids);
  let { latest_sequence, latest_message_sequence, errored, occurred_at, latest_event_at } =
    snapshot;
  let first = latest_sequence === 0;
  for (const { sequence, created_at, payload } of events) {
    latest_sequence = sequence;
    occurred_at = Math.max(occurred_at, created_at);
    latest_event_at = first ? created_at : Math.max(latest_event_at, created_at);
    first = false;
    if (payload.kind === 'message_to_owner') latest_message_sequence = sequence;
    advance_pending(permission, input, payload);
    if (sequence > snapshot.error_acknowledged_through_sequence) {
      if (payload.kind === 'prompt') errored = false;
      else if (payload.kind === 'turn_ended') errored = payload.ending === 'failed';
    }
  }
  return {
    ...snapshot,
    latest_sequence,
    latest_message_sequence,
    pending_permission_ask_ids: permission,
    pending_user_input_request_ids: input,
    errored,
    occurred_at,
    latest_event_at,
  };
}
interface AttentionHead {
  database_file: string;
  latest_sequence: number;
  owner_read_through_sequence: number;
  created_at: number;
  error_acknowledged_through_sequence: number;
  last_kind: string | null;
  /** A digest, so a kept head does not hold a large payload in memory. */
  last_payload_digest: string | null;
  last_created_at: number | null;
}
/** One indexed row: the conversation, its acknowledgement, and its newest event. */
function attention_head(sql: ReadSql, conversation_id: string): AttentionHead | undefined {
  const row = sql.get<Omit<AttentionHead, 'last_payload_digest'> & { last_payload: string | null }>(
    `SELECT (SELECT file FROM pragma_database_list WHERE name='main') database_file,
      c.latest_sequence,c.owner_read_through_sequence,c.created_at,
      COALESCE(a.through_sequence,0) error_acknowledged_through_sequence,
      e.kind last_kind,e.payload last_payload,e.created_at last_created_at
     FROM conversations c LEFT JOIN conversation_error_acknowledgements a
       ON a.conversation_id=c.conversation_id
     LEFT JOIN conversation_events e
       ON e.conversation_id=c.conversation_id AND e.sequence=c.latest_sequence
     WHERE c.conversation_id=?`,
    [conversation_id],
  );
  if (!row) return undefined;
  const { last_payload, ...head } = row;
  return {
    ...head,
    last_payload_digest:
      last_payload === null ? null : createHash('sha256').update(last_payload).digest('base64'),
  };
}
interface KeptAttention {
  snapshot: ConversationAttentionSnapshot;
  head: AttentionHead;
}
/**
 * The last attention state of each conversation this process saw, keyed by database file
 * and conversation. Each use compares it with the database head, so a rolled-back write
 * or another writer causes a replay, not a stale answer.
 */
const kept_attention = new Map<string, KeptAttention>();
function kept_key(head: AttentionHead, conversation_id: string): string {
  return `${head.database_file}\0${conversation_id}`;
}
function same_head(kept: AttentionHead, head: AttentionHead): boolean {
  return (
    kept.latest_sequence === head.latest_sequence &&
    kept.created_at === head.created_at &&
    kept.error_acknowledged_through_sequence === head.error_acknowledged_through_sequence &&
    kept.last_kind === head.last_kind &&
    kept.last_created_at === head.last_created_at &&
    kept.last_payload_digest === head.last_payload_digest
  );
}
/** The full replay from history, without the kept state. */
export function replay_conversation_attention(
  sql: ReadSql,
  conversation_id: string,
  head: AttentionHead | undefined = attention_head(sql, conversation_id),
): ConversationAttentionSnapshot | null {
  if (!head) return null;
  const events = sql.all<{ sequence: number; kind: string; payload: string; created_at: number }>(
    `SELECT sequence,kind,payload,created_at FROM conversation_events
     WHERE conversation_id=? ORDER BY sequence`,
    [conversation_id],
  );
  return fold_events(
    {
      conversation_id,
      latest_sequence: 0,
      owner_read_through_sequence: head.owner_read_through_sequence,
      error_acknowledged_through_sequence: head.error_acknowledged_through_sequence,
      latest_message_sequence: 0,
      pending_permission_ask_ids: new Set(),
      pending_user_input_request_ids: new Set(),
      errored: false,
      occurred_at: head.created_at,
      latest_event_at: head.created_at,
    },
    (function* () {
      // Parse one event at a time, so the parsed history is never all in memory.
      for (const event of events)
        yield {
          sequence: event.sequence,
          created_at: event.created_at,
          payload: { ...JSON.parse(event.payload), kind: event.kind } as AttentionEvent,
        };
    })(),
  );
}
/**
 * The version of the rules in `fold_events`. Change it whenever the fold changes, so each
 * kept checkpoint is replayed once from the history by the new rules.
 */
export const ATTENTION_RULES_VERSION = 1;
type StoredHead = Omit<AttentionHead, 'database_file'>;
interface StoredSnapshot extends Omit<
  ConversationAttentionSnapshot,
  'pending_permission_ask_ids' | 'pending_user_input_request_ids'
> {
  pending_permission_ask_ids: string[];
  pending_user_input_request_ids: string[];
}
function stored_head(head: AttentionHead): StoredHead {
  const { database_file: _, ...stored } = head;
  return stored;
}
/**
 * Resume from the checkpoint a previous server process kept, or null when it does not fit.
 * Panels only appends events, so the checkpoint plus the events after its head equals a full
 * replay, as long as the event at its head is still the same event.
 */
function resume_from_checkpoint(
  sql: ReadSql,
  conversation_id: string,
  head: AttentionHead,
): ConversationAttentionSnapshot | null {
  const row = sql.get<{ rules_version: number; head: string; snapshot: string }>(
    'SELECT rules_version,head,snapshot FROM conversation_attention_checkpoints WHERE conversation_id=?',
    [conversation_id],
  );
  if (!row || row.rules_version !== ATTENTION_RULES_VERSION) return null;
  let kept: StoredHead, stored: StoredSnapshot;
  try {
    kept = JSON.parse(row.head) as StoredHead;
    stored = JSON.parse(row.snapshot) as StoredSnapshot;
  } catch {
    // A damaged checkpoint is only a lost shortcut: the full replay answers instead.
    return null;
  }
  if (
    kept.latest_sequence > head.latest_sequence ||
    kept.created_at !== head.created_at ||
    kept.error_acknowledged_through_sequence !== head.error_acknowledged_through_sequence
  )
    return null;
  if (kept.latest_sequence > 0) {
    const event = sql.get<{ kind: string; payload: string; created_at: number }>(
      'SELECT kind,payload,created_at FROM conversation_events WHERE conversation_id=? AND sequence=?',
      [conversation_id, kept.latest_sequence],
    );
    if (
      !event ||
      event.kind !== kept.last_kind ||
      event.created_at !== kept.last_created_at ||
      createHash('sha256').update(event.payload).digest('base64') !== kept.last_payload_digest
    )
      return null;
  }
  const events = sql.all<{ sequence: number; kind: string; payload: string; created_at: number }>(
    `SELECT sequence,kind,payload,created_at FROM conversation_events
     WHERE conversation_id=? AND sequence>? ORDER BY sequence`,
    [conversation_id, kept.latest_sequence],
  );
  return fold_events(
    {
      ...stored,
      owner_read_through_sequence: head.owner_read_through_sequence,
      pending_permission_ask_ids: new Set(stored.pending_permission_ask_ids),
      pending_user_input_request_ids: new Set(stored.pending_user_input_request_ids),
    },
    events.map((event) => ({
      sequence: event.sequence,
      created_at: event.created_at,
      payload: { ...JSON.parse(event.payload), kind: event.kind } as AttentionEvent,
    })),
  );
}
/** Current attention from the kept state, replaying the history only when it is stale. */
export function conversation_attention_snapshot(
  sql: ReadSql,
  conversation_id: string,
): ConversationAttentionSnapshot | null {
  const head = attention_head(sql, conversation_id);
  if (!head) return null;
  const key = kept_key(head, conversation_id);
  const kept = kept_attention.get(key);
  if (kept && same_head(kept.head, head))
    return { ...kept.snapshot, owner_read_through_sequence: head.owner_read_through_sequence };
  const snapshot =
    resume_from_checkpoint(sql, conversation_id, head) ??
    replay_conversation_attention(sql, conversation_id, head)!;
  kept_attention.set(key, { snapshot, head });
  return snapshot;
}
/**
 * Write the conversation's current attention as its checkpoint, in the caller's transaction,
 * so the next server process starts from it. A checkpoint at the current head stays as it is.
 */
export function keep_attention_checkpoint(tx: TransactionSql, conversation_id: string): void {
  const snapshot = conversation_attention_snapshot(tx, conversation_id);
  const head = attention_head(tx, conversation_id);
  if (snapshot && head) write_checkpoint(tx, head, snapshot);
}
function write_checkpoint(
  tx: TransactionSql,
  head: AttentionHead,
  snapshot: ConversationAttentionSnapshot,
): void {
  if (snapshot.latest_sequence !== head.latest_sequence) return;
  const body = JSON.stringify(stored_head(head));
  const current = tx.get<{ rules_version: number; head: string }>(
    'SELECT rules_version,head FROM conversation_attention_checkpoints WHERE conversation_id=?',
    [snapshot.conversation_id],
  );
  if (current?.rules_version === ATTENTION_RULES_VERSION && current.head === body) return;
  const stored: StoredSnapshot = {
    ...snapshot,
    pending_permission_ask_ids: [...snapshot.pending_permission_ask_ids],
    pending_user_input_request_ids: [...snapshot.pending_user_input_request_ids],
  };
  tx.run(
    `INSERT INTO conversation_attention_checkpoints(conversation_id,rules_version,head,snapshot)
     VALUES(?,?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET
     rules_version=excluded.rules_version,head=excluded.head,snapshot=excluded.snapshot`,
    [snapshot.conversation_id, ATTENTION_RULES_VERSION, body, JSON.stringify(stored)],
  );
}
/**
 * True when the kept attention of the conversation equals a full replay of its history.
 * A false answer means a kept state is wrong: see `correct_kept_attention`.
 */
export function kept_attention_matches_replay(sql: ReadSql, conversation_id: string): boolean {
  const kept = conversation_attention_snapshot(sql, conversation_id);
  const replayed = replay_conversation_attention(sql, conversation_id);
  if (kept === null || replayed === null) return kept === replayed;
  const comparable = (snapshot: ConversationAttentionSnapshot) =>
    Object.entries({
      ...snapshot,
      pending_permission_ask_ids: [...snapshot.pending_permission_ask_ids].sort(),
      pending_user_input_request_ids: [...snapshot.pending_user_input_request_ids].sort(),
    }).sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify(comparable(kept)) === JSON.stringify(comparable(replayed));
}
/** Drop the kept attention of one conversation, so its next use replays the history. */
export function forget_kept_attention(tx: TransactionSql, conversation_id: string): void {
  tx.run('DELETE FROM conversation_attention_checkpoints WHERE conversation_id=?', [
    conversation_id,
  ]);
  for (const key of kept_attention.keys())
    if (key.endsWith(`\0${conversation_id}`)) kept_attention.delete(key);
}
function attention_of(snapshot: ConversationAttentionSnapshot): ConversationAttention {
  return {
    unread_message: snapshot.latest_message_sequence > snapshot.owner_read_through_sequence,
    pending_ask: !!(
      snapshot.pending_permission_ask_ids.size || snapshot.pending_user_input_request_ids.size
    ),
    errored: snapshot.errored,
    latest_sequence: snapshot.latest_sequence,
    occurred_at: snapshot.occurred_at,
  };
}
/**
 * Advances a snapshot with the events just written, and keeps the result for the next write
 * and, as a checkpoint in the same transaction, for the next server process.
 */
export function advance_conversation_attention(
  sql: TransactionSql,
  snapshot: ConversationAttentionSnapshot,
  written: readonly AttentionEventRecord[],
  options: { owner_read_through_sequence: number; occurred_at: number },
): ConversationAttention {
  const advanced = {
    ...fold_events(snapshot, written),
    owner_read_through_sequence: options.owner_read_through_sequence,
  };
  const head = attention_head(sql, snapshot.conversation_id);
  if (head && head.latest_sequence === advanced.latest_sequence) {
    kept_attention.set(kept_key(head, snapshot.conversation_id), { snapshot: advanced, head });
    write_checkpoint(sql, head, advanced);
  }
  return {
    ...attention_of(advanced),
    occurred_at: Math.max(advanced.occurred_at, options.occurred_at),
  };
}
export function conversation_attention(
  sql: ReadSql,
  conversation_id?: string,
): Map<string, ConversationAttention> {
  const ids =
    conversation_id === undefined
      ? sql
          .all<{
            conversation_id: string;
          }>('SELECT conversation_id FROM conversations ORDER BY conversation_id')
          .map((row) => row.conversation_id)
      : [conversation_id];
  const result = new Map<string, ConversationAttention>();
  for (const id of ids) {
    const snapshot = conversation_attention_snapshot(sql, id);
    if (snapshot)
      result.set(id, { ...attention_of(snapshot), occurred_at: snapshot.latest_event_at });
  }
  return result;
}
export function record_attention(
  sql: TransactionSql,
  subject_kind: string,
  subject_id: string,
  notification_type: string,
  active: boolean,
  now: number,
  gate = true,
): void {
  const prior = sql.get<{ active: number; generation: number }>(
    `SELECT active,generation FROM notification_attention_state
     WHERE subject_kind=? AND subject_id=? AND notification_type=?`,
    [subject_kind, subject_id, notification_type],
  );
  if (prior && !!prior.active === active) return;
  notice_after_commit(sql, ATTENTION_CHANGED);
  let generation = prior?.generation ?? 0;
  if (gate && subject_kind === 'ticket' && notification_type === 'awaiting_approval')
    capture_gate(sql, { ticket_id: subject_id, active, now });
  if (active) {
    generation++;
    sql.run(
      `INSERT INTO notification_attention_edges
      (subject_kind,subject_id,notification_type,generation,occurred_at,context_json) VALUES (?,?,?,?,?,?)`,
      [
        subject_kind,
        subject_id,
        notification_type,
        generation,
        now,
        optional_edge_context_json(sql, subject_kind, subject_id, notification_type),
      ],
    );
  }
  sql.run(
    `INSERT INTO notification_attention_state
      (subject_kind,subject_id,notification_type,active,generation) VALUES (?,?,?,?,?)
    ON CONFLICT(subject_kind,subject_id,notification_type)
    DO UPDATE SET active=excluded.active,generation=excluded.generation`,
    [subject_kind, subject_id, notification_type, Number(active), generation],
  );
}
/** A deleted Ticket, Manager or agent takes its notification rows with it, in the same transaction. */
export function forget_notification_subject(
  sql: TransactionSql,
  subject_kind: 'ticket' | 'manager' | 'agent',
  subject_id: string,
): void {
  for (const table of [
    'notification_attention_edges',
    'notification_attention_state',
    'notification_deliveries',
  ])
    sql.run(`DELETE FROM ${table} WHERE subject_kind=? AND subject_id=?`, [
      subject_kind,
      subject_id,
    ]);
}
/** The stored facts that a Ticket's attention flags read, one row per Ticket. */
export const TICKET_ATTENTION_ROWS = `SELECT tickets.*,
  (SELECT m.settled FROM managers m WHERE m.id=tickets.manager_id) parent_settled,
  EXISTS(SELECT 1 FROM credential_requests r WHERE r.conversation_id=tickets.conversation_id
    AND json_extract(r.body,'$.state')='pending') pending_key,
  (SELECT a.state FROM ticket_step_attempts a WHERE a.ticket_id=tickets.id AND a.state!='closed') step_attempt_state,
  EXISTS(SELECT 1 FROM ticket_blocks b JOIN tickets blocker ON blocker.id=b.blocking_ticket_id
    WHERE b.blocked_ticket_id=tickets.id AND blocker.stage != 'done') has_live_blocker
  FROM tickets`;
export interface TicketAttentionRow {
  id: string;
  stage: string;
  worker_type: string | null;
  workflow_json: string;
  step_attempt_state: string | null;
  pending_proposal: string | null;
  ceiling_holder: string;
  conversation_id: string | null;
  updated_at: number;
  is_backlogged: number;
  has_live_blocker: number;
  parent_settled: number | null;
  pending_key: number;
  integrity_error_reason: string | null;
}
export type TicketAttentionFlags = Record<
  'awaiting_reply' | 'awaiting_answer' | 'awaiting_approval' | 'assigned' | 'errored',
  boolean
>;
/** Assignment and approval follow the same decision as the Ticket and its work lists. */
export function ticket_attention_flags(
  row: TicketAttentionRow,
  conversation: ConversationAttention,
): TicketAttentionFlags {
  const stage = workflow_from_row(row).stages.find((s) => s.id === row.stage);
  const ticket_status = derive_ticket_status({
    has_pending_proposal: row.pending_proposal !== null,
    step_attempt_state: row.step_attempt_state,
    stage_ownership_mode: stage?.ownership_mode,
    has_live_blocker: !!row.has_live_blocker,
  });
  const { awaiting_approval, assigned, review_requests } = ticket_actions(
    {
      stage: row.stage,
      terminal: stage?.is_terminal,
      stage_ownership: stage?.ownership_mode,
      ticket_status,
      ceiling_holder: ticket_status === 'awaiting_approval' ? JSON.parse(row.ceiling_holder) : null,
      is_backlogged: !!row.is_backlogged,
      blocked: !!row.has_live_blocker,
      ...(row.integrity_error_reason ? { integrity_error: row.integrity_error_reason } : {}),
    },
    !!row.parent_settled,
  );
  return {
    awaiting_reply: conversation.unread_message,
    awaiting_answer: review_requests && (conversation.pending_ask || !!row.pending_key),
    awaiting_approval,
    assigned,
    errored: row.step_attempt_state === 'errored' || conversation.errored,
  };
}
export function capture_ticket_attention(
  sql: TransactionSql,
  id: string,
  now: number,
  conversation_result?: ConversationAttention,
): void {
  const row = sql.get<TicketAttentionRow>(`${TICKET_ATTENTION_ROWS} WHERE tickets.id=?`, [id]);
  if (!row) return;
  const conversation =
    conversation_result ??
    (row.conversation_id
      ? conversation_attention(sql, row.conversation_id).get(row.conversation_id)
      : null) ??
    NOTHING_WAITING;
  for (const [kind, active] of Object.entries(ticket_attention_flags(row, conversation)))
    record_attention(sql, 'ticket', id, kind, active, now);
}
/** Chief and Manager alerts use the same flags on a conversation write and at startup. */
export function agent_attention_flags(
  sql: ReadSql,
  agent_key: string,
  conversation_id: string | null,
  attention: ConversationAttention,
) {
  const awaiting_answer =
    agent_key === 'chief_of_staff' && conversation_id !== null
      ? conversation_awaiting_answer(sql, conversation_id, attention.pending_ask)
      : attention.pending_ask;
  return [
    ['awaiting_reply', attention.unread_message],
    ['awaiting_answer', awaiting_answer],
    ['errored', attention.errored],
  ] as const;
}

export function capture_conversation_attention(
  sql: TransactionSql,
  conversation_id: string,
  now: number,
  conversation_result?: ConversationAttention,
): void {
  const attention =
    conversation_result ?? conversation_attention(sql, conversation_id).get(conversation_id);
  if (!attention) return;
  for (const row of sql.all<{ id: string }>(
    'SELECT id FROM tickets WHERE conversation_id=? ORDER BY id',
    [conversation_id],
  ))
    capture_ticket_attention(sql, row.id, now, attention);
  for (const row of sql.all<{ agent_key: string; subject_kind: string; subject_id: string }>(
    `SELECT a.agent_key, CASE WHEN i.id IS NULL THEN 'agent' ELSE 'manager' END subject_kind,
       COALESCE(i.id,a.agent_key) subject_id FROM agents a
     LEFT JOIN managers i ON a.agent_key='manager_' || i.id
     WHERE a.conversation_id=? AND (a.agent_key='chief_of_staff' OR i.id IS NOT NULL)
     ORDER BY subject_kind,subject_id`,
    [conversation_id],
  )) {
    for (const [kind, active] of agent_attention_flags(
      sql,
      row.agent_key,
      conversation_id,
      attention,
    ))
      record_attention(sql, row.subject_kind, row.subject_id, kind, active, now);
  }
}
/** Imported-state reconciliation captures newly observed gate transitions too. */
export function reconcile_attention(
  sql: TransactionSql,
  desired: readonly {
    subject_kind: string;
    subject_id: string;
    notification_type: string;
    active: boolean;
    occurred_at: number;
  }[],
): void {
  for (const row of desired)
    record_attention(
      sql,
      row.subject_kind,
      row.subject_id,
      row.notification_type,
      row.active,
      row.occurred_at,
    );
}
