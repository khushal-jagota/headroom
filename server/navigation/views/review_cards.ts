/**
 * The owner's Review queue as one server-owned read.
 *
 * `read_review_queue` is the single source of truth for Web, desktop, iPhone, CLI (`panels review`),
 * and the iPhone Live Activity. It reads membership and order from the committed navigation
 * projection, joins `review_skips` on the server, evaluates `skipped` per part once, and computes
 * exact entry and card counts.
 */
import type { ReadSql } from '../../core/database/contracts.ts';
import type {
  PendingAsk,
  ViewContentReference,
} from '../../../web/src/lib/navigation/contracts.ts';
import type { ReviewSkipEntry, ReviewSkipMarks } from '../../review_skips/contracts.ts';
import { read_review_skips } from '../../review_skips/data.ts';
import { merge_marks, shows_newer } from '../../review_skips/logic/marks.ts';
import { NavigationUnavailable } from '../logic/errors.ts';
import { VIEW_CONFIG } from './configuration.ts';
import type { Fact } from './contracts.ts';
import { eligibleForOwnerReview, projectRecap, sectionKey } from './logic.ts';
import { askWaitingSince } from './projection.ts';
import { continuity } from './read.ts';
import { record, reviewMessageItems } from './review.ts';
import type {
  ReviewQueueAsk,
  ReviewQueueCounts,
  ReviewQueueEntry,
  ReviewQueueMessage,
  ReviewQueueProposal,
  ReviewQueueResponse,
} from './review_queue_contracts.ts';

export type {
  ReviewQueueAsk,
  ReviewQueueCounts,
  ReviewQueueEntry,
  ReviewQueueMessage,
  ReviewQueueProposal,
  ReviewQueueResponse,
} from './review_queue_contracts.ts';

export type ReviewWait = 'proposal' | 'message' | 'question';
export interface ReviewCard {
  kind: 'ticket' | 'manager' | 'chief';
  id: string;
  title: string;
  waits: ReviewWait[];
  stage: string | null;
  /** Unix seconds of the card's oldest item. Null for an ask that holds no time. */
  waiting_since: number | null;
  /** The conversation a Manager's or Chief's card holds. Null for a Ticket, which holds several. */
  conversation_id: string | null;
}
export type ReviewBody =
  | { available: true; total: number; cards: ReviewCard[] }
  | { available: false; total: null; cards: [] };

const EMPTY_MARKS: ReviewSkipMarks = { proposal: null, messages: {}, asks: {} };

/** Canonical server identity for a waiting proposal. Every client and skip record uses it. */
export function canonicalProposalIdentity(ticketId: string, ticket: Fact): string {
  return JSON.stringify([
    ticketId,
    ticket.gating_field,
    ticket.proposal_field,
    ticket.proposal_created_at,
    ticket.proposal_id,
  ]);
}

function isPartSkipped(skip: ReviewSkipEntry | undefined, partMark: ReviewSkipMarks): boolean {
  return skip !== undefined && !shows_newer(skip.marks, partMark);
}

// Clients merge skips by map key, so two requests in one conversation must have different
// keys even if their timestamps match. Attention alone can still yield a card without an ask.
function askMark(conversation: Fact | null, id: string, raised: number): ReviewSkipMarks {
  return {
    proposal: null,
    messages: {},
    asks: { [conversation?.pending_ask_identity ?? id]: raised },
  };
}

function combinedMark(parts: readonly ReviewSkipMarks[]): ReviewSkipMarks {
  return parts.reduce((acc, part) => merge_marks(acc, part), EMPTY_MARKS);
}

function ownerRecap(
  kind: 'ticket' | 'manager' | 'chief',
  id: string,
  owner: Fact,
): { recap: string; recap_reference: ViewContentReference | null } {
  if (kind === 'chief') return { recap: '', recap_reference: null };
  return projectRecap(kind, id, owner);
}

