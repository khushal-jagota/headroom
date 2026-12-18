<script lang="ts">
  /** The seams' colour (lib/stage/seams.ts): a layer inside the Stage's ground, under every card
   *  and the page, so it shows only in the gaps. Three layers, bottom to top:
   *    - the tint that stays on the place you are on, or on the Review card on screen;
   *    - Review's final page: its blue, stronger while new cards wait;
   *    - Review's pulse as a card lands after another card.
   *  The tint is one solid colour, mixed into the ground. A move crossfades and never pulses. */
  import { onMount, untrack } from "svelte";
  import { ARRIVAL_DELAY_MS } from "../../lib/review/deckMotion";
  import { pulseKeyframes, pulseTiming, receiveSeamMoments, reducedMotion, SEAM_REVIEW, tokenMilliseconds, type FinalSeams } from "../../lib/stage/seams";

  let { colour }: {
    /** The colour of where you are; null for a page that leaves the ground as it is. */
    colour: string | null;
  } = $props();

  let host = $state<HTMLDivElement | null>(null);
  let baseLayer = $state<HTMLDivElement | null>(null);
  let finalLayer = $state<HTMLDivElement | null>(null);
  let pulseLayer = $state<HTMLDivElement | null>(null);

  function strength(name: string): number {
    const value = parseFloat(getComputedStyle(host!).getPropertyValue(name));
    return Number.isFinite(value) ? value : 0;
  }

  /** A colour mixed into the ground by a mix token: one solid colour. */
  function mixed(colour: string, mixToken: string): string {
    return `color-mix(in srgb, ${colour} var(${mixToken}), var(--stage-ground))`;
  }

  function sheet(layer: HTMLElement, background: string, opacity: number, underneath = false): HTMLDivElement {
    const node = document.createElement("div");
    node.className = "stage-seam-sheet";
    node.style.backgroundColor = background;
    node.style.opacity = String(opacity);
    if (underneath) layer.prepend(node); else layer.append(node);
    return node;
  }

  /** Take a sheet away over a duration token, or at once. A sheet already part faded goes in the
   *  same share of the time, so it never slows down. */
  function fadeAway(node: HTMLElement, durationToken: string, motion: boolean): void {
    if (!motion) { node.remove(); return; }
    const from = Number(getComputedStyle(node).opacity);
    node.getAnimations().forEach((animation) => animation.cancel());
    node.style.opacity = "0";
    node.animate([{ opacity: from }, { opacity: 0 }], { duration: tokenMilliseconds(durationToken, host!) * from, easing: "ease-in-out" })
      .finished.then(() => node.remove(), () => node.remove());
  }

  // ---------------------------------------------------------------- the tint that stays
  let settled: { colour: string | null; node: HTMLElement } | null = null;
  /** A move: the new tint goes underneath, fully there, and the old one fades off the top. A
   *  tint still fading from an earlier move stays above and finishes on its own. */
  function settle(next: string | null): void {
    if (!baseLayer) return;
    if (settled && settled.colour === next) return;
    const previous = settled?.node ?? null;
    const node = sheet(baseLayer, next ? mixed(next, "--seam-tint") : "var(--stage-ground)", 1, true);
    settled = { colour: next, node };
    if (previous) fadeAway(previous, "--seam-crossfade", !reducedMotion());
  }
  // Review's card on screen: its colour stands in for the place's while it shows.
  let reviewCard = $state<string | null>(null);
  $effect(() => {
    const next = reviewCard ?? colour;
    if (!baseLayer) return;
    untrack(() => settle(next));
  });

  // ---------------------------------------------------------------- Review: its pulse and final page
  let pulseSheets: HTMLElement[] = [];
  /** Review's pulse, in the colour of the card that landed: every seam up to --seam-pulse-peak, in
   *  fast, a short hold, out slowly. An earlier pulse goes at this one's peak, so two never stack. */
  function pulse(colour: string, delayMs: number): void {
    if (!pulseLayer || reducedMotion()) return;
    const timing = pulseTiming(host!);
    for (const old of pulseSheets) setTimeout(() => old.remove(), delayMs + timing.in);
    const node = sheet(pulseLayer, colour, 0);
    pulseSheets = [node];
    const done = () => { node.remove(); pulseSheets = pulseSheets.filter((sheet) => sheet !== node); };
    node.animate(pulseKeyframes(timing, strength("--seam-pulse-peak")), { duration: timing.total, delay: delayMs, fill: "both" }).finished.then(done, done);
  }

  let finalSheet: HTMLElement | null = null;
  function finalPage(state: FinalSeams, animate: boolean): void {
    if (!finalLayer) return;
    const motion = animate && !reducedMotion();
    if (!state) {
      if (finalSheet) fadeAway(finalSheet, "--seam-crossfade", motion);
      finalSheet = null;
      return;
    }
    const opacity = strength(state === "new" ? "--seam-final-new" : "--seam-final-idle");
    if (finalSheet) {
      // New cards arriving, or the last one going: an ease, never a flash.
      const from = getComputedStyle(finalSheet).opacity;
      finalSheet.getAnimations().forEach((animation) => animation.cancel());
      finalSheet.style.opacity = String(opacity);
      if (!reducedMotion()) finalSheet.animate([{ opacity: from }, { opacity }], { duration: tokenMilliseconds("--seam-final-ease", host!), easing: "ease-in-out" });
      return;
    }
    finalSheet = sheet(finalLayer, SEAM_REVIEW, opacity);
    // In quickly, landing with the page; then it stays.
    if (motion) finalSheet.animate([{ opacity: 0 }, { opacity }], { duration: tokenMilliseconds("--seam-final-enter", host!), delay: ARRIVAL_DELAY_MS, easing: "ease-out", fill: "backwards" });
  }

  onMount(() => {
    const stop = receiveSeamMoments({ card: (next) => { reviewCard = next; }, pulse, finalPage });
    return stop;
  });
</script>

<div class="stage-seams" aria-hidden="true" bind:this={host} data-stage-seams>
  <div bind:this={baseLayer} data-seams-layer="tint"></div>
  <div bind:this={finalLayer} data-seams-layer="final"></div>
  <div bind:this={pulseLayer} data-seams-layer="pulse"></div>
</div>

<style>
  /* Inside the Stage's isolated shell, over its ground and under every card and the page. */
  .stage-seams { position:absolute; inset:0; z-index:-1; pointer-events:none; overflow:hidden; }
  .stage-seams > div, .stage-seams :global(.stage-seam-sheet) { position:absolute; inset:0; }
  /* A phone has no ground between panels. */
  @media (max-width:720px) { .stage-seams { display:none; } }
</style>
