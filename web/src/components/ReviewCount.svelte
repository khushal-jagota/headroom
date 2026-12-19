<script lang="ts">
  /** Review's count of the cards left in the pass, large and etched, top right. On each move the
   *  new number lands with the next card in the Chief’s Light step, then rests on Deep, on the one
   *  pulse (lib/stage/seams.ts). Hidden from assistive technology: the top line says the same. */
  import { untrack } from "svelte";
  import { ARRIVAL_DELAY_MS, readDeckTokens } from "../lib/review/deckMotion";
  import { move } from "../lib/motion/engine";
  import { PULSE_OUT_EASING, pulseTiming, reducedMotion } from "../lib/stage/seams";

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
    // Born in Light, held for the pulse's in and hold, then to rest over its out.
    const timing = pulseTiming(box);
    const flash = "var(--review-count-flash)";
    const rest = "var(--review-count-rest)";
    digit.animate([
      { "--review-count-ink": flash },
      { "--review-count-ink": flash, offset: (timing.in + timing.hold) / timing.total, easing: PULSE_OUT_EASING },
      { "--review-count-ink": rest },
    ], { duration: timing.total, delay: ARRIVAL_DELAY_MS, fill: "backwards" });
  }

  $effect(() => {
    const count = left;
    const next = view;
    if (!box) return;
    untrack(() => show(count, next));
  });
</script>

<div class="review-count" aria-hidden="true" data-review-count bind:this={box}></div>

<style>
  /* --review-count-ink is registered in tokens.css, so the flash eases from Light to Deep. */
  .review-count { position:absolute; right:22px; top:58px; width:72px; height:104px; pointer-events:none; }
  /* Heavy condensed digits with a fine hatch cut into their ink. */
  .review-count :global(.review-count-digit) { --review-count-ink:var(--review-count-rest); position:absolute; right:0; top:-20px; line-height:1;
    font-family:"Archivo Folio", var(--font-ui); font-weight:900; font-size:132px; letter-spacing:-.02em; font-variant-numeric:tabular-nums;
    background-color:var(--review-count-ink); background-image:repeating-linear-gradient(-58deg, rgb(0 0 0 / 0) 0 3px, rgb(0 0 0 / .5) 3px 4.5px);
    -webkit-background-clip:text; background-clip:text; color:transparent; }
</style>
