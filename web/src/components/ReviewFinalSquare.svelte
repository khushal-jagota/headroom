<script module lang="ts">
  /** The five designed spots, one per visit to the final page, in order. Negative offsets are cut
   *  by the panel's edge. The colours are --final-square-1 to -5 in tokens.css. */
  const SPOTS: { size: number; left?: string; right?: string; top?: string; bottom?: string }[] = [
    { size: 200, left: "-112px", top: "38%" },      // pink, halfway up the left
    { size: 170, right: "200px", top: "84px" },     // cobalt, high on the right
    { size: 180, right: "140px", bottom: "112px" }, // gold, resting on the composer
    { size: 250, right: "-110px", top: "30%" },     // green, cut by the right edge
    { size: 210, right: "-96px", bottom: "-74px" }, // vermilion, the bottom-right corner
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

  let { animate }: { animate: boolean } = $props();

  visits += 1;
  const spot = (visits - 1) % SPOTS.length;
  const place = SPOTS[spot];
  let square = $state<HTMLElement | null>(null);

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
  style:--final-square-colour={`var(--final-square-${spot + 1})`} style:width={`${place.size}px`} style:height={`${place.size}px`}
  style:left={place.left} style:right={place.right} style:top={place.top} style:bottom={place.bottom}></i>

<style>
  .final-square { position:absolute; pointer-events:none; border-radius:2px;
    background-color:var(--final-square-colour); background-image:var(--final-square-grain-dark, none), var(--final-square-grain-light, none); background-size:150px, 210px;
    box-shadow:inset 0 0 0 1px rgb(0 0 0 / 6%), 0 14px 26px -18px rgb(0 0 0 / 90%); }
</style>
