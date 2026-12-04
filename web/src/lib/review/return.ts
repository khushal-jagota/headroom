import type { ReviewSummary } from '../navigation/contracts';

export const NEW_RETURN_LABEL = 'Review new';
export const SKIPPED_RETURN_LABEL = 'Review skipped';

/** What the final page knows of the queue. */
export type ReviewSummaryState =
  | { kind: 'known'; summary: ReviewSummary }
  | { kind: 'pending' }
  | { kind: 'unavailable' };

/** Remove locally completed cards before the server refresh catches up. */
export function remainingReviewSummary(
  summary: ReviewSummary | null,
  answeredNew: number,
  answeredSkipped: number,
): ReviewSummary | null {
  return summary
    ? {
        new: Math.max(0, summary.new - answeredNew),
        skipped: Math.max(0, summary.skipped - answeredSkipped),
      }
    : null;
}

export function reviewFinalStatus(summary: ReviewSummary | null): readonly [string, string] {
  if (!summary) return ['Unavailable.', 'Review can’t load right now.'];
  if (summary.new && summary.skipped)
    return [`${summary.new + summary.skipped} to review.`, `${summary.new} new, ${summary.skipped} skipped.`];
  if (summary.skipped) return [`${summary.skipped} skipped.`, 'Nothing new.'];
  if (summary.new) return [`${summary.new} new.`, 'Ready to review.'];
  return ['All clear.', 'Nothing to review.'];
}
