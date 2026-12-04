import type {
  ActivityDeviceState,
  LiveActivityPlan,
  ReviewCardSummary,
  ReviewActivityContent,
  PhoneReviewActivity,
} from '../contracts.ts';
import { LIVE_ACTIVITY_LIFETIME_SECONDS, LIVE_ACTIVITY_RETRY_SECONDS } from '../config.ts';

/** Callback order never establishes which activity is newer. Legacy IDs provide a stable tie break. */
export function newest_review_activity(
  activities: readonly PhoneReviewActivity[],
): PhoneReviewActivity | null {
  const newest =
    [...activities].sort(
      (a, b) =>
        (b.generation ?? -1) - (a.generation ?? -1) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
    )[0] ?? null;
  return newest?.state === 'active' || newest?.state === 'stale' || newest?.state === 'pending'
    ? newest
    : null;
}

/**
 * What the activity last showed of a card: its key, marked when it was skipped. A skip or a
 * newer part changes it, so the activity updates though the same cards wait.
 */
export function shown_card(card: ReviewCardSummary): string {
  return card.skipped ? `${card.key}:skipped` : card.key;
}

/** An unknown queue is handled by the caller. An empty known queue always ends. */
export function plan_live_activity(
  device: ActivityDeviceState,
  cards: readonly ReviewCardSummary[],
  now: number,
): LiveActivityPlan | null {
  if (device.pending_attempt_id !== null) return null;
  if (device.last_attempt_at !== null && now - device.last_attempt_at < LIVE_ACTIVITY_RETRY_SECONDS)
    return null;
  const content: ReviewActivityContent = {
    count: cards.length,
    skipped: cards.filter((card) => card.skipped).length,
  };
  if (device.update_token !== null) {
    if (
      !cards.length ||
      device.phase === 'ending' ||
      (device.started_at !== null && now - device.started_at >= LIVE_ACTIVITY_LIFETIME_SECONDS)
    )
      return { kind: 'end', token: device.update_token, content, generation: device.generation };
    const known = device.last_cards;
    const shown = cards.map(shown_card);
    if (
      known !== null &&
      known.length === shown.length &&
      shown.every((key) => known.includes(key))
    )
      return null;
    // A card that turned new again shows something that just arrived. A skipped one never does.
    const added =
      known === null ? [] : cards.filter((card) => !card.skipped && !known.includes(card.key));
    const arrived = added.at(-1);
    if (arrived) content.arrivedTitle = arrived.title;
    return { kind: 'update', token: device.update_token, content, generation: device.generation };
  }
  if (
    cards.length &&
    device.can_start &&
    device.phase === 'clear' &&
    device.push_to_start_token !== null
  )
    return {
      kind: 'start',
      token: device.push_to_start_token,
      content,
      generation: Math.max(now * 1000, device.generation + 1),
    };
  return null;
}
