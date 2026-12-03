/** The Review count as a Live Activity: what the iPhone should show, and the push that says so. */
import type { ReadSql } from '../core/database/contracts.ts';
import { review_body } from '../navigation/views/review_cards.ts';
import { reviewMessageItems } from '../navigation/views/review.ts';

import type { LiveActivityPlan, ReviewCardSummary } from './contracts.ts';
import { LIVE_ACTIVITY_ATTRIBUTES_TYPE } from './config.ts';
export { plan_live_activity } from './logic/live_activity.ts';
export { LIVE_ACTIVITY_LIFETIME_SECONDS } from './config.ts';
export type { ActivityDeviceState } from './contracts.ts';

/**
 * One entry per card, as the phone's summary counts them: a Ticket's proposal, each of its
 * unread runs and its ask, or a Manager's or Chief's run and ask. Oldest first. Null when the
 * queue is unavailable, because an unknown queue must never read as clear.
 */
export function read_review_cards(sql: ReadSql): ReviewCardSummary[] | null {
  const body = review_body(sql);
  if (!body.available) return null;
  const cards: ReviewCardSummary[] = [];
  for (const card of body.cards) {
    const base = `${card.kind}:${card.id}`;
    if (card.waits.includes('proposal')) cards.push({ key: `${base}:proposal`, title: card.title });
    if (card.waits.includes('message')) {
      const runs =
        card.kind === 'ticket'
          ? reviewMessageItems(sql, card.id).map((run) => run.conversation_id)
          : [''];
      for (const run of runs) cards.push({ key: `${base}:message:${run}`, title: card.title });
    }
    if (card.waits.includes('question')) cards.push({ key: `${base}:question`, title: card.title });
  }
  return cards;
}

/** Start requires Apple's alert. Updates and ends carry no alert or sound. */
export function live_activity_payload(plan: LiveActivityPlan, now: number): Buffer {
  const aps: Record<string, unknown> = {
    timestamp: now,
    event: plan.kind,
    'content-state': plan.content,
  };
  if (plan.kind === 'start') {
    aps['attributes-type'] = LIVE_ACTIVITY_ATTRIBUTES_TYPE;
    aps.attributes = { generation: plan.generation };
    aps.alert = { title: 'Review', body: 'Ready to review.' };
    aps['input-push-token'] = 1;
  }
  if (plan.kind === 'end') aps['dismissal-date'] = now - 1;
  return Buffer.from(JSON.stringify({ aps }));
}
