<script lang="ts">
  import type { ShellUtility } from "../lib/shellDestinations";
  let { name }: { name: ShellUtility | "settled" | "workspace" | "more" } = $props();
</script>
<!-- One icon family: a 24-unit grid, 1.6 strokes, round caps and joins, and the same optical
     weight for every glyph (two strokes of detail at most, no nested rings). -->
<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  {#if name === "review"}<path d="M3.75 13h4.5l1.5 2.5h4.5l1.5-2.5h4.5" /><path d="M6.4 5.25h11.2a1 1 0 0 1 .96.72L20.25 12.5v5a1.75 1.75 0 0 1-1.75 1.75h-13a1.75 1.75 0 0 1-1.75-1.75v-5L5.44 5.97a1 1 0 0 1 .96-.72Z" />
  {:else if name === "workspace"}<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M10 4v16M3 11h7"/>
  {:else if name === "more"}<g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></g>
  {:else if name === "usage"}<path d="M4.5 19.25h15" /><path d="M7.5 15.5v-3.5M12 15.5V6.5M16.5 15.5V9.75" />
  {:else if name === "settled"}<path d="M5 8.5v9a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-9" /><path d="M3.5 5h17v3.5h-17z" /><path d="M10 12.5h4" />
  {:else if name === "vps"}<rect x="4" y="4.75" width="16" height="14.5" rx="2.75" /><path d="M4 12h16M7.75 8.4h.01M7.75 15.6h.01" />
  {:else}<path d="M4 8h9.5M18.5 8H20M4 16h1.5M10.5 16H20" /><circle cx="16" cy="8" r="2.25" /><circle cx="8" cy="16" r="2.25" />{/if}
</svg>
