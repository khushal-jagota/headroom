<script lang="ts">
  /** The one line above a page title: where the page lives on the left, its controls on the
   *  right. It never wraps, and the facts shorten to an ellipsis first. */
  import type { Snippet } from "svelte";
  import WindowPageRow from "../desktopWindow/WindowPageRow.svelte";

  let { mark, facts, stateFact = null, controls }: {
    /** A mark that leads the facts, such as the machine's icon. */
    mark?: Snippet;
    facts: readonly string[];
    /** A fact that is only sometimes true, such as "Backlogged". It is never cut off. */
    stateFact?: string | null;
    controls?: Snippet;
  } = $props();
</script>

<!-- In the desktop window the line is pinned on the window's top row. Its controls are not
     marked as that row's actions: they already fit, so the row never folds them. -->
<WindowPageRow>
  <div class="page-line" data-page-line>
    <div class="page-line-place" data-window-row-context>
      <div class="page-facts">
        {#if mark}<span class="page-facts-mark">{@render mark()}</span>{/if}
        <span class="page-facts-text" data-page-facts>{#each facts as fact, index (index)}{#if index > 0}<span class="page-facts-separator" aria-hidden="true">·</span>{/if}<span>{fact}</span>{/each}</span>
        {#if stateFact}<span class="page-facts-separator" aria-hidden="true">·</span><span class="page-facts-state" data-page-state>{stateFact}</span>{/if}
      </div>
    </div>
    {#if controls}<div class="page-line-controls">{@render controls()}</div>{/if}
  </div>
</WindowPageRow>

<style>
  .page-line { display:flex; align-items:center; gap:var(--space-3); height:var(--page-band-height); }
  .page-line-place { flex:1 1 auto; min-width:0; }
  .page-facts { display:flex; align-items:center; min-width:0; white-space:nowrap; color:var(--tone-tertiary); font-family:var(--font-ui); font-size:var(--type-small); font-weight:var(--weight-small); line-height:18px; font-variant-numeric:tabular-nums; }
  /* The mark has a tooltip, so the desktop window must not take it as a place to drag. */
  .page-facts-mark { display:inline-flex; flex:none; margin-right:var(--space-2); -webkit-app-region:no-drag; }
  .page-facts-text { min-width:0; overflow:hidden; text-overflow:ellipsis; }
  .page-facts-separator { flex:none; padding-inline:6px; }
  .page-facts-state { flex:none; color:var(--tone-primary); }
  /* The ••• glyph ends on the column's edge, its hover fill reaching past it. */
  .page-line-controls { display:flex; flex:none; align-items:center; gap:var(--space-1); margin-right:calc((var(--space-4) - var(--button-height)) / 2); }
</style>
