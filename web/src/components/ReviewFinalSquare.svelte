<script module lang="ts">
  const SPOTS = [
    { size: 200, dye: "colour-gold" },
    { size: 170, dye: "colour-gold" },
    { size: 180, dye: "colour-6" },
    { size: 250, dye: "colour-10" },
    { size: 210, dye: "colour-5" },
  ];
  // Each arrival on the final page is a visit, counted for this run of the app.
  let visits = 0;

  /** A tile of monochrome noise, the square's print grain. */
  const grains = new Map<string, string>();
  function grain(rgb: [number, number, number], alpha: number, power: number, size: number, seed: number, fibres = 0): string {
    const key = JSON.stringify([rgb, alpha, power, size, seed, fibres]);
    const cached = grains.get(key);
    if (cached !== undefined) return cached;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context) { grains.set(key, "none"); return "none"; }
    const image = context.createImageData(size, size);
    let state = seed;
    const random = () => (state = (state * 16807) % 2147483647) / 2147483647;
    for (let index = 0; index < size * size; index++) {
      image.data.set([...rgb, Math.pow(random(), power) * alpha * 255], index * 4);
    }
    context.putImageData(image, 0, 0);
    if (fibres) {
      context.globalAlpha = fibres;
      context.strokeStyle = `rgb(${rgb.join(",")})`;
      context.lineWidth = .6;
      for (let index = 0; index < size * 1.2; index++) {
        const x = random() * size, y = random() * size, angle = random() * Math.PI, length = 3 + random() * 9;
        context.beginPath();
        context.moveTo(x, y);
        context.quadraticCurveTo(x + Math.cos(angle + .6) * length * .6, y + Math.sin(angle + .6) * length * .6, x + Math.cos(angle) * length, y + Math.sin(angle) * length);
        context.stroke();
      }
    }
    const url = `url(${canvas.toDataURL()})`;
    grains.set(key, url);
    return url;
  }
</script>

<script lang="ts">
  /** Review's final page: an upright cut-out square of coloured card, in one of five designed
   *  spots, each visit the next. It drops a short way as the page lands. */
  import { onMount } from "svelte";
  import { fade } from "svelte/transition";
  import { ARRIVAL_DELAY_MS } from "../lib/review/deckMotion";
  import { reducedMotion } from "../lib/stage/seams";

  import type { AvatarsResponse } from "../../../server/managers/contracts";
  import { canvasPixels, feltLook, loadFelt } from "../lib/avatars/felt";
  import { followPointer, registerAvatar, releaseAvatar } from "../lib/avatars/motion";
  import { fitPortrait, placeSquare } from "../lib/review/finalSquare";

  let { animate, avatars, finalPage }: {
    animate: boolean;
    avatars: AvatarsResponse | undefined;
    finalPage: HTMLElement | null;
  } = $props();

  const visit = visits++;
  const spot = visit % SPOTS.length;
  const place = SPOTS[spot];
  const pixels = canvasPixels(place.size);
  let square = $state<HTMLElement | null>(null);
  let canvas: HTMLCanvasElement;
  let portrait = $state<ReturnType<typeof feltLook>>();

  // Take the first roster available for this visit, even if it arrives after the queue.
  $effect(() => {
    if (portrait || !avatars) return;
    const { managers, chief } = avatars;
    const entry = managers.length ? managers[visit % managers.length] : chief;
    portrait = feltLook(entry.avatar, place.dye);
  });

  $effect(() => {
    if (square && finalPage) return placeSquare(square, finalPage, spot, place.size);
  });

  $effect(() => {
    const look = portrait;
    if (!look) return;
    const panel = canvas.closest<HTMLElement>(".board-workspace-right")!;
    let active = true;
    let cleanup: (() => void) | undefined;
    loadFelt(look.character).then(() => {
      if (!active) return;
      const hero = registerAvatar(canvas, place.size, "hero", look);
      fitPortrait(canvas);
      const stop = followPointer(hero, panel);
      cleanup = () => { stop(); releaseAvatar(hero); };
    }, () => { /* Keep the colored square if the artwork is unavailable. */ });
    return () => { active = false; cleanup?.(); };
  });

  onMount(() => {
    if (!square) return;
    square.style.setProperty("--final-square-grain-dark", grain([30, 0, 10], .24, 2.8, 150, 3, .14));
    square.style.setProperty("--final-square-grain-light", grain([255, 240, 230], .16, 4, 210, 9));
    // A short drop: 36px, landing without a bounce.
    if (animate && !reducedMotion())
      square.animate([{ transform: "translateY(-36px)", opacity: 0 }, { opacity: 1, offset: .3 }, { transform: "none", opacity: 1 }],
        { duration: 420, delay: ARRIVAL_DELAY_MS, easing: "cubic-bezier(.5, 0, .25, 1)", fill: "backwards" });
  });
</script>

<i class="final-square" aria-hidden="true" data-final-square={spot + 1} bind:this={square} out:fade={{ duration: reducedMotion() ? 0 : 150 }}
  style:--final-square-colour={`var(--final-square-${spot + 1})`}>
  <canvas bind:this={canvas} width={pixels} height={pixels}></canvas>
</i>

<style>
  canvas { position:absolute; height:auto; }
  .final-square { position:absolute; overflow:hidden; visibility:hidden; pointer-events:none; border-radius:2px;
    background-color:var(--final-square-colour); background-image:var(--final-square-grain-dark, none), var(--final-square-grain-light, none); background-size:150px, 210px;
    box-shadow:inset 0 0 0 1px rgb(0 0 0 / 6%), 0 14px 26px -18px rgb(0 0 0 / 90%); }
</style>
