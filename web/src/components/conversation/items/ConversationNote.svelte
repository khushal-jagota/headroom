<script lang="ts">
  import type { Snippet } from "svelte";
  let { children }: { children: Snippet } = $props();
</script>

<div class="cv-note" data-conversation-note>{@render children()}</div>

<style>
  .cv-note {
    padding-inline-start: calc(var(--cv-mark-slot) + var(--cv-s2));
    padding-block-end: var(--cv-s2);
    font: var(--cv-weight-body) var(--cv-type-prose)/var(--cv-leading-prose) var(--cv-font);
    color: var(--cv-t1);
    overflow-wrap: anywhere;
  }
</style>
