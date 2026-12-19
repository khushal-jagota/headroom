import type { PageReads } from "./pageReads";

function token(name: string): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return Math.max(0, parseFloat(value) || 0) * (value.endsWith("ms") || !value ? 1 : 1000);
}

/**
 * When a page's body draws. The page draws its head at once. Its body waits for what the page
 * reads (lib/pageReads) and for `ready`, and then comes in one piece. A wait under
 * --skeleton-delay shows nothing. A longer one shows `placeholder`, which then stays at least
 * --skeleton-hold, so it never flashes. `comesLate` says that the body was not ready when the
 * page drew, so it fades in.
 */
export function createPageBody(reads: PageReads, ready: () => boolean) {
  const comesLate = !reads.ready;
  let read = $state(reads.ready);
  let placeholder = $state(false);
  let shownAt = 0;
  const arrived = $derived(read && ready());
  let delay: ReturnType<typeof setTimeout> | undefined;
  if (comesLate) {
    void reads.done.then(() => { read = true; });
    delay = setTimeout(() => { if (!arrived) { placeholder = true; shownAt = performance.now(); } }, token("--skeleton-delay"));
  }
  $effect.pre(() => {
    if (!arrived || !placeholder) return;
    const rest = token("--skeleton-hold") - (performance.now() - shownAt);
    if (rest <= 0) { placeholder = false; return; }
    const hold = setTimeout(() => { placeholder = false; }, rest);
    return () => clearTimeout(hold);
  });
  $effect(() => () => { clearTimeout(delay); reads.cancel(); });
  return {
    comesLate,
    get whole() { return arrived && !placeholder; },
    get placeholder() { return placeholder; },
  };
}
