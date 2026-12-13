import type { ReadSql } from '../../core/database/contracts.ts';
import type { Fact, Key, ReviewMessage } from './contracts.ts';
import { messageOwnerIsLive, sectionKey } from './logic.ts';
import { binaryCompare } from './ordering.ts';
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
/** Single server rule for whether a message or ask owner is live in Review. */
export function reviewOwnerIsLive(sql: ReadSql, kind: string, owner: Fact): boolean {
  return messageOwnerIsLive(
    kind,
    owner,
    kind === 'ticket' ? parentManagerSettled(sql, owner) : false,
  );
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
/** A Ticket's lookup starts from its addresses (`navigation_address_owner`), so it never scans every conversation. */
export function reviewMessageItems(sql: ReadSql, ticketId: string | null = null): ReviewMessage[] {
  const candidates = sql.all<{ id: string; value: string }>(
    ticketId === null
      ? "SELECT id,value FROM navigation_records WHERE kind='conversation' ORDER BY id"
      : "SELECT c.id,c.value FROM navigation_records c WHERE c.kind='conversation' AND c.id IN (SELECT json_extract(a.value,'$.conversation_id') FROM navigation_records a WHERE a.kind='address' AND json_extract(a.value,'$.owner_kind')='ticket' AND json_extract(a.value,'$.owner_id')=?) ORDER BY c.id",
    ticketId === null ? [] : [ticketId],
  );
  const items: (ReviewMessage & { current: boolean })[] = [];
  for (const candidate of candidates) {
    const conversation: Fact = JSON.parse(candidate.value);
    if (!conversation.attention.durable.message_for_owner) continue;
    const addressId = canonicalReviewAddress(sql, candidate.id);
    const address = addressId === null ? null : record(sql, ['address', addressId]);
    if (
      !address ||
      !addressId ||
      (ticketId !== null && (address.owner_kind !== 'ticket' || address.owner_id !== ticketId))
    )
      continue;
    const owner = record(sql, [address.owner_kind, address.owner_id]);
    if (!owner || !reviewOwnerIsLive(sql, address.owner_kind, owner)) continue;
    items.push({
      conversation_id: candidate.id,
      address_id: addressId,
      owner_kind: address.owner_kind,
      owner_id: address.owner_id,
      waiting_since: conversation.first_unread_owner_message_at,
      current: address.current,
    });
  }
  return items
    .sort(
      (a, b) =>
        Number(b.current) - Number(a.current) ||
        binaryCompare(a.address_id, b.address_id) ||
        binaryCompare(a.conversation_id, b.conversation_id),
    )
    .map(({ current: _current, ...item }) => item);
}

/**
 * The Review row that holds a Ticket or a conversation, or null when it is not in Review. A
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
    // A card held in history is a conversation with a message or an ask waiting.
    if (
      !conversation?.attention.durable.message_for_owner &&
      !conversation?.attention.current.awaiting_answer
    )
      return null;
    const addressId = canonicalReviewAddress(sql, item.id);
    const address = addressId === null ? null : record(sql, ['address', addressId]);
    if (address === null || addressId === null) return null;
    key = address.owner_kind === 'ticket' ? ['ticket', address.owner_id] : ['address', addressId];
  }
  const member = sql.get(
    `SELECT 1 FROM navigation_view_memberships WHERE section_key=? AND profile='current' AND kind=? AND id=?${locale === null ? '' : ' AND locale=?'}`,
    [sectionKey('review', null), ...key, ...(locale === null ? [] : [locale])],
  );
  return member ? key : null;
}
