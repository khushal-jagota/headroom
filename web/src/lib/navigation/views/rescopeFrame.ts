import type { CurrentViewSnapshot, ViewRescope } from '../contracts.ts';

/**
 * A scope change answered from two whole snapshots: every row the page holds leaves, and every
 * row of the new snapshot arrives. `panels page preview` answers the page's live socket from
 * HTTP snapshots, and the page accepts only a `rescope` frame for a scope change.
 */
export function rescopeFromSnapshots(previous: CurrentViewSnapshot, next: CurrentViewSnapshot): ViewRescope {
  const { content, event: _event, mode: _mode, ...frame } = next;
  return {
    ...frame,
    event: 'rescope',
    previous_coverage: previous.coverage,
    previous_content_version: previous.content_version,
    evictions: previous.content.records.map(({ kind, id }) => ({ kind, id })),
    upserts: content.records,
    windows: content.windows,
    counts: content.counts,
    review_context: content.review_context,
    review_summary: content.review_summary,
  };
}
