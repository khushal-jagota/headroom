<script lang="ts">
  /** Demo only: the switch between today's motion and the engine, and a frame meter. */
  import { onMount } from "svelte";
  import { chooseMotionMode, type MotionMode } from "./mode";
  let { mode, framed }: { mode: MotionMode; framed: boolean } = $props();
  let fps = $state(0);
  let slow = $state(0);
  onMount(() => {
    let last = performance.now();
    const times: number[] = [];
    const intervals: number[] = [];
    let slowFrames: number[] = [];
    let frame = requestAnimationFrame(function tickFrame(now) {
      const gap = now - last;
      last = now;
      times.push(now);
      while (times.length && times[0] < now - 1000) times.shift();
      intervals.push(gap);
      if (intervals.length > 240) intervals.shift();
      const sorted = [...intervals].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)] ?? 16;
      if (gap > median * 1.6 && gap < 1000) slowFrames.push(now);
      slowFrames = slowFrames.filter((at) => at > now - 10000);
      fps = times.length;
      slow = slowFrames.length;
      frame = requestAnimationFrame(tickFrame);
    });
    return () => cancelAnimationFrame(frame);
  });
</script>

<div class="motion-pill" class:framed>
  {#if !framed}
    <button type="button" class:on={mode === "today"} onclick={() => chooseMotionMode("today")}>Today</button>
    <button type="button" class:on={mode === "spring"} onclick={() => chooseMotionMode("spring")}>Proposal</button>
  {:else}
    <span class="name">{mode === "spring" ? "Proposal" : "Today"}</span>
  {/if}
  <span class="meter">{fps} fps · {slow} slow frames in 10 s</span>
</div>

<style>
  .motion-pill { position:fixed; z-index:2147483000; left:50%; top:6px; transform:translateX(-50%); display:flex; align-items:center; gap:4px; padding:3px; border-radius:999px; background:rgb(20 20 20 / 88%); border:1px solid rgb(255 255 255 / 10%); font:500 11px/1 Inter, system-ui, sans-serif; color:rgb(255 255 255 / 60%); pointer-events:auto; }
  button { border:0; border-radius:999px; padding:5px 10px; background:transparent; color:inherit; font:inherit; cursor:pointer; }
  button.on { background:#1c48ff; color:white; }
  .name { padding:5px 10px; border-radius:999px; background:rgb(255 255 255 / 8%); color:white; }
  .meter { padding:0 8px; font-variant-numeric:tabular-nums; }
</style>
