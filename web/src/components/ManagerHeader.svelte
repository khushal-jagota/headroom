<script lang="ts">
  import type { Snippet } from "svelte";
  import type { ConversationSignal } from "../lib/conversationSignal";
  import ConversationSignalMark from "./ConversationSignalMark.svelte";
  import WindowPageRow from "./desktopWindow/WindowPageRow.svelte";

  let { title, eyebrow, actions, line, children, signal, conversationId = null }: {
    title: Snippet;
    eyebrow?: Snippet;
    /** The page's own utilities, at the right end of the top band. */
    actions?: Snippet;
    /** A page's own top line, in place of the band. */
    line?: Snippet;
    /** What stands under the title. */
    children?: Snippet;
    signal?: Partial<ConversationSignal>;
    conversationId?: string | null;
  } = $props();
</script>

<header class="manager-workspace-head">
  {#if line}
    {@render line()}
  {:else}
  <!-- The top band is the same height on every page, so titles share one line: where the
       page lives on the left (nothing is invented where there is no such place), and the
       page's own utilities on the right, quiet and always visible. -->
  <!-- In the desktop window the band is pinned on the window's top row. -->
  <WindowPageRow>
  <div class="page-band">
    <div class="page-band-place" data-window-row-context>{#if eyebrow}{@render eyebrow()}{/if}</div>
    {#if actions}<div class="page-band-actions" data-window-row-actions>{@render actions()}</div>{/if}
  </div>
  </WindowPageRow>
  {/if}
  <h1 class="manager-workspace-title">
    {@render title()}
    <!-- The title shows the unread dot, never the working spinner: the status line says Working. -->
    <ConversationSignalMark signal={signal && {...signal, working:false}} {conversationId} class="manager-workspace-title-mark" />
  </h1>
  {@render children?.()}
</header>

<style>
  .manager-workspace-head { padding-top:0; }
  .manager-workspace-title { font-family:var(--font-ui); font-size:var(--type-page-title); font-weight:var(--weight-page-title); line-height:1.25; letter-spacing:-0.02em; margin-top:var(--space-1); overflow-wrap:anywhere; }
  /* No padding on the clamped block itself: ClampedText measures its scrollHeight
     against a line count, so padding there reports an empty recap as overflowing. */
  .manager-workspace-head :global(.manager-workspace-recap) { font-family:var(--font-ui); font-size:var(--type-md); font-weight:500; line-height:24px; max-width:var(--page-prose-measure); color:var(--text-muted); }
</style>
