import type { AvatarOwner } from '../avatars/avatars.svelte';
import type { ShortcutId } from '../keyboard/shortcuts';
import type { NavigationReviewItem } from '../types';

/** The other pass, as a button for the top band of each card: from the new items to the skipped ones, and back. */
export const REVIEW_PASS_CONTEXT = Symbol('review-pass');
/** `phoneLabel` is the shorter label a phone's top line shows, so the card's owner keeps its room. */
export type ReviewPassAction = { label: string; phoneLabel?: string; shortcut: ShortcutId; run: () => void; disabled: boolean };
export type ReviewPassContext = { action: () => ReviewPassAction | null };

/** Review's top line place: whose work the shown card is. */
export const REVIEW_PLACE_CONTEXT = Symbol('review-place');
export type ReviewPlaceContext = { facts: () => string[]; owner: () => AvatarOwner | null };

/** A card's place is its owner: a Ticket's Manager (the Chief for a Chief Ticket), or the Manager
 *  or Chief whose conversation it is. That card's title is already the owner's name. Without a
 *  card, or before the Ticket's Manager is known, the place is "Review". */
/** The Manager or Chief whose name the place shows, so its avatar can lead the name. */
export function reviewPlaceOwner(item: NavigationReviewItem | null, mastheads: ReadonlyMap<string, { managerOwner: AvatarOwner }> | undefined): AvatarOwner | null {
  if (!item) return null;
  if (item.review_item_type !== 'ticket' && item.owner_kind !== 'ticket') {
    if (item.owner_kind === 'chief') return { kind: 'chief' };
    return 'owner_id' in item && item.owner_kind === 'manager' ? { kind: 'manager', id: item.owner_id } : null;
  }
  return mastheads?.get(item.review_item_type === 'ticket' ? item.ticket_id : item.owner_id)?.managerOwner ?? null;
}
export function reviewPlaceFacts(item: NavigationReviewItem | null, mastheads: ReadonlyMap<string, { manager: string }> | undefined): string[] {
  if (!item) return ['Review'];
  if (item.review_item_type !== 'ticket' && item.owner_kind !== 'ticket') return [item.title];
  const manager = mastheads?.get(item.review_item_type === 'ticket' ? item.ticket_id : item.owner_id)?.manager;
  return manager ? [manager] : ['Review'];
}
