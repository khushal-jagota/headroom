<script lang="ts">
  import type { Snippet } from "svelte";

  // The title carries no status mark: the conversation dock shows working and unread.
  let { title, avatar, line, children }: {
    title: Snippet;
    /** What leads the title, outside the heading: the owner's avatar and its editor. */
    avatar?: Snippet;
    /** The page's top line (PageLine). */
    line: Snippet;
    /** What stands under the title. */
    children?: Snippet;
  } = $props();
</script>

<header class="manager-workspace-head">
  {@render line()}
  {#if avatar}
    <div class="manager-workspace-title-row">
      {@render avatar()}
      <h1 class="manager-workspace-title" data-page-title>{@render title()}</h1>
    </div>
  {:else}
    <h1 class="manager-workspace-title" data-page-title>
      {@render title()}
    </h1>
  {/if}
  {@render children?.()}
</header>

<style>
  .manager-workspace-head { padding-top:0; }
  @media (min-width:721px) { .manager-workspace-head { min-height:var(--page-head-height); } }
  .manager-workspace-title { font-family:var(--font-ui); font-size:var(--type-page-title); font-weight:var(--weight-page-title); line-height:1.25; letter-spacing:-0.02em; margin-top:var(--space-1); overflow-wrap:anywhere; }
  /* No padding on the clamped block itself: ClampedText measures its scrollHeight
     against a line count, so padding there reports an empty recap as overflowing. */
  .manager-workspace-head :global(.manager-workspace-recap) { font-family:var(--font-ui); font-size:var(--type-md); font-weight:500; line-height:24px; max-width:var(--page-prose-measure); color:var(--text-muted); }
</style>
