/**
 * What Review shows: one card, or the end screen. This module is the one owner of that choice.
 *
 * Only the owner's actions choose: Skip, a decision, reply or answer that finishes the card,
 * Review new or Review skipped, and opening Review. A change of the queue never chooses. It
 * changes the counts and what the card on screen holds. The one exception is a card that is gone
 * from the queue, for example decided on another device: then the next card is chosen, as if the
 * owner had finished it.
 */
export type ReviewShown =
  /** Review is choosing: on opening, or while the walk through the queue's windows looks for a card.
   *  `leaving` is the card the owner just finished: the walk never chooses it again. */
  | { kind: "choosing"; leaving?: string | null }
  | { kind: "end" }
  | { kind: "card"; key: string };

/** The queue as the choice needs it. `waiting` holds the cards of this pass that are not hidden, oldest first. */
export interface ReviewChoiceQueue<T> {
  waiting: readonly T[];
  keyOf: (item: T) => string;
  /** The queue window on screen is the current read of its last window. Only then can "nothing waits" be true. */
  lastWindow: boolean;
}

/** The one choice: the oldest waiting card other than the one that just left, else the end screen once the last window is known. */
export function chooseShown<T>(queue: ReviewChoiceQueue<T>, leaving: string | null = null): ReviewShown {
  const next = queue.waiting.find(item => queue.keyOf(item) !== leaving);
  if (next !== undefined) return { kind: "card", key: queue.keyOf(next) };
  return queue.lastWindow ? { kind: "end" } : { kind: "choosing", leaving };
}

/**
 * A change of the queue. The end screen and a present card stay as they are. A card that is gone
 * is replaced by the next choice, and a pending choice is made once the queue allows it.
 * `present` says whether the card on screen is still in the queue, whether or not it is hidden.
 */
export function reconcileShown<T>(shown: ReviewShown, queue: ReviewChoiceQueue<T>, present: (key: string) => boolean): ReviewShown {
  if (shown.kind === "end") return shown;
  if (shown.kind === "card") return present(shown.key) ? shown : chooseShown(queue, shown.key);
  return chooseShown(queue, shown.leaving ?? null);
}

export function sameShown(left: ReviewShown, right: ReviewShown): boolean {
  if (left.kind === "card" && right.kind === "card") return left.key === right.key;
  if (left.kind === "choosing" && right.kind === "choosing") return (left.leaving ?? null) === (right.leaving ?? null);
  return left.kind === right.kind;
}
