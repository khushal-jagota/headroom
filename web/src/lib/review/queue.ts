/**
 * Pure Web Review queue projection from the server-owned `ReviewQueueResponse`.
 *
 * The server decides membership, order, per-part `skipped`, canonical identities, skip marks, and
 * exact counts. This module adapts server entries into Web card items, applies only local in-flight
 * masks (decided proposals, read messages, answered asks, unsent skips), and keeps summary counts
 * consistent before the server refresh arrives.
 */
import { orderedReviewCards } from '../../../../server/navigation/logic/review_cards.ts';
import type {
  ReviewQueueAsk,
  ReviewQueueEntry,
  ReviewQueueMessage,
  ReviewQueueProposal,
  ReviewQueueResponse,
} from '../../../../server/navigation/views/review_queue_contracts.ts';
import type { ReviewSkipEntry, ReviewSkipMarks } from '../../../../server/review_skips/contracts.ts';
import type {
  NavigationReviewItem,
  NavigationReviewProposalItem,
  NavigationReviewTicketItem,
  ReviewAskItem,
  ReviewMessageItem,
  ReviewSummary,
} from '../navigation/contracts';

export interface WebReviewCard {
  /** Stable card key inside Review (`ticket:<id>`, `message:<conv>`, `ask:<request>`). */
  key: string;
  /** The item shape consumed by Review card components. */
  item: NavigationReviewItem;
  /** The card's project, for its seam colour: a Ticket's own, or the Manager's whose conversation
   *  it is. Null for the Chief and for a Chief Ticket with no project. */
  project_id: string | null;
  /** True when saved or local skips cover every visible part of this card. */
  skipped: boolean;
  /** Server-stamped skip entry sent back to `POST /api/review-skips` when skipped. */
  skipTarget: { kind: 'ticket' | 'conversation'; id: string; marks: ReviewSkipMarks };
}

export interface LocalReviewMasks {
  decidedProposals: Readonly<Record<string, boolean>>;
  readMessages: Readonly<Record<string, number>>;
  answeredAsks: Readonly<Record<string, boolean>>;
  pendingSkips: Readonly<Record<string, ReviewSkipEntry>>;
}

// Two asks in one conversation can share a timestamp. The server stamps each
// question with its own skip mark, so an answer only hides that request.
export function askKey(ask: ReviewQueueAsk | ReviewAskItem): string {
  const identity = 'skip_mark' in ask ? Object.keys(ask.skip_mark.asks)[0] : ask.request_identity;
  return JSON.stringify([ask.conversation_id, ask.waiting_since, identity]);
}

export function itemKey(item: NavigationReviewItem): string {
  return item.review_item_type === 'ticket'
    ? `ticket:${item.ticket_id}`
    : item.review_item_type === 'ask'
      ? `ask:${askKey(item)}`
      : `message:${item.conversation_id}`;
}

/**
 * The skip of a card as the owner saw it. The queue's mark holds the newest message in each
 * conversation, which can be newer than the run the card read when it came on screen. Each
 * message mark stops at the newest message the card showed, and at 0 when it showed none, so a
 * message the owner never saw stays new.
 */
export function skipTargetShown(
  target: WebReviewCard['skipTarget'],
  shownThrough: Readonly<Record<string, number>>,
): WebReviewCard['skipTarget'] {
  const messages = Object.fromEntries(
    Object.entries(target.marks.messages).map(([conversation, sequence]) => {
      const shown = shownThrough[conversation] ?? 0;
      return [conversation, sequence === null ? shown : Math.min(sequence, shown)];
    }),
  );
  return { ...target, marks: { ...target.marks, messages } };
}

export function skipTargetKey(kind: 'ticket' | 'conversation', id: string): string {
  return JSON.stringify([kind, id]);
}

function toProposalItem(proposal: ReviewQueueProposal): NavigationReviewProposalItem {
  return {
    review_item_type: 'proposal',
    ticket_id: proposal.ticket_id,
    field: proposal.field,
    title: proposal.title,
    waiting_since: proposal.waiting_since,
    proposal_field: proposal.proposal_field,
    proposal_id: proposal.proposal_id,
  };
}

function toMessageItem(message: ReviewQueueMessage): ReviewMessageItem {
  return {
    review_item_type: 'message',
    conversation_id: message.conversation_id,
    address_id: message.address_id,
    owner_kind: message.owner_kind,
    owner_id: message.owner_id,
    title: message.title,
    waiting_since: message.waiting_since,
    latest_sequence: message.latest_sequence,
    owner_read_through_sequence: message.owner_read_through_sequence,
    recap: message.recap,
    recap_reference: message.recap_reference,
  };
}

function toAskItem(ask: ReviewQueueAsk): ReviewAskItem {
  return {
    review_item_type: 'ask',
    conversation_id: ask.conversation_id,
    address_id: ask.address_id,
    owner_kind: ask.owner_kind,
    owner_id: ask.owner_id,
    title: ask.title,
    waiting_since: ask.waiting_since,
    recap: ask.recap,
    recap_reference: ask.recap_reference,
    pending_ask: ask.pending_ask,
    request_identity: Object.keys(ask.skip_mark.asks)[0],
  };
}

