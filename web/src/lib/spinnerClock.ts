/* Every spinner in the app turns in step (owner): the same angle at the same moment, wherever
 * and whenever it appears. Each spinner runs the one panels-spin keyframes (assets/app.css) over
 * --motion-loop-spin. A CSS animation starts when its element appears, so on its first frame this
 * moves its start to the page's time origin: from then on its angle is the page's time modulo one
 * turn, the same for every spinner. */

/** The keyframes every spinner uses (assets/app.css). */
export const SPIN_KEYFRAMES = "panels-spin";

function spins(element: Element): Animation[] {
  return element.getAnimations().filter((animation) => (animation as CSSAnimation).animationName === SPIN_KEYFRAMES);
}

/** Put an element's spin on the page's clock. It also plays a spin that was paused. */
export function alignSpin(element: Element): void {
  for (const animation of spins(element)) animation.startTime = 0;
}

/** Stop an element's spin where it is, such as while it is out of sight. */
export function pauseSpin(element: Element): void {
  for (const animation of spins(element)) animation.pause();
}

/** Start every spinner that appears in this document on the page's clock. */
export function keepSpinnersInStep(target: Document): void {
  target.addEventListener("animationstart", (event) => {
    if (event.animationName === SPIN_KEYFRAMES && event.target instanceof Element) alignSpin(event.target);
  });
}
