import type {
  ReviewQueueAsk,
  ReviewQueueEntry,
  ReviewQueueMessage,
  ReviewQueueTicketEntry,
} from '../views/review_queue_contracts.ts';

type Card =
  | { kind: 'ticket'; part: ReviewQueueTicketEntry }
  | { kind: 'message'; part: ReviewQueueMessage }
  | { kind: 'ask'; part: ReviewQueueAsk };

/** Web, desktop and CLI keep a Ticket together. A conversation's two cards can be far apart. */
export function orderedReviewCards(entries: readonly ReviewQueueEntry[]): Card[] {
  const cards: Card[] = [];
  for (const entry of entries) {
    if (entry.kind === 'ticket') {
      cards.push({ kind: 'ticket', part: entry });
    } else {
      if (entry.message) cards.push({ kind: 'message', part: entry.message });
      if (entry.ask) cards.push({ kind: 'ask', part: entry.ask });
    }
  }
  // Stable sort preserves navigation order for ties, then message before ask within a conversation.
  return cards.sort((a, b) => a.part.waiting_since - b.part.waiting_since);
}
