/** The Review count as a Live Activity: what the iPhone should show, and the push that says so. */
import type { ReadSql } from '../core/database/contracts.ts';
import { review_body } from '../navigation/views/review_cards.ts';
import type { Fact } from '../navigation/views/contracts.ts';
import { askWaitingSince } from '../navigation/views/projection.ts';
import { record, reviewMessageItems } from '../navigation/views/review.ts';
import type { ReviewSkipMarks } from '../review_skips/contracts.ts';
import { read_review_skips } from '../review_skips/data.ts';
import { shows_newer } from '../review_skips/logic/marks.ts';

import type { LiveActivityPlan, ReviewCardSummary } from './contracts.ts';
import { LIVE_ACTIVITY_ATTRIBUTES_TYPE } from './config.ts';
export { plan_live_activity } from './logic/live_activity.ts';
export { LIVE_ACTIVITY_LIFETIME_SECONDS } from './config.ts';
export type { ActivityDeviceState } from './contracts.ts';

/**
 * One entry per card, as the phone's summary counts them: a Ticket's proposal, each of its
 * unread runs and its ask, or a Manager's or Chief's run and ask. Oldest first. Null when the
 * queue is unavailable, because an unknown queue must never read as clear.
 *
 * A card is skipped while the owner's shared skip for its Ticket or conversation holds its part
 * and the card shows nothing newer: the one rule in `review_skips/logic/marks.ts`, applied to
 * each card's own part as the phone applies it. So a partly skipped entry is part new.
 */
export function read_review_cards(sql: ReadSql): ReviewCardSummary[] | null {
  const body = review_body(sql);
  if (!body.available) return null;
  const skips = new Map(read_review_skips(sql).map((skip) => [`${skip.kind}:${skip.id}`, skip]));
  const cards: ReviewCardSummary[] = [];
  for (const card of body.cards) {
    const base = `${card.kind}:${card.id}`;
    const owner = record(sql, [card.kind, card.id]);
    const skip =
      card.kind === 'ticket' ? skips.get(base) : skips.get(`conversation:${card.conversation_id}`);
    const add = (key: string, part: ReviewSkipMarks): void => {
      cards.push({
        key,
        title: card.title,
        skipped: skip !== undefined && !shows_newer(skip.marks, part),
      });
    };
    if (card.waits.includes('proposal') && owner)
      add(`${base}:proposal`, proposal_part(card.id, owner));
    if (card.waits.includes('message')) {
      const runs =
        card.kind === 'ticket'
          ? reviewMessageItems(sql, card.id).map((run) => [
              run.conversation_id,
              run.conversation_id,
            ])
          : [[card.conversation_id ?? '', '']];
      for (const [conversation, run] of runs) {
        const sequence = record(sql, ['conversation', conversation])?.latest_owner_message_sequence;
        add(`${base}:message:${run}`, {
          proposal: null,
          messages: { [conversation]: typeof sequence === 'number' ? sequence : null },
          asks: {},
        });
      }
    }
    if (card.waits.includes('question') && owner) {
      const conversation = card.kind === 'ticket' ? owner.conversation_id : card.conversation_id;
      const raised =
        askWaitingSince(sql, card.kind, owner, conversation) ?? Number.MAX_SAFE_INTEGER;
      add(`${base}:question`, { proposal: null, messages: {}, asks: { [conversation]: raised } });
    }
  }
  return cards;
}

/** The proposal's part as the web marks it: its identity, and its place as [created at, revision]. */
function proposal_part(ticket_id: string, ticket: Fact): ReviewSkipMarks {
  const revision = typeof ticket.proposal_revision === 'number' ? ticket.proposal_revision : 0;
  const identity = JSON.stringify([
    ticket_id,
    ticket.gating_field,
    ticket.proposal_field,
    ticket.proposal_created_at,
    ticket.proposal_revision,
  ]);
  return {
    proposal: { identity, order: [ticket.proposal_created_at, revision] },
    messages: {},
    asks: {},
  };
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
