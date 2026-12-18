import type { TransitionConfig } from "svelte/transition";
import { viewerFades } from "../artifactViewer.svelte";
import { hold, move, valueNow } from "../motion/engine";
import { SPRINGS, springProgress } from "../motion/springs";

/** The review page's Directional Deck.
 *
 * Items move on the horizontal axis, always the same way: the old view leaves left and the
 * new one arrives from the right, including the way back from the final screen. On a phone the
 * artifact is a layer on the vertical axis: it rises to open and drops to close. Wider, it fades.
 *
 * Every move runs on the move spring (lib/motion). A move that starts while another is under way
 * starts from where the card is and how fast it goes, so nothing waits and nothing jumps. The
 * distances come from `assets/tokens.css`. The one value that is not a token is how long an
 * arrival waits after the exit has begun.
 */

/** The key a page gives its deck under, so the cards inside it can take part in its moves. */
export const DECK_CONTEXT = Symbol("review-deck");

/** The next item starts this long after the last one starts to leave. */
export const ARRIVAL_DELAY_MS = 60;

/** The view key of the final screen. Every other key is an item's own. */
export const FINAL_VIEW = "final";

/** The rest of a card waits this long after a part starts to leave before it closes the gap. */
const GAP_DELAY_MS = SPRINGS.state.duration * 1000;

export interface DeckTokens {
  /** How far an item travels. */
  distance: number;
  /** How far the artifact layer travels. */
  layerRise: number;
  /** The one fade that stands in for every move when the reader asks for less motion. */
  fade: number;
}

function lengthToken(style: CSSStyleDeclaration, name: string): number {
  return parseFloat(style.getPropertyValue(name)) || 0;
}

function durationToken(style: CSSStyleDeclaration, name: string): number {
  const value = style.getPropertyValue(name).trim();
  return (parseFloat(value) || 0) * (value.endsWith("ms") ? 1 : 1000);
}

/** The tokens in force where the element is drawn, including any override above it. */
export function readDeckTokens(element: Element): DeckTokens {
  const style = getComputedStyle(element);
  return {
    distance: lengthToken(style, "--space-6"),
    layerRise: lengthToken(style, "--space-5"),
    fade: durationToken(style, "--motion-fast")
  };
}

export function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const LEAVING = "data-deck-leaving";

/** Hold a leaving element exactly where it stands on the screen, at the size it has.
 *
 *  The element stays the card it is: same node, same parents, so every rule that styles it
 *  still applies. It only stops taking part in the layout, so the next item can take the
 *  top of the scroll area while this one slides out. */
function pin(node: HTMLElement, stood: Stood, resetScroll: boolean): void {
  const { onScreen, contentTop } = stood;
  node.setAttribute(LEAVING, "");
  node.setAttribute("aria-hidden", "true");
  node.style.position = "absolute";
  node.style.margin = "0";
  node.style.pointerEvents = "none";
  if (resetScroll) {
    const scroller = node.closest<HTMLElement>("[data-deck-scroll]");
    if (scroller) scroller.scrollTop = 0;
  }
  const holder = (node.offsetParent as HTMLElement | null) ?? document.documentElement;
  const holderBox = holder.getBoundingClientRect();
  node.style.left = `${onScreen.left - holderBox.left - holder.clientLeft + holder.scrollLeft}px`;
  const top = onScreen.top - holderBox.top - holder.clientTop + holder.scrollTop;
  node.style.top = `${top}px`;
  node.style.width = `${onScreen.width}px`;
  node.style.height = `${onScreen.height}px`;
  // A margin that ran out through the element's top edge now stays inside it, which would push
  // the content down. The content is what must stay where it stood.
  const now = node.firstElementChild?.getBoundingClientRect().top;
  if (contentTop !== null && now !== undefined && Math.abs(now - contentTop) > 0.01) {
    node.style.top = `${top + contentTop - now}px`;
  }
  // The page can change the offset parent's box in this same render, after the card was pinned.
  // Once the render has settled and before it paints, put the card back where it stood.
  queueMicrotask(() => {
    if (!node.isConnected) return;
    const content = node.firstElementChild?.getBoundingClientRect().top;
    // The engine's own move on the node is not part of where it stands.
    const dx = onScreen.left - node.getBoundingClientRect().left + valueNow(node, "x");
    const dy = contentTop !== null && content !== undefined ? contentTop - content : onScreen.top - node.getBoundingClientRect().top;
    if (Math.abs(dx) > 0.01) node.style.left = `${parseFloat(node.style.left) + dx}px`;
    if (Math.abs(dy) > 0.01) node.style.top = `${parseFloat(node.style.top) + dy}px`;
  });
}

/** Where an element stood on the screen, and where its first content stood inside it. */
interface Stood {
  onScreen: DOMRect;
  contentTop: number | null;
}

function standing(node: HTMLElement): Stood {
  return { onScreen: node.getBoundingClientRect(), contentTop: node.firstElementChild?.getBoundingClientRect().top ?? null };
}

/** What the deck remembers between renders. The page changes it, the transitions read it. */
export class Deck {
  /** False for the first thing drawn, which has nothing to arrive after. */
  hadPrevious = false;
  /** True from when the artifact layer starts to rise until it is fully gone. */
  covering = false;
  /** How the artifact layer leaves: it drops, or it goes left like a card. */
  layerExit: "drop" | "left" = "drop";

  #view: string | null = null;
  #leaving: { node: HTMLElement; stood: Stood } | null = null;

