<script lang="ts">
  /** The seams' one owner (lib/stage/seams.ts): a layer inside the Stage's ground, under every card
   *  and the page, so it shows only in the gaps. Callers give intents only: the place's colour
   *  (the colour prop) and what Review shows (reviewSeams). This component alone decides how the
   *  colour moves. Two layers, bottom to top:
   *    - the tint that stays: one solid colour mixed into the ground, for the place, the Review
   *      card on screen, or Review's final page at its stronger blue;
   *    - Review's pulse as a card lands after another card.
   *  Every change of colour or strength crossfades over --seam-crossfade; the first paint and
   *  reduced motion show at once. */
  import { onMount, untrack } from "svelte";
  import { move } from "../../lib/motion/engine";
  import { springMotion } from "../../lib/motion/mode";
  import { ARRIVAL_DELAY_MS } from "../../lib/review/deckMotion";
  import { pulseKeyframes, pulseTiming, reducedMotion, reviewCardLanded, reviewSeams, seamTarget, tokenMilliseconds, type ReviewSeamView, type SeamTarget } from "../../lib/stage/seams";

  let { colour }: {
    /** The colour of where you are; null for a page that leaves the ground as it is. */
    colour: string | null;
  } = $props();

  let host = $state<HTMLDivElement | null>(null);
  let baseLayer = $state<HTMLDivElement | null>(null);
  let pulseLayer = $state<HTMLDivElement | null>(null);
  // What Review shows: read now, so a Stage that arrives during Review draws it at its first paint.
  let review = $state.raw<ReviewSeamView>(reviewSeams.current());

  function strength(name: string): number {
    const value = parseFloat(getComputedStyle(host!).getPropertyValue(name));
    return Number.isFinite(value) ? value : 0;
  }

  function sheet(layer: HTMLElement, background: string, opacity: number, underneath = false): HTMLDivElement {
    const node = document.createElement("div");
    node.className = "stage-seam-sheet";
    node.style.backgroundColor = background;
    node.style.opacity = String(opacity);
    if (underneath) layer.prepend(node); else layer.append(node);
    return node;
  }

  /** Take a sheet away over --seam-crossfade, or at once with reduced motion. A sheet already part
   *  faded goes in the same share of the time, so it never slows down. */
  function fadeAway(node: HTMLElement): void {
    if (reducedMotion()) { node.remove(); return; }
    // The proposed engine: the old colour leaves on the colour spring, from wherever it is.
    if (springMotion()) { void move(node, { opacity: 0 }, "colour", { hold: true }).finished.then(() => node.remove()); return; }
    const from = Number(getComputedStyle(node).opacity);
    node.getAnimations().forEach((animation) => animation.cancel());
    node.style.opacity = "0";
    node.animate([{ opacity: from }, { opacity: 0 }], { duration: tokenMilliseconds("--seam-crossfade", host!) * from, easing: "ease-in-out" })
      .finished.then(() => node.remove(), () => node.remove());
  }

  // ---------------------------------------------------------------- the tint that stays
  let settled: { target: SeamTarget; node: HTMLElement } | null = null;
  /** The one move: the new colour goes underneath, fully there, and the old one fades off the top.
   *  A colour still fading from an earlier move stays above and finishes on its own. */
  function settle(target: SeamTarget): void {
    if (!baseLayer) return;
    if (settled && settled.target.colour === target.colour && settled.target.mix === target.mix) return;
    const previous = settled?.node ?? null;
    const background = target.colour ? `color-mix(in srgb, ${target.colour} var(${target.mix}), var(--stage-ground))` : "var(--stage-ground)";
    const node = sheet(baseLayer, background, 1, true);
    node.dataset.seamMix = target.colour ? target.mix : "ground";
    settled = { target, node };
    if (previous) fadeAway(previous);
  }

  // ---------------------------------------------------------------- Review's pulse
  let pulseSheets: HTMLElement[] = [];
  /** Review's pulse, in the colour of the card that landed, as the card lands: every seam up to
   *  --seam-pulse-peak, in fast, a short hold, out slowly. An earlier pulse goes at this one's
   *  peak, so two never stack. */
  function pulse(colour: string): void {
    if (!pulseLayer || reducedMotion()) return;
    const timing = pulseTiming(host!);
    for (const old of pulseSheets) setTimeout(() => old.remove(), ARRIVAL_DELAY_MS + timing.in);
    const node = sheet(pulseLayer, colour, 0);
    pulseSheets = [node];
    const done = () => { node.remove(); pulseSheets = pulseSheets.filter((sheet) => sheet !== node); };
    node.animate(pulseKeyframes(timing, strength("--seam-pulse-peak")), { duration: timing.total, delay: ARRIVAL_DELAY_MS, fill: "both" }).finished.then(done, done);
  }

  let shownReview: ReviewSeamView = reviewSeams.current();
  $effect(() => {
    const view = review;
    const target = seamTarget(colour, view);
    if (!baseLayer) return;
    untrack(() => {
      const landed = reviewCardLanded(shownReview, view);
      shownReview = view;
      if (target) settle(target);
      if (landed) pulse(landed);
    });
  });

  onMount(() => reviewSeams.subscribe((next) => { review = next; }));
</script>

<div class="stage-seams" aria-hidden="true" bind:this={host} data-stage-seams>
  <div bind:this={baseLayer} data-seams-layer="tint"></div>
  <div bind:this={pulseLayer} data-seams-layer="pulse"></div>
</div>

<style>
  /* Inside the Stage's isolated shell, over its ground and under every card and the page. */
  .stage-seams { position:absolute; inset:0; z-index:-1; pointer-events:none; overflow:hidden; }
  .stage-seams > div, .stage-seams :global(.stage-seam-sheet) { position:absolute; inset:0; }
  /* A phone has no ground between panels. */
  @media (max-width:720px) { .stage-seams { display:none; } }
</style>
