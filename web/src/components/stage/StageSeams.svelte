<script lang="ts">
  /** The seams' colour (lib/stage/seams.ts): a layer inside the Stage's ground, under every card
   *  and the page, so it shows only in the gaps. Four layers, bottom to top:
   *    - the tint that stays on the place you are on;
   *    - Review's final page: its blue, stronger while new cards wait;
   *    - the glow round a hovered sidebar card;
   *    - Review's pulse as each card lands.
   *  The tint and the glow are each one solid colour, mixed into the ground, so a layer on top
   *  replaces the colour under it and never mixes a third. A move crossfades and never pulses. */
  import { onMount, untrack } from "svelte";
  import { ARRIVAL_DELAY_MS } from "../../lib/review/deckMotion";
  import { pulseKeyframes, pulseTiming, receiveSeamMoments, reducedMotion, SEAM_REVIEW, tokenMilliseconds, type FinalSeams } from "../../lib/stage/seams";

  let { colour, rail, cardColour }: {
    /** The colour of where you are; null for a page that leaves the ground as it is. */
    colour: string | null;
    rail: HTMLElement | null;
    /** A sidebar card's colour. */
    cardColour: (card: HTMLElement) => string | null;
  } = $props();

  let host = $state<HTMLDivElement | null>(null);
  let baseLayer = $state<HTMLDivElement | null>(null);
  let finalLayer = $state<HTMLDivElement | null>(null);
  let hoverLayer = $state<HTMLDivElement | null>(null);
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
  $effect(() => {
    const next = colour;
    if (!baseLayer) return;
    untrack(() => settle(next));
  });

  // ---------------------------------------------------------------- the glow round a hovered card
  let hovered: { card: HTMLElement; node: HTMLElement } | null = null;
  let hoverRelease = 0;
  let followFrame = 0;
  function glowMask(card: HTMLElement): string {
    const box = card.getBoundingClientRect(), ground = host!.getBoundingClientRect();
    const at = `ellipse ${box.width / 2 + 16}px ${box.height / 2 + 16}px at ${box.left + box.width / 2 - ground.left}px ${box.top + box.height / 2 - ground.top}px`;
    return `radial-gradient(${at}, #000 100%, transparent 240%)`;
  }
  function follow(): void {
    followFrame = 0;
    if (!hovered) return;
    if (!hovered.card.isConnected) { unhover(true); return; }
    const mask = glowMask(hovered.card);
    hovered.node.style.maskImage = mask;
    hovered.node.style.setProperty("-webkit-mask-image", mask);
    followFrame = requestAnimationFrame(follow);
  }
  function hover(card: HTMLElement): void {
    clearTimeout(hoverRelease);
    if (hovered?.card === card) return;
    const colour = cardColour(card);
    unhover(true);
    if (!colour || !hoverLayer) return;
    const node = sheet(hoverLayer, mixed(colour, "--seam-hover-mix"), 1);
    hovered = { card, node };
    // A hover is no moment: it fades in on the ordinary entrance, and never pulses.
    if (!reducedMotion()) node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: tokenMilliseconds("--motion-slow", host!), easing: "cubic-bezier(0.2, 0.7, 0.3, 1)", fill: "backwards" });
    if (!followFrame) follow();
  }
  function unhover(now = false): void {
    clearTimeout(hoverRelease);
    if (!now) { hoverRelease = window.setTimeout(() => unhover(true), 90); return; }
    if (!hovered) return;
    fadeAway(hovered.node, "--motion-enter", !reducedMotion());
    hovered = null;
  }
  $effect(() => {
    const list = rail;
    if (!list) return;
    const over = (event: PointerEvent): void => {
      if (event.pointerType === "touch") return;
      const row = (event.target as Element | null)?.closest?.(".identity, .worker-row");
      const card = row?.closest<HTMLElement>(".manager-card");
      if (card && list.contains(card)) hover(card); else unhover();
    };
    const leave = (): void => unhover();
    list.addEventListener("pointerover", over);
    list.addEventListener("pointerleave", leave);
    return () => {
      list.removeEventListener("pointerover", over);
      list.removeEventListener("pointerleave", leave);
    };
  });

  // ---------------------------------------------------------------- Review: its pulse and final page
  let pulseSheets: HTMLElement[] = [];
  /** Review's pulse: every seam up to --seam-pulse-peak, in fast, a short hold, out slowly. An
   *  earlier pulse goes at this one's peak, so two never stack. */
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
    const stop = receiveSeamMoments({ pulse, finalPage });
    return () => {
      stop();
      clearTimeout(hoverRelease);
      cancelAnimationFrame(followFrame);
    };
  });
</script>

<div class="stage-seams" aria-hidden="true" bind:this={host} data-stage-seams>
  <div bind:this={baseLayer} data-seams-layer="tint"></div>
  <div bind:this={finalLayer} data-seams-layer="final"></div>
  <div bind:this={hoverLayer} data-seams-layer="hover"></div>
  <div bind:this={pulseLayer} data-seams-layer="pulse"></div>
</div>

<style>
  /* Inside the Stage's isolated shell, over its ground and under every card and the page. */
  .stage-seams { position:absolute; inset:0; z-index:-1; pointer-events:none; overflow:hidden; }
  .stage-seams > div, .stage-seams :global(.stage-seam-sheet) { position:absolute; inset:0; }
  /* A phone has no ground between panels. */
  @media (max-width:720px) { .stage-seams { display:none; } }
</style>
