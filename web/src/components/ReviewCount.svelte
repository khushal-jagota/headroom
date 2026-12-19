<script lang="ts">
  /** The count of cards left moves with the deck, behind the page content. */
  import { untrack } from "svelte";
  import { ARRIVAL_DELAY_MS, readDeckTokens } from "../lib/review/deckMotion";
  import { move } from "../lib/motion/engine";
  import { reducedMotion } from "../lib/stage/seams";

  let { left, view }: {
    /** Cards left in this pass, the shown one included; null on the final page. */
    left: number | null;
    /** The deck's view: a new view is a move. */
    view: string;
  } = $props();

  let box = $state<HTMLDivElement | null>(null);
  let shownView: string | undefined;

  function show(count: number | null, next: string): void {
    if (!box) return;
    const moved = shownView !== undefined && next !== shownView;
    shownView = next;
    const current = box.querySelector<HTMLElement>(".review-count-digit:not([data-leaving])");
    if (current && count !== null && current.textContent === String(count) && !moved) return;
    const motion = moved && !reducedMotion();
    const tokens = readDeckTokens(box);
    if (current) {
      if (!motion) current.remove();
      else {
        current.dataset.leaving = "";
        void move(current, { x: -tokens.distance, opacity: 0 }, "move", { hold: true }).finished.then(() => current.remove());
      }
    }
    if (count === null) return;
    const digit = document.createElement("span");
    digit.className = "review-count-digit";
    digit.textContent = String(count);
    box.append(digit);
    if (!motion) return;
    move(digit, { x: 0, opacity: 1 }, "move", { from: { x: tokens.distance, opacity: 0 }, delay: ARRIVAL_DELAY_MS });
  }

  $effect(() => {
    const count = left;
    const next = view;
    if (!box) return;
    untrack(() => show(count, next));
  });
</script>

<div class="review-count" aria-hidden="true" data-review-count bind:this={box}>
  <!-- Subtract a soft, offset copy of the digits from their silhouette to shade the inside edge. -->
  <svg width="0" height="0">
    <filter id="review-count-inset" color-interpolation-filters="sRGB">
      <feGaussianBlur in="SourceAlpha" stdDeviation="3" />
      <feOffset dx="1" dy="3" result="soft" />
      <feComposite in="SourceAlpha" in2="soft" operator="out" />
      <feComposite in2="SourceGraphic" operator="over" />
    </filter>
  </svg>
</div>

<style>
  .review-count { position:absolute; z-index:-1; right:22px; top:58px; width:72px; height:104px; pointer-events:none; }
  .review-count :global(.review-count-digit) { position:absolute; right:0; top:-20px; line-height:1;
    font-family:"Archivo Folio", var(--font-ui); font-weight:900; font-size:132px; letter-spacing:-.02em; font-variant-numeric:tabular-nums;
    color:var(--surface-1); filter:url(#review-count-inset) drop-shadow(var(--review-count-edge)); }
</style>
