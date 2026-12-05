/** The page's box: the field "/" puts the caret in. On Review it is the card's note (or its
 *  reply), elsewhere the conversation's composer. */
const PAGE_BOXES = "[data-review-revision-input], [data-review-reply], [data-conversation-input]";

/** The page's box on screen now, or null. A card leaving the deck, or one under an open
 *  artifact, has none. */
export function pageBox(root: ParentNode = document): HTMLElement | null {
  for (const box of root.querySelectorAll<HTMLElement>(PAGE_BOXES)) {
    if (box.closest("[inert], [data-deck-leaving]") || box.getClientRects().length === 0) continue;
    if (box instanceof HTMLTextAreaElement && box.disabled) continue;
    return box;
  }
  return null;
}

/** Whether an element is a page's box. */
export function isPageBox(element: Element | null): boolean {
  return element?.matches(PAGE_BOXES) ?? false;
}
