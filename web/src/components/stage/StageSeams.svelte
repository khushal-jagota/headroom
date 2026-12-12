<script lang="ts">
  /** The seams' colour (lib/stage/seams.ts): a layer inside the Stage's ground, under every card
   *  and the page, so it shows only in the gaps. Four layers, bottom to top:
   *    - the tint that stays on the place you are on;
   *    - Review's final page: full blue while new cards wait, dimmed when nothing is new;
   *    - the faded glow round a hovered sidebar card;
   *    - the one pulse, full colour, on every move.
   *  Hover never pulses. A move pulses, then settles to the tint. */
  import { onMount, untrack } from "svelte";
  import { ARRIVAL_DELAY_MS } from "../../lib/review/deckMotion";
  import { pulseKeyframes, pulseTiming, receiveSeamMoments, reducedMotion, SEAM_REVIEW, tokenMilliseconds, type FinalSeams, type SeamPlace } from "../../lib/stage/seams";

  let { place, placeOwner, rail, cardColour }: {
    /** Where you are; null for a page that leaves the ground as it is. */
    place: SeamPlace | null;
    /** The sidebar card the place belongs to ("chief" or a Manager id): its hover adds nothing. */
    placeOwner: string | null;
    rail: HTMLElement | null;
    /** A sidebar card's owner and colour. */
    cardColour: (card: HTMLElement) => { owner: string; colour: string } | null;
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

  function sheet(layer: HTMLElement, colour: string, opacity: number): HTMLDivElement {
    const node = document.createElement("div");
    node.className = "stage-seam-sheet";
    node.style.backgroundColor = colour;
    node.style.opacity = String(opacity);
    layer.append(node);
    return node;
  }

  /** Take a sheet away over the pulse's out, or at once. */
  function fadeAway(node: HTMLElement, motion: boolean): void {
    if (!motion) { node.remove(); return; }
    const from = getComputedStyle(node).opacity;
    node.getAnimations().forEach((animation) => animation.cancel());
    node.animate([{ opacity: from }, { opacity: 0 }], { duration: pulseTiming(host!).out, easing: "ease-in-out", fill: "forwards" })
      .finished.then(() => node.remove(), () => node.remove());
  }

  // The newest pulse, and the sheets that go at its peak, so two colours never show at once.
  let pulseSheets: HTMLElement[] = [];
  let lastPulse = { at: -Infinity, peak: 0 };
  const finalLeaving = new Set<HTMLElement>();

  /** The one pulse: every seam in full colour, in fast, a short hold, out slowly over the tint.
   *  An earlier pulse, and a final page that is leaving, go at this one's peak. */
  function pulse(colour: string, delayMs: number): void {
    if (!pulseLayer || reducedMotion()) return;
    const timing = pulseTiming(host!);
    const peakIn = delayMs + timing.in;
    for (const old of [...pulseSheets, ...finalLeaving]) setTimeout(() => old.remove(), peakIn);
    finalLeaving.clear();
    const node = sheet(pulseLayer, colour, 0);
    pulseSheets = [node];
    lastPulse = { at: performance.now(), peak: performance.now() + peakIn };
    const done = () => { node.remove(); pulseSheets = pulseSheets.filter((sheet) => sheet !== node); };
    node.animate(pulseKeyframes(timing), { duration: timing.total, delay: delayMs, fill: "both" }).finished.then(done, done);
  }

  /** Take a sheet away: at the peak of a pulse that has just started, or else by fading. */
  function goUnderPulse(node: HTMLElement, motion: boolean): void {
    const now = performance.now();
    if (motion && now - lastPulse.at < 100) setTimeout(() => node.remove(), Math.max(0, lastPulse.peak - now));
    else fadeAway(node, motion);
  }

  // ---------------------------------------------------------------- the tint that stays
  let settled: { colour: string; node: HTMLElement } | null = null;
  let shownKey: string | null | undefined = undefined;
  // When the place last changed, and whether its pulse has run: a colour that arrives soon
  // after a move (its data was still loading) still gets the move's pulse.
  let movedAt = -Infinity;
  let pulsedKey: string | null = null;
  const LATE_COLOUR_MS = 1500;
  function settle(next: SeamPlace | null): void {
    if (!baseLayer) return;
    const first = shownKey === undefined;
    const moved = !first && (next?.key ?? null) !== shownKey;
    shownKey = next?.key ?? null;
    const colour = next?.colour ?? null;
    const motion = !first && !reducedMotion();
    const timing = pulseTiming(host!);
    const now = performance.now();
    if (moved) movedAt = now;
    const late = !moved && colour !== null && pulsedKey !== shownKey && now - movedAt < LATE_COLOUR_MS;
    const pulsing = (moved || late) && colour !== null;
    if (pulsing) { pulse(colour!, 0); pulsedKey = shownKey; }
    if (hovered && hovered.owner === placeOwner) unhover(true);
    if (settled?.colour === colour) return;
    const previous = settled?.node ?? null;
    settled = null;
    if (colour) {
      const tint = strength("--seam-tint");
      const node = sheet(baseLayer, colour, tint);
      settled = { colour, node };
      // A move: the tint comes in under the pulse as it fades. A colour that changes in place fades in.
      const settleMs = timing.total * 0.7;
      if (motion && pulsing) node.animate([{ opacity: 0 }, { opacity: 0, offset: timing.in / settleMs }, { opacity: tint }], { duration: settleMs, easing: "ease-in-out", fill: "backwards" });
      else if (motion) node.animate([{ opacity: 0 }, { opacity: tint }], { duration: timing.out, easing: "ease-in-out", fill: "backwards" });
    }
    if (previous) goUnderPulse(previous, motion);
  }
  $effect(() => {
    const next = place;
    if (!baseLayer) return;
    untrack(() => settle(next));
  });

  // ---------------------------------------------------------------- the glow round a hovered card
  let hovered: { card: HTMLElement; owner: string; node: HTMLElement } | null = null;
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
    if (!colour || colour.owner === placeOwner || !hoverLayer) return;
    const node = sheet(hoverLayer, colour.colour, strength("--seam-hover"));
    hovered = { card, owner: colour.owner, node };
    // A hover is no moment: it fades in on the ordinary entrance, and never pulses.
    if (!reducedMotion()) node.animate([{ opacity: 0 }, { opacity: node.style.opacity }], { duration: tokenMilliseconds("--motion-slow", host!), easing: "cubic-bezier(0.2, 0.7, 0.3, 1)", fill: "backwards" });
    if (!followFrame) follow();
  }
  function unhover(now = false): void {
    clearTimeout(hoverRelease);
    if (!now) { hoverRelease = window.setTimeout(() => unhover(true), 90); return; }
    if (!hovered) return;
    fadeAway(hovered.node, !reducedMotion());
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

  // ---------------------------------------------------------------- Review's final page and moves
  let finalSheet: HTMLElement | null = null;
  function finalPage(state: FinalSeams, animate: boolean): void {
    if (!finalLayer) return;
    const motion = animate && !reducedMotion();
    if (!state) {
      const leaving = finalSheet;
      finalSheet = null;
      if (!leaving) return;
      // Leaving for a place that pulses: the blue goes at the pulse's peak, however the two arrive.
      finalLeaving.add(leaving);
      goUnderPulse(leaving, motion);
      return;
    }
    // Full blue while new cards wait; dimmed when there is nothing new.
    const opacity = state === "new" ? 1 : strength("--seam-final-idle");
    if (finalSheet) {
      // New cards arriving, or the last one going: an ease, never a flash.
      const from = getComputedStyle(finalSheet).opacity;
      finalSheet.getAnimations().forEach((animation) => animation.cancel());
      finalSheet.style.opacity = String(opacity);
      if (!reducedMotion()) finalSheet.animate([{ opacity: from }, { opacity }], { duration: pulseTiming(host!).out, easing: "ease-in-out" });
      return;
    }
    finalSheet = sheet(finalLayer, SEAM_REVIEW, opacity);
    // In like the pulse comes in, landing with the page; then it stays.
    if (motion) finalSheet.animate([{ opacity: 0 }, { opacity }], { duration: pulseTiming(host!).in, delay: ARRIVAL_DELAY_MS, easing: "ease-out", fill: "backwards" });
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
  .stage-seams { opacity:.22; position:absolute; inset:0; z-index:-1; pointer-events:none; overflow:hidden; }
  .stage-seams > div, .stage-seams :global(.stage-seam-sheet) { position:absolute; inset:0; }
  /* At the end of Review, leave the frame neutral once the pulse settles. */
  [data-seams-layer="final"] { opacity:0; }
  /* A phone has no ground between panels. */
  @media (max-width:720px) { .stage-seams { display:none; } }
</style>