function buildEntry(
  sql: ReadSql,
  kind: string,
  id: string,
  rank: number,
  skips: ReadonlyMap<string, ReviewSkipEntry>,
): ReviewQueueEntry | null {
  const value = record(sql, [kind, id]);
  if (value === null) throw new NavigationUnavailable('review member record is absent');

  if (kind === 'ticket') {
    const skip = skips.get(`ticket:${id}`);
    const title = String(value.title ?? '');
    const ticketRecap = ownerRecap('ticket', id, value);
    let proposal: ReviewQueueProposal | null = null;
    if (!('integrity_error' in value) && eligibleForOwnerReview(value)) {
      const revision = typeof value.proposal_id === 'number' ? value.proposal_id : 0;
      const identity = canonicalProposalIdentity(id, value);
      const skip_mark: ReviewSkipMarks = {
        proposal: { identity, order: [Number(value.proposal_created_at), revision] },
        messages: {},
        asks: {},
      };
      proposal = {
        identity,
        ticket_id: id,
        field: String(value.gating_field),
        proposal_field: String(value.proposal_field),
        title,
        waiting_since: Number(value.proposal_created_at),
        proposal_id: revision,
        skipped: isPartSkipped(skip, skip_mark),
        skip_mark,
      };
    }

    const messages: ReviewQueueMessage[] = [];
    for (const item of reviewMessageItems(sql, id)) {
      const conversation = record(sql, ['conversation', item.conversation_id]);
      const address = record(sql, ['address', item.address_id]);
      if (!conversation || !address) continue;
      const latest_sequence =
        typeof conversation.latest_owner_message_sequence === 'number'
          ? conversation.latest_owner_message_sequence
          : null;
      const skip_mark: ReviewSkipMarks = {
        proposal: null,
        messages: { [item.conversation_id]: latest_sequence },
        asks: {},
      };
      messages.push({
        conversation_id: item.conversation_id,
        address_id: item.address_id,
        address_current: Boolean(address.current),
        owner_kind: 'ticket',
        owner_id: id,
        title,
        waiting_since: Number(item.waiting_since),
        owner_read_through_sequence: Number(conversation.owner_read_through_sequence ?? 0),
        latest_sequence,
        recap: ticketRecap.recap,
        recap_reference: ticketRecap.recap_reference,
        skipped: isPartSkipped(skip, skip_mark),
        skip_mark,
      });
    }

    let ask: ReviewQueueAsk | null = null;
    const askWaiting = askWaitingSince(sql, 'ticket', value, value.conversation_id);
    if (askWaiting !== null && value.conversation_id) {
      const conversationId = String(value.conversation_id);
      const conversation = record(sql, ['conversation', conversationId]);
      const skip_mark = askMark(conversation, conversationId, askWaiting);
      ask = {
        conversation_id: conversationId,
        address_id: null,
        owner_kind: 'ticket',
        owner_id: id,
        title,
        waiting_since: askWaiting,
        recap: ticketRecap.recap,
        recap_reference: ticketRecap.recap_reference,
        pending_ask: (conversation?.pending_ask ?? null) as PendingAsk | null,
        skipped: isPartSkipped(skip, skip_mark),
        skip_mark,
      };
    }

    const partMarks: ReviewSkipMarks[] = [];
    const partSkipped: boolean[] = [];
    if (proposal) {
      partMarks.push(proposal.skip_mark);
      partSkipped.push(proposal.skipped);
    }
    for (const message of messages) {
      partMarks.push(message.skip_mark);
      partSkipped.push(message.skipped);
    }
    if (ask) {
      partMarks.push(ask.skip_mark);
      partSkipped.push(ask.skipped);
    }
    if (!partMarks.length) return null;

    return {
      kind: 'ticket',
      id,
      title,
      stage: String(value.stage ?? ''),
      waiting_since: rank,
      skipped: partSkipped.every(Boolean),
      skip_mark: combinedMark(partMarks),
      proposal,
      messages,
      ask,
    };
  }

  // Manager or Chief conversation address.
  const ownerKind = value.owner_kind as 'manager' | 'chief';
  const ownerId = String(value.owner_id);
  const conversationId = String(value.conversation_id);
  const owner = record(sql, [ownerKind, ownerId]);
  const conversation = record(sql, ['conversation', conversationId]);
  if (owner === null || conversation === null)
    throw new NavigationUnavailable('review member owner is absent');
  const title = String(owner.title ?? owner.label ?? '');
  const { recap, recap_reference } = ownerRecap(ownerKind, ownerId, owner);
  const skip = skips.get(`conversation:${conversationId}`);

  let message: ReviewQueueMessage | null = null;
  if (
    conversation.attention?.durable?.message_for_owner &&
    conversation.first_unread_owner_message_at != null
  ) {
    const latest_sequence =
      typeof conversation.latest_owner_message_sequence === 'number'
        ? conversation.latest_owner_message_sequence
        : null;
    const skip_mark: ReviewSkipMarks = {
      proposal: null,
      messages: { [conversationId]: latest_sequence },
      asks: {},
    };
    message = {
      conversation_id: conversationId,
      address_id: id,
      address_current: Boolean(value.current),
      owner_kind: ownerKind,
      owner_id: ownerId,
      title,
      waiting_since: Number(conversation.first_unread_owner_message_at),
      owner_read_through_sequence: Number(conversation.owner_read_through_sequence ?? 0),
      latest_sequence,
      recap,
      recap_reference,
      skipped: isPartSkipped(skip, skip_mark),
      skip_mark,
    };
  }

  let ask: ReviewQueueAsk | null = null;
  const askWaiting = askWaitingSince(sql, ownerKind, owner, conversationId);
  if (askWaiting !== null) {
    const skip_mark = askMark(conversation, conversationId, askWaiting);
    ask = {
      conversation_id: conversationId,
      address_id: id,
      owner_kind: ownerKind,
      owner_id: ownerId,
      title,
      waiting_since: askWaiting,
      recap,
      recap_reference,
      pending_ask: (conversation.pending_ask ?? null) as PendingAsk | null,
      skipped: isPartSkipped(skip, skip_mark),
      skip_mark,
    };
  }

  const partMarks: ReviewSkipMarks[] = [];
  const partSkipped: boolean[] = [];
  if (message) {
    partMarks.push(message.skip_mark);
    partSkipped.push(message.skipped);
  }
  if (ask) {
    partMarks.push(ask.skip_mark);
    partSkipped.push(ask.skipped);
  }
  if (!partMarks.length) return null;

  return {
    kind: 'conversation',
    id: conversationId,
    address_id: id,
    owner_kind: ownerKind,
    owner_id: ownerId,
    title,
    waiting_since: rank,
    skipped: partSkipped.every(Boolean),
    skip_mark: combinedMark(partMarks),
    message,
    ask,
  };
}

