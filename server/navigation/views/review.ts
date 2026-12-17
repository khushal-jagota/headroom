import type { ReadSql } from '../../core/database/contracts.ts';
import type { Fact, Key, ReviewMessage } from './contracts.ts';
import { ticket_actions } from '../../tickets/logic/status_presentation.ts';
import { reviewPartIsLive, sectionKey } from './logic.ts';
export interface ReviewSkipTarget {
  kind: 'ticket' | 'conversation';
  id: string;
}
export function record(sql: ReadSql, key: Key): Fact | null {
  const row = sql.get<{ value: string }>(
    'SELECT value FROM navigation_records WHERE kind=? AND id=?',
    [...key],
  );
  return row ? (JSON.parse(row.value) as Fact) : null;
}
/** True when a Ticket belongs to a Manager that is settled. */
export function parentManagerSettled(sql: ReadSql, ticket: Fact): boolean {
  if (ticket.manager_kind !== 'manager' || !ticket.manager_id) return false;
  return Boolean(record(sql, ['manager', String(ticket.manager_id)])?.settled);
}
/** Only messages are deferred while a Ticket is blocked. */
export function reviewOwnerIsLive(
  sql: ReadSql,
  kind: string,
  owner: Fact,
  part: 'message' | 'request' = 'message',
): boolean {
  return reviewPartIsLive(kind, owner, kind === 'ticket' && parentManagerSettled(sql, owner), part);
}
export function messageWaitingSince(conversation: Fact): number | null {
  return conversation.attention?.durable?.message_for_owner &&
    conversation.first_unread_owner_message_at != null
    ? Number(conversation.first_unread_owner_message_at)
    : null;
}
export function canonicalReviewAddress(sql: ReadSql, conversationId: string): string | null {
  return (
    sql.get<{ id: string }>(
      "SELECT a.id FROM navigation_records a JOIN navigation_records owner ON owner.kind=json_extract(a.value,'$.owner_kind') AND owner.id=json_extract(a.value,'$.owner_id') WHERE a.kind='address' AND json_extract(a.value,'$.conversation_id')=? ORDER BY json_extract(a.value,'$.current') DESC,a.id LIMIT 1",
      [conversationId],
    )?.id ?? null
  );
}
/** History keeps its unread marks, but only the Ticket's current conversation accepts a reply. */
function ticketUnreadMessage(sql: ReadSql, ticketId: string, ticket: Fact): ReviewMessage | null {
  const conversationId = ticket.conversation_id;
  if (!conversationId) return null;
  const conversation = record(sql, ['conversation', conversationId]);
  if (!conversation) return null;
  const waitingSince = messageWaitingSince(conversation);
  if (waitingSince === null) return null;
  const addressId = canonicalReviewAddress(sql, conversationId);
  if (!addressId) return null;
  const address = record(sql, ['address', addressId]);
  if (address?.owner_kind !== 'ticket' || address.owner_id !== ticketId) return null;
  return {
    conversation_id: conversationId,
    address_id: addressId,
    conversation,
    waiting_since: waitingSince,
  };
}

export function ticketReviewMessage(
  sql: ReadSql,
  ticketId: string,
  ticket: Fact,
): ReviewMessage | null {
  return reviewOwnerIsLive(sql, 'ticket', ticket)
    ? ticketUnreadMessage(sql, ticketId, ticket)
    : null;
}

/**
 * The row that can hold a skip, including work temporarily held by a blocker. A
 * conversation is held by its Ticket's row, or by its own address. `locale` null accepts any locale.
 */
export function reviewQueueKey(
  sql: ReadSql,
  item: ReviewSkipTarget,
  locale: string | null,
): Key | null {
  let key: Key;
  if (item.kind === 'ticket') key = ['ticket', item.id];
  else {
    const conversation = record(sql, ['conversation', item.id]);
    if (
      !conversation?.attention.durable.message_for_owner &&
      !conversation?.attention.current.awaiting_answer
    )
      return null;
    const addressId = canonicalReviewAddress(sql, item.id);
    const address = addressId === null ? null : record(sql, ['address', addressId]);
    if (address === null || addressId === null) return null;
    if (address.owner_kind === 'ticket' && !address.current) return null;
    key = address.owner_kind === 'ticket' ? ['ticket', address.owner_id] : ['address', addressId];
  }
  const member = sql.get(
    `SELECT 1 FROM navigation_view_memberships WHERE section_key=? AND profile='current' AND kind=? AND id=?${locale === null ? '' : ' AND locale=?'}`,
    [sectionKey('review', null), ...key, ...(locale === null ? [] : [locale])],
  );
  if (member) return key;
  // A block can temporarily hide the entire card. Keep its marks through other skip writes.
  if (key[0] !== 'ticket') return null;
  const ticket = record(sql, key);
  if (!ticket) return null;
  const actions = ticket_actions(ticket, parentManagerSettled(sql, ticket));
  if (actions.deferred_proposal) return key;
  return actions.deferred_messages && ticketUnreadMessage(sql, key[1], ticket) ? key : null;
}
