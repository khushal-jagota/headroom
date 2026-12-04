import type { ReviewSkipEntry, ReviewSkipMarks } from '../contracts.ts';

/**
 * The one skip rule. The server applies it for every client in `GET /api/review/queue`. The browser
 * merges its unsent skips with `merge_entry` from here. ios/Panels/Features/Review/ReviewSkips.swift
 * holds the same merge for the iPhone's unsent skips. `skip_rule_cases.json` tests this file.
 */
const later = (left: number | null, right: number | null): boolean =>
  left !== null && (right === null || left > right);
const laterOrder = (left: [number, number], right: [number, number]): boolean =>
  left[0] > right[0] || (left[0] === right[0] && left[1] > right[1]);

/** The card shows a proposal, message or ask that is newer than the marks, or that they never held. */
export function shows_newer(marks: ReviewSkipMarks, card: ReviewSkipMarks): boolean {
  if (
    card.proposal &&
    (!marks.proposal ||
      (card.proposal.identity !== marks.proposal.identity &&
        laterOrder(card.proposal.order, marks.proposal.order)))
  )
    return true;
  for (const [conversation, sequence] of Object.entries(card.messages))
    if (!(conversation in marks.messages) || later(sequence, marks.messages[conversation]!))
      return true;
  return Object.entries(card.asks).some(
    ([conversation, raised]) => !(conversation in marks.asks) || raised > marks.asks[conversation]!,
  );
}

/** The newer of each part. A skip made from an older view cannot make a newer one older. */
export function merge_marks(left: ReviewSkipMarks, right: ReviewSkipMarks): ReviewSkipMarks {
  const messages = { ...left.messages };
  for (const [conversation, sequence] of Object.entries(right.messages))
    messages[conversation] =
      conversation in messages && !later(sequence, messages[conversation]!)
        ? messages[conversation]!
        : sequence;
  const asks = { ...left.asks };
  for (const [conversation, raised] of Object.entries(right.asks))
    asks[conversation] = Math.max(raised, asks[conversation] ?? raised);
  const proposal = !left.proposal
    ? right.proposal
    : !right.proposal
      ? left.proposal
      : laterOrder(right.proposal.order, left.proposal.order) ||
          (!laterOrder(left.proposal.order, right.proposal.order) &&
            right.proposal.identity > left.proposal.identity)
        ? right.proposal
        : left.proposal;
  return { proposal, messages, asks };
}

/**
 * Two skips of one entry. The marks merge, the time is the later one, and `whole` comes from the
 * later skip, so a retry of an older skip cannot undo a newer one. The result does not depend on
 * the order in which the two arrive.
 */
export function merge_entry(held: ReviewSkipEntry, sent: ReviewSkipEntry): ReviewSkipEntry {
  return {
    kind: held.kind,
    id: held.id,
    marks: merge_marks(held.marks, sent.marks),
    at: Math.max(held.at, sent.at),
    whole:
      held.at === sent.at ? held.whole || sent.whole : held.at > sent.at ? held.whole : sent.whole,
  };
}
