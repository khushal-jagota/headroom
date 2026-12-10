/**
 * Pure Web Review queue projection from the server-owned `ReviewQueueResponse`.
 *
 * The server decides membership, order, per-part `skipped`, canonical identities, skip marks, and
 * exact counts. This module adapts server entries into Web card items, applies only local in-flight
 * masks (decided proposals, read messages, answered asks, unsent skips), and keeps summary counts
 * consistent before the server refresh arrives.
 */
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
  /** Stable card key inside Review (`ticket:<id>`, `message:<conv>`, `ask:<conv>:<time>`). */
  key: string;
  /** The item shape consumed by Review card components. */
  item: NavigationReviewItem;
  /** True when the server marked this card skipped, or an unsent local skip covers it. */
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

export function askKey(ask: Pick<ReviewAskItem, 'conversation_id' | 'waiting_since'>): string {
  return `${ask.conversation_id}:${ask.waiting_since}`;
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

function entryPendingSkipped(
  kind: 'ticket' | 'conversation',
  id: string,
  marks: ReviewSkipMarks,
  pendingSkips: Readonly<Record<string, ReviewSkipEntry>>,
): boolean {
  const pending = pendingSkips[skipTargetKey(kind, id)];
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
  for (const [conversation, raised] of Object.entries(marks.asks)) {
    if (!(conversation in pending.marks.asks) || pending.marks.asks[conversation]! < raised)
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
  const held = { [skipTargetKey(skip.kind, skip.id)]: skip };
  const parts = entry.kind === 'ticket' ? [entry] : [entry.message, entry.ask].flatMap((part) => (part ? [part] : []));
  return parts.every((part) => part.skipped || !entryPendingSkipped(skip.kind, skip.id, part.skip_mark, held));
}

function applyLocalMasks(card: WebReviewCard, masks: LocalReviewMasks): WebReviewCard | null {
  const { item } = card;
  if (item.review_item_type === 'message') {
    return messageAnsweredLocally(item, masks.readMessages) ? null : card;
  }
  if (item.review_item_type === 'ask') {
    return masks.answeredAsks[askKey(item)] ? null : card;
  }
  const proposal =
    item.proposal &&
    !masks.decidedProposals[
      JSON.stringify([
        item.proposal.ticket_id,
        item.proposal.field,
        item.proposal.proposal_field,
        item.proposal.waiting_since,
        item.proposal.proposal_id,
      ])
    ]
      ? item.proposal
      : null;
  const messages = item.messages.filter((message) => !messageAnsweredLocally(message, masks.readMessages));
  const ask = item.ask && !masks.answeredAsks[askKey(item.ask)] ? item.ask : null;
  if (!proposal && !messages.length && !ask) return null;
  const nextItem: NavigationReviewTicketItem =
    proposal === item.proposal && messages.length === item.messages.length && ask === item.ask
      ? item
      : { ...item, proposal, messages, ask };
  return { ...card, item: nextItem };
}

function rawCards(entries: readonly ReviewQueueEntry[], pendingSkips: Readonly<Record<string, ReviewSkipEntry>>): WebReviewCard[] {
  const cards: WebReviewCard[] = [];
  for (const entry of entries) {
    if (entry.kind === 'ticket') {
      const item: NavigationReviewTicketItem = {
        review_item_type: 'ticket',
        ticket_id: entry.id,
        title: entry.title,
        waiting_since: entry.waiting_since,
        proposal: entry.proposal ? toProposalItem(entry.proposal) : null,
        messages: entry.messages.map(toMessageItem),
        ask: entry.ask ? toAskItem(entry.ask) : null,
      };
      cards.push({
        key: itemKey(item),
        item,
        skipped: entry.skipped || entryPendingSkipped('ticket', entry.id, entry.skip_mark, pendingSkips),
        skipTarget: { kind: 'ticket', id: entry.id, marks: entry.skip_mark },
      });
    } else {
      if (entry.message) {
        const item = toMessageItem(entry.message);
        cards.push({
          key: itemKey(item),
          item,
          skipped:
            entry.message.skipped ||
            entryPendingSkipped('conversation', entry.id, entry.message.skip_mark, pendingSkips),
          skipTarget: { kind: 'conversation', id: entry.id, marks: entry.message.skip_mark },
        });
      }
      if (entry.ask) {
        const item = toAskItem(entry.ask);
        cards.push({
          key: itemKey(item),
          item,
          skipped:
            entry.ask.skipped ||
            entryPendingSkipped('conversation', entry.id, entry.ask.skip_mark, pendingSkips),
          skipTarget: { kind: 'conversation', id: entry.id, marks: entry.ask.skip_mark },
        });
      }
    }
  }
  return cards;
}

export interface WebReviewProjection {
  available: boolean;
  cards: WebReviewCard[];
  summary: ReviewSummary | null;
  runningWorkerCount: number | null;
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
      runningWorkerCount: null,
      installationId: null,
    };
  }
  const all = rawCards(response.entries, masks.pendingSkips);
  const cards: WebReviewCard[] = [];
  let newCount = 0;
  let skippedCount = 0;
  for (const card of all) {
    const visible = applyLocalMasks(card, masks);
    if (!visible) continue;
    cards.push(visible);
    if (visible.skipped) skippedCount += 1;
    else newCount += 1;
  }
  return {
    available: true,
    cards,
    summary: { new: newCount, skipped: skippedCount },
    runningWorkerCount: response.running_worker_count,
    installationId: response.installation_id,
  };
}