/**
 * The owner's complete Review queue with server-evaluated skips and exact counts.
 * An untrustworthy navigation index fails closed (`available: false`), never empty.
 */
export function read_review_queue(sql: ReadSql): ReviewQueueResponse {
  try {
    continuity(sql);
    const group = [sectionKey('review', null), 'current', VIEW_CONFIG.locales[0]];
    const total =
      sql.get<{ value: number }>(
        'SELECT value FROM navigation_view_counts WHERE section_key=? AND profile=? AND locale=?',
        group,
      )?.value ?? 0;
    const members = sql.all<{ kind: string; id: string; rank: number }>(
      'SELECT kind,id,rank FROM navigation_view_ordered WHERE section_key=? AND profile=? AND locale=? ORDER BY position',
      group,
    );
    if (members.length !== total)
      throw new NavigationUnavailable('navigation ordered projection is incomplete');
    const installation_id =
      sql.get<{ installation_id: string }>(
        'SELECT installation_id FROM navigation_signal_installation WHERE singleton=1',
      )?.installation_id ?? null;
    const running_worker_count =
      sql.get<{ value: number }>(
        "SELECT value FROM navigation_view_globals WHERE name='running_conversations'",
      )?.value ?? 0;
    const skips = new Map<string, ReviewSkipEntry>(
      read_review_skips(sql).map((skip) => [`${skip.kind}:${skip.id}`, skip]),
    );
    const entries: ReviewQueueEntry[] = [];
    const counts: ReviewQueueCounts = {
      new_entries: 0,
      skipped_entries: 0,
      new_cards: 0,
      skipped_cards: 0,
    };
    for (const member of members) {
      const entry = buildEntry(sql, member.kind, member.id, member.rank, skips);
      if (!entry) continue;
      entries.push(entry);
      if (entry.kind === 'ticket') {
        if (entry.skipped) counts.skipped_entries += 1;
        else counts.new_entries += 1;
        if (entry.proposal) {
          if (entry.proposal.skipped) counts.skipped_cards += 1;
          else counts.new_cards += 1;
        }
        for (const message of entry.messages) {
          if (message.skipped) counts.skipped_cards += 1;
          else counts.new_cards += 1;
        }
        if (entry.ask) {
          if (entry.ask.skipped) counts.skipped_cards += 1;
          else counts.new_cards += 1;
        }
      } else {
        if (entry.message) {
          if (entry.message.skipped) {
            counts.skipped_entries += 1;
            counts.skipped_cards += 1;
          } else {
            counts.new_entries += 1;
            counts.new_cards += 1;
          }
        }
        if (entry.ask) {
          if (entry.ask.skipped) {
            counts.skipped_entries += 1;
            counts.skipped_cards += 1;
          } else {
            counts.new_entries += 1;
            counts.new_cards += 1;
          }
        }
      }
    }
    return {
      available: true,
      installation_id,
      running_worker_count,
      counts,
      entries,
    };
  } catch (error) {
    const unprojected =
      error instanceof NavigationUnavailable ||
      (error instanceof Error &&
        (error.constructor === Error ||
          String((error as Error & { code?: string }).code ?? '').startsWith('SQLITE_')));
    if (!unprojected) throw error;
    return {
      available: false,
      installation_id: null,
      running_worker_count: null,
      counts: null,
      entries: [],
    };
  }
}

/** Oldest first, every card for CLI `panels review` (`GET /api/review`). */
export function review_body(sql: ReadSql): ReviewBody {
  const queue = read_review_queue(sql);
  if (!queue.available) return { available: false, total: null, cards: [] };
  const cards: ReviewCard[] = queue.entries.map((entry) => {
    const waiting_since =
      entry.waiting_since === Number.MAX_SAFE_INTEGER ? null : entry.waiting_since;
    if (entry.kind === 'ticket') {
      const waits: ReviewWait[] = [];
      if (entry.proposal) waits.push('proposal');
      if (entry.messages.length) waits.push('message');
      if (entry.ask) waits.push('question');
      return {
        kind: 'ticket',
        id: entry.id,
        title: entry.title,
        waits,
        stage: entry.stage,
        waiting_since,
        conversation_id: null,
      };
    }
    const waits: ReviewWait[] = [];
    if (entry.message) waits.push('message');
    if (entry.ask) waits.push('question');
    return {
      kind: entry.owner_kind,
      id: entry.owner_id,
      title: entry.title,
      waits,
      stage: null,
      waiting_since,
      conversation_id: entry.id,
    };
  });
  return { available: true, total: cards.length, cards };
}
