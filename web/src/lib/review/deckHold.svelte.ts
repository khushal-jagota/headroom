import { getContext, onDestroy, untrack } from "svelte";
import { DECK_CONTEXT, type Deck } from "./deckMotion";

/** Keep the review deck from showing the item this component is in while `pending` is true.
 *  Call it while the component is set up. It does nothing outside the review page. */
export function holdDeckWhile(pending: () => boolean): void {
  const deck = getContext<Deck | undefined>(DECK_CONTEXT);
  if (!deck) return;
  let release: (() => void) | null = pending() ? deck.hold() : null;
  $effect(() => {
    const stillPending = pending();
    untrack(() => {
      if (stillPending || !release) return;
      release();
      release = null;
    });
  });
  onDestroy(() => release?.());
}
