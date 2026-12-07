/** Producer-private state on the caller's ordinary source transaction. */
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { TicketChange } from '../../tickets/core/apply.ts';
import type {
  ConversationAttention,
  ConversationSignalPublicationV1,
  SignalAssociationEffect,
  SignalCursor,
} from '../contracts.ts';

export function encode(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(encode).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return (
      '{' +
      Object.keys(object)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + encode(object[key]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}

export function cursor(sql: ReadSql): SignalCursor {
  const row = sql.get<SignalCursor>(`
    SELECT scope, runtime_epoch, sequence
    FROM signal_publication_meta WHERE singleton=1
  `);
  if (!row) throw new Error('Signal producer is not initialized');
  return row;
}

export function values(sql: ReadSql): readonly ConversationSignalPublicationV1[] {
  return sql
    .all<{ value: string }>(
      `
    SELECT value FROM signal_publication_values
    WHERE value IS NOT NULL ORDER BY conversation_id
  `,
    )
    .map((row) => JSON.parse(row.value) as ConversationSignalPublicationV1);
}

export function associations(sql: ReadSql): readonly SignalAssociationEffect[] {
  return sql
    .all<{ value: string }>(
      `
    SELECT value FROM signal_publication_associations ORDER BY sequence
  `,
    )
    .map((row) => JSON.parse(row.value) as SignalAssociationEffect);
}

export function mark_changed(tx: TransactionSql, conversation_id: string): void {
  tx.run('INSERT OR IGNORE INTO signal_publication_dirty VALUES(?)', [conversation_id]);
}

function associate(
  tx: TransactionSql,
  ticket_id: string,
  relation: 'current' | 'historical',
  before_conversation_id: string | null,
  after_conversation_id: string | null,
): void {
  tx.run(
    "INSERT INTO signal_publication_associations(value) VALUES(json_object('owner_kind','ticket','owner_id',?,'relation',?,'before_conversation_id',?,'after_conversation_id',?))",
    [ticket_id, relation, before_conversation_id, after_conversation_id],
  );
}

/**
 * The `apply()` observer for Ticket Signal sources. Every change to a Ticket asks for its
 * conversation's publication again, and the coordinator republishes only what differs. A
 * conversation that becomes or stops being the Ticket's current one, or one the Ticket gains or
 * loses, is an association change.
 */
export function observe_ticket_signal_sources(tx: TransactionSql, change: TicketChange): void {
  for (const { ticket_id, before, after } of change.tickets) {
    const was = before?.conversation_id ?? null;
    const is = after?.conversation_id ?? null;
    if (was !== null) mark_changed(tx, was);
    if (is !== null) mark_changed(tx, is);
    if (was !== is) associate(tx, ticket_id, 'current', was, is);
    const had = new Set(before?.linked_conversation_ids);
    const has = new Set(after?.linked_conversation_ids);
    for (const conversation_id of had)
      if (!has.has(conversation_id)) {
        mark_changed(tx, conversation_id);
        associate(tx, ticket_id, 'historical', conversation_id, null);
      }
    for (const conversation_id of has)
      if (!had.has(conversation_id)) {
        mark_changed(tx, conversation_id);
        associate(tx, ticket_id, 'historical', null, conversation_id);
      }
  }
}

/**
 * The published attention of each named conversation that has one. Every reader that needs
 * "what is the agent doing" reads it here, so no reader decides it again.
 */
export function published_attention(
  sql: ReadSql,
  conversation_ids: Iterable<string>,
): ReadonlyMap<string, ConversationAttention> {
  return new Map(
    sql
      .all<{ conversation_id: string; value: string }>(
        'SELECT conversation_id,value FROM signal_publication_values WHERE value IS NOT NULL AND conversation_id IN (SELECT value FROM json_each(?))',
        [JSON.stringify([...conversation_ids])],
      )
      .map((row) => [
        row.conversation_id,
        (JSON.parse(row.value) as ConversationSignalPublicationV1).attention,
      ]),
  );
}