/**
 * True only when a local read/reply bound covers a known message sequence. A null sequence never
 * hides a message, because an unknown newest sequence can be newer than the local bound.
 */
export function messageAnsweredLocally(
  message: Pick<ReviewMessageItem, 'conversation_id' | 'latest_sequence'>,
  readMessages: Readonly<Record<string, number>>,
): boolean {
  const through = readMessages[message.conversation_id];
  return (
    through !== undefined &&
    message.latest_sequence !== null &&
    message.latest_sequence !== undefined &&
    message.latest_sequence <= through
  );
}

function pendingCovers(pending: ReviewSkipEntry | undefined, marks: ReviewSkipMarks): boolean {
  if (!pending) return false;
  // An unsent skip hides the exact server-stamped mark it skipped until the server accepts it.
  if (marks.proposal) {
    if (!pending.marks.proposal || pending.marks.proposal.identity !== marks.proposal.identity)
      return false;
  }
  for (const [conversation, sequence] of Object.entries(marks.messages)) {
    if (!(conversation in pending.marks.messages)) return false;
    if (sequence !== null && (pending.marks.messages[conversation] ?? -1) < sequence) return false;
  }
  for (const [identity, raised] of Object.entries(marks.asks)) {
    if (!(identity in pending.marks.asks) || pending.marks.asks[identity]! < raised)
      return false;
  }
  return true;
}

/**
 * True once the queue no longer needs a local mask for an accepted skip: its entry left Review, the
 * server marks each part it covers skipped, or a part moved past what the skip held.
 */
export function skipShownByQueue(
  response: Extract<ReviewQueueResponse, { available: true }>,
  skip: ReviewSkipEntry,
): boolean {
  const entry = response.entries.find((item) => item.kind === skip.kind && item.id === skip.id);
  if (!entry) return true;
  const parts = entry.kind === 'ticket'
    ? [entry.proposal, ...entry.messages, entry.ask]
    : [entry.message, entry.ask];
  return parts.every((part) => !part || part.skipped || !pendingCovers(skip, part.skip_mark));
}

function visibleCards(entries: readonly ReviewQueueEntry[], masks: LocalReviewMasks): WebReviewCard[] {
  const cards: WebReviewCard[] = [];
  const conversationProjects = new Map(
    entries.flatMap((entry) => (entry.kind === 'conversation' ? [[entry.id, entry.project_id] as const] : [])),
  );
  for (const { kind, part: entry } of orderedReviewCards(entries)) {
    if (kind === 'ticket') {
      const pending = masks.pendingSkips[skipTargetKey('ticket', entry.id)];
      // A decision can remove the only new part before the next queue read. Keep the server's
      // per-part skip flags until we know which parts still appear on the card.
      const proposal = entry.proposal && !masks.decidedProposals[entry.proposal.identity] ? entry.proposal : null;
      const messages = entry.messages.filter((message) => !messageAnsweredLocally(message, masks.readMessages));
      const ask = entry.ask && !masks.answeredAsks[askKey(entry.ask)] ? entry.ask : null;
      if (!proposal && !messages.length && !ask) continue;
      const item: NavigationReviewTicketItem = {
        review_item_type: 'ticket',
        ticket_id: entry.id,
        title: entry.title,
        waiting_since: entry.waiting_since,
        proposal: proposal ? toProposalItem(proposal) : null,
        messages: messages.map(toMessageItem),
        ask: ask ? toAskItem(ask) : null,
      };
      cards.push({
        key: itemKey(item),
        item,
        project_id: entry.project_id,
        skipped: [proposal, ...messages, ask].every(
          (part) => !part || part.skipped || pendingCovers(pending, part.skip_mark),
        ),
        skipTarget: { kind: 'ticket', id: entry.id, marks: entry.skip_mark },
      });
    } else {
      if (kind === 'message' && messageAnsweredLocally(entry, masks.readMessages)) continue;
      if (kind === 'ask' && masks.answeredAsks[askKey(entry)]) continue;
      const item = kind === 'message' ? toMessageItem(entry) : toAskItem(entry);
      const id = entry.conversation_id;
      const pending = masks.pendingSkips[skipTargetKey('conversation', id)];
      cards.push({
        key: itemKey(item),
        item,
        project_id: conversationProjects.get(id) ?? null,
        skipped: entry.skipped || pendingCovers(pending, entry.skip_mark),
        skipTarget: { kind: 'conversation', id, marks: entry.skip_mark },
      });
    }
  }
  return cards;
}

export interface WebReviewProjection {
  available: boolean;
  cards: WebReviewCard[];
  summary: ReviewSummary | null;
  installationId: string | null;
}

/** Projects the server's Review queue into Web cards and exact counts with local in-flight masks. */
export function projectWebReviewQueue(
  response: ReviewQueueResponse | undefined,
  masks: LocalReviewMasks,
): WebReviewProjection {
  if (!response || !response.available) {
    return {
      available: false,
      cards: [],
      summary: null,
      installationId: null,
    };
  }
  const cards = visibleCards(response.entries, masks);
  const skippedCount = cards.filter((card) => card.skipped).length;
  return {
    available: true,
    cards,
    summary: { new: cards.length - skippedCount, skipped: skippedCount },
    installationId: response.installation_id,
  };
}
