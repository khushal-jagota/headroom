<script lang="ts">
  /** Review's final page: a field of halftone dots in the page's bottom-right corner, behind the
   *  square. The dots sit on a 45° diamond lattice from the box's top-left corner and grow toward
   *  the bottom-right corner. The values are the --final-dots-* tokens in tokens.css. */
  import { onMount } from "svelte";
  import { fade } from "svelte/transition";
  import { ARRIVAL_DELAY_MS } from "../lib/review/deckMotion";
  import { reducedMotion } from "../lib/stage/seams";

  /** `reach` scales the field's size and `faint` halves its strength: the update take-over grows
   *  the field with its progress and drops it when the update fails. */
  let { animate, ink, reach: scale = 1, faint = false }: { animate: boolean; ink?: string | null; reach?: number; faint?: boolean } = $props();
  let canvas = $state<HTMLCanvasElement | null>(null);

  function draw(target: HTMLCanvasElement, scaleReach: number, weak: boolean) {
    const width = target.clientWidth, height = target.clientHeight;
    const scale = Math.min(2, window.devicePixelRatio || 1);
    target.width = Math.round(width * scale);
    target.height = Math.round(height * scale);
    const context = target.getContext("2d");
    if (!context || !width || !height) return;
    const style = getComputedStyle(target), token = (name: string) => parseFloat(style.getPropertyValue(name)) || 0;
    const pitch = token("--final-dots-pitch"), radius = token("--final-dots-radius"), least = token("--final-dots-least");
    if (pitch <= 0) return;
    // f = max(0, 1 − d / R): d from the bottom-right corner, R a share of the box's shorter reach.
    const reach = scaleReach * token("--final-dots-reach") * Math.min(width, token("--final-dots-reach-height") * height);
    const row = pitch / Math.SQRT2;
    context.scale(scale, scale);
    // A new ink must repaint the canvas even if its size stays the same.
    target.style.color = ink ?? "";
    context.fillStyle = style.color;
    context.globalAlpha = token("--final-dots-alpha") * (weak ? 0.5 : 1);
    context.beginPath();
    for (let index = 0; index * row < height + pitch; index++) {
      const y = index * row, offset = index % 2 ? pitch / 2 : 0;
      for (let x = offset; x < width + pitch; x += pitch) {
        const size = radius * Math.max(0, 1 - Math.hypot(width - x, height - y) / reach);
        if (size < least) continue;
        context.moveTo(x + size, y);
        context.arc(x, y, size, 0, Math.PI * 2);
      }
    }
    context.fill();
  }

  onMount(() => {
    if (!canvas) return;
    const target = canvas;
    const resize = new ResizeObserver(() => draw(target, scale, faint));
    resize.observe(target);
    // The dots arrive with the page: a fade in after the deck lands.
    if (animate && !reducedMotion())
      target.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 420, delay: ARRIVAL_DELAY_MS, easing: "ease-out", fill: "backwards" });
    return () => resize.disconnect();
  });
  $effect(() => {
    const size = scale, weak = faint;
    if (canvas && canvas.clientWidth) draw(canvas, size, weak);
  });
</script>

<canvas class="final-dots" aria-hidden="true" data-final-dots bind:this={canvas} out:fade={{ duration: reducedMotion() ? 0 : 150 }}></canvas>

<style>
  .final-dots { position:absolute; inset:0; width:100%; height:100%; z-index:-1; pointer-events:none; color:var(--final-dots-colour); }
</style>
