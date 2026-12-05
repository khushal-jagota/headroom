import type { ShortcutId } from '../keyboard/shortcuts';

/** The other pass, as a button for the top band of each card: from the new items to the skipped ones, and back. */
export const REVIEW_PASS_CONTEXT = Symbol('review-pass');
export type ReviewPassAction = { label: string; shortcut: ShortcutId; run: () => void; disabled: boolean };
export type ReviewPassContext = { action: () => ReviewPassAction | null };

/** Where the shown card stands, for Review's top line: "Review", then "2 of 5" while cards wait. */
export const REVIEW_PLACE_CONTEXT = Symbol('review-place');
export type ReviewPlaceContext = { facts: () => string[] };
