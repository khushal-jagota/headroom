<script lang="ts">
  /** A page's top line: where it lives on the left, its actions on the right. In the wide
   *  layout it is lifted onto the Stage's top line (StageTopLine), which stands at the top of
   *  the page panel on every page. On a phone it renders where it stands. */
  import type { Snippet } from "svelte";
  import { liftTopLine, wideLayout } from "../../lib/stage/frame.svelte";

  let { children }: { children: Snippet } = $props();
  $effect(() => {
    if (wideLayout.current) return liftTopLine(children);
  });
</script>

{#if !wideLayout.current}{@render children()}{/if}
