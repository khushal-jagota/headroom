<script lang="ts">
  /** The count of cards left moves with the deck, behind the page content. */
  import { untrack } from "svelte";
  import { ARRIVAL_DELAY_MS, readDeckTokens } from "../lib/review/deckMotion";
  import { move } from "../lib/motion/engine";
  import { colourStep, pulseKeyframes, pulseTiming, reducedMotion, reviewCardLanded, seamTarget, SEAM_PULSE_STEP, type ReviewSeamView } from "../lib/stage/seams";

  let { left, view }: {
    /** Cards left in this pass, the shown one included; null on the final page. */
    left: number | null;
    /** The deck's view: a new view is a move. */
    view: ReviewSeamView;
  } = $props();

  let box = $state<HTMLDivElement | null>(null);
  let shown: ReviewSeamView = null;

  function show(count: number | null, next: ReviewSeamView): void {
    if (!box) return;
    const previous = shown;
    shown = next;
    const moved = previous && next && (
      ("card" in previous ? previous.card : null) !== ("card" in next ? next.card : null)
    );
    const target = seamTarget(null, next);
    if (target?.colour) box.style.setProperty("--review-count-ink", colourStep(target.colour, target.step));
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
    const landed = reviewCardLanded(previous, next);
    if (landed) {
      const timing = pulseTiming(box);
      const peak = colourStep(landed, SEAM_PULSE_STEP);
      const frames = pulseKeyframes(timing).map(({ opacity, ...frame }) => ({
        ...frame, backgroundColor: opacity ? peak : "var(--review-count-ink)",
      }));
      digit.animate(frames, { duration: timing.total, delay: ARRIVAL_DELAY_MS });
    }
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
  .review-count { position:absolute; z-index:-1; right:22px; top:58px; width:72px; height:104px; pointer-events:none; }
  /* Heavy condensed digits with a fine hatch cut into their ink. */
  .review-count :global(.review-count-digit) { position:absolute; right:0; top:-20px; line-height:1;
    font-family:"Archivo Folio", var(--font-ui); font-weight:900; font-size:132px; letter-spacing:-.02em; font-variant-numeric:tabular-nums;
    background-color:var(--review-count-ink, var(--stage-ground)); background-image:repeating-linear-gradient(-58deg, rgb(0 0 0 / 0) 0 3px, rgb(0 0 0 / .5) 3px 4.5px);
    -webkit-background-clip:text; background-clip:text; color:transparent; }
</style>