  /** Call before the page draws the next state, while the screen still shows the last one.
   *  The leaving item is measured here: once the next item is in the page, it is too late. */
  beforeChange(view: string, itemNode: HTMLElement | null): void {
    if (view === this.#view) return;
    // Nothing is settled first: a card still arriving turns and leaves from where it is. Its
    // motion is held so that its place is measured without it.
    if (itemNode) hold(itemNode);
    const previous = this.#view;
    this.#view = view;
    this.hadPrevious = previous !== null;
    this.#leaving = previous !== null && itemNode ? { node: itemNode, stood: standing(itemNode) } : null;
  }

  /** Where the leaving item stood before the page changed. */
  stood(node: HTMLElement): Stood {
    return this.#leaving?.node === node ? this.#leaving.stood : standing(node);
  }
}

type DeckParams = { deck: Deck };

/** An item leaves: it stays where it was and slides out. */
export function deckItemOut(node: HTMLElement, { deck }: DeckParams): TransitionConfig {
  const tokens = readDeckTokens(node);
  pin(node, deck.stood(node), true);
  // Under an artifact the old card is never seen again, only the artifact leaving.
  if (deck.covering) node.style.visibility = "hidden";
  if (reducedMotion()) return { duration: tokens.fade, css: (t) => `opacity:${t}` };
  return { duration: move(node, { x: -tokens.distance, opacity: 0 }, "move", { hold: true }).duration };
}

// Show the title and every ready part immediately. A slower part fills its own region.
export function deckItemIn(node: HTMLElement, { deck }: DeckParams): TransitionConfig {
  if (!deck.hadPrevious) return { duration: 0 };
  const tokens = readDeckTokens(node);
  if (reducedMotion()) return { duration: tokens.fade, css: (t) => `opacity:${t}` };
  return { duration: move(node, { x: 0, opacity: 1 }, "move", { from: { x: tokens.distance, opacity: 0 }, delay: ARRIVAL_DELAY_MS }).duration };
}

/** One part of a mixed Ticket leaves left and the rest of the card closes the gap.
 *
 *  The part is pinned where it stood, so what follows it is at once where it will end.
 *  Each follower then starts at its old place and glides up once the part has gone. */
export function deckPartOut(node: HTMLElement, { deck }: DeckParams): TransitionConfig {
  // A part decided under an artifact is already gone from the card when the layer drops.
  if (deck.covering) return { duration: 0 };
  const tokens = readDeckTokens(node);
  if (reducedMotion()) {
    pin(node, standing(node), false);
    return { duration: tokens.fade, css: (t) => `opacity:${t}` };
  }
  const followers: HTMLElement[] = [];
  for (let next = node.nextElementSibling; next; next = next.nextElementSibling) followers.push(next as HTMLElement);
  const stood = standing(node);
  const before = followers[0]?.getBoundingClientRect().top ?? 0;
  pin(node, stood, false);
  const closed = before - (followers[0]?.getBoundingClientRect().top ?? 0);
  if (closed !== 0) {
    // A follower still gliding from an earlier part keeps the rest of that glide.
    for (const follower of followers) move(follower, { y: 0 }, "move", { from: { y: closed + valueNow(follower, "y") }, delay: GAP_DELAY_MS });
  }
  return { duration: move(node, { x: -tokens.distance, opacity: 0 }, "move", { hold: true }).duration };
}

/** What belongs to a part but stands outside it, such as the request for a recap that only a
 *  card with messages carries. It closes its own space once the part has left, so the card
 *  below it glides up with the rest instead of jumping. */
export function deckGapOut(node: HTMLElement, { deck }: DeckParams): TransitionConfig {
  if (deck.covering || reducedMotion()) return { duration: 0 };
  node.setAttribute(LEAVING, "");
  const style = getComputedStyle(node);
  const height = node.offsetHeight;
  const marginTop = parseFloat(style.marginTop) || 0;
  const marginBottom = parseFloat(style.marginBottom) || 0;
  const { duration, easing } = springProgress("move");
  return {
    delay: GAP_DELAY_MS,
    duration,
    easing,
    css: (t) => `overflow:hidden;opacity:${t};height:${height * t}px;margin-top:${marginTop * t}px;margin-bottom:${marginBottom * t}px`
  };
}

/** On a phone the artifact layer rises to open. Wider, the viewer fades over the whole window
 *  (see `fadeViewer`), so the layer itself does not move. */
export function deckLayerIn(node: HTMLElement, { deck }: DeckParams): TransitionConfig {
  if (viewerFades()) return { duration: 0 };
  deck.covering = true;
  const tokens = readDeckTokens(node);
  if (reducedMotion()) return { duration: tokens.fade, css: (t) => `opacity:${t}` };
  return { duration: move(node, { y: 0, opacity: 1 }, "move", { from: { y: tokens.layerRise, opacity: 0 } }).duration };
}

/** The artifact layer drops to close. When the decision made inside it finished the item,
 *  it goes left like a card instead, and the next item arrives from the right. */
export function deckLayerOut(node: HTMLElement, { deck }: DeckParams): TransitionConfig {
  if (viewerFades()) return { duration: 0 };
  node.setAttribute(LEAVING, "");
  const tokens = readDeckTokens(node);
  const left = deck.layerExit === "left";
  deck.layerExit = "drop";
  if (reducedMotion()) return { duration: tokens.fade, css: (t) => `opacity:${t}` };
  const away = left ? { x: -tokens.distance, opacity: 0 } : { y: tokens.layerRise, opacity: 0 };
  return { duration: move(node, away, "move", { hold: true }).duration };
}
