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

/** An unknown queue is handled by the caller. An empty known queue always ends. */
export function plan_live_activity(
  device: ActivityDeviceState,
  cards: readonly ReviewCardSummary[],
  now: number,
): LiveActivityPlan | null {
  if (device.pending_attempt_id !== null) return null;
  if (device.last_attempt_at !== null && now - device.last_attempt_at < LIVE_ACTIVITY_RETRY_SECONDS)
    return null;
  const content: ReviewActivityContent = { count: cards.length };
  if (device.update_token !== null) {
    if (
      !cards.length ||
      device.phase === 'ending' ||
      (device.started_at !== null && now - device.started_at >= LIVE_ACTIVITY_LIFETIME_SECONDS)
    )
      return { kind: 'end', token: device.update_token, content, generation: device.generation };
    const known = device.last_cards;
    if (
      known !== null &&
      known.length === cards.length &&
      cards.every((card) => known.includes(card.key))
    )
      return null;
    const added = known === null ? [] : cards.filter((card) => !known.includes(card.key));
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
