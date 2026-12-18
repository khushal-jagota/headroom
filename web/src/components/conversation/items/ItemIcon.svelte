<script lang="ts" module>
  /** The conversation items' icon set (the design's 16 px symbols). */
  export type ItemIconName =
    | "read" | "search" | "exec" | "edit" | "agent" | "ticket" | "background" | "shield"
    | "shield-x" | "question" | "key" | "command" | "info" | "panels" | "message" | "model"
    | "compact" | "check" | "send-back" | "clock" | "stop" | "copy" | "dots" | "eye" | "chevron";
  /** A tool's own glyph, drawn on the 24 px grid the tool presentation uses. */
  export interface ToolGlyph { paths: readonly string[] }
</script>

<script lang="ts">
  let { name, glyph = null, size = 16 }: { name?: ItemIconName; glyph?: ToolGlyph | null; size?: number } = $props();
</script>

{#if glyph}
  <svg class="cv-item-icon cv-item-icon--glyph" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    {#each glyph.paths as path (path)}<path d={path} />{/each}
  </svg>
{:else}
  <svg class="cv-item-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
    {#if name === "read"}<path d="M4 2.5h5l3 3v8H4z M9 2.5v3h3" stroke-linejoin="round" />
    {:else if name === "search"}<circle cx="7" cy="7" r="4" /><path d="m10 10 3 3" stroke-linecap="round" />
    {:else if name === "exec"}<path d="m3 4.5 3.5 3.5L3 11.5M8 12h5" stroke-linecap="round" stroke-linejoin="round" />
    {:else if name === "edit"}<path d="M3 13l.6-2.6L10.5 3.5l2 2-6.9 6.9z" stroke-linejoin="round" />
    {:else if name === "agent"}<circle cx="8" cy="6" r="2.5" /><path d="M3.5 13.5c.8-2.2 2.5-3.3 4.5-3.3s3.7 1.1 4.5 3.3" stroke-linecap="round" />
    {:else if name === "ticket"}<rect x="2.5" y="3.5" width="11" height="9" rx="2" /><path d="M5.5 7h5M5.5 9.5h3" stroke-linecap="round" />
    {:else if name === "background"}<path d="M8 2.5 13.5 5.5 8 8.5 2.5 5.5z" stroke-width="1.4" stroke-linejoin="round" /><path d="m2.5 8.3 5.5 3 5.5-3M2.5 11 8 14l5.5-3" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
    {:else if name === "shield"}<path d="M8 2 13 4v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4z" stroke-linejoin="round" /><path d="m5.8 8 1.6 1.6L10.4 6.6" stroke-linecap="round" stroke-linejoin="round" />
    {:else if name === "shield-x"}<path d="M8 2 13 4v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4z" stroke-linejoin="round" /><path d="m6.3 6.3 3.4 3.4m0-3.4-3.4 3.4" stroke-linecap="round" />
    {:else if name === "question"}<circle cx="8" cy="8" r="5.5" /><path d="M6.4 6.4a1.7 1.7 0 1 1 2.4 1.5c-.5.3-.8.6-.8 1.2" stroke-width="1.4" stroke-linecap="round" /><circle cx="8" cy="11" r=".8" fill="currentColor" stroke="none" />
    {:else if name === "key"}<circle cx="5.5" cy="10.5" r="2.8" /><path d="m7.5 8.5 5-5M11 5l1.5 1.5" stroke-linecap="round" />
    {:else if name === "command"}<rect x="2.5" y="2.5" width="11" height="11" rx="2.5" /><path d="M9.5 5 6.5 11" stroke-linecap="round" />
    {:else if name === "info"}<circle cx="8" cy="8" r="5.5" /><path d="M8 7.3v3.4" stroke-linecap="round" /><circle cx="8" cy="5.2" r=".85" fill="currentColor" stroke="none" />
    {:else if name === "panels"}<rect x="2.5" y="3" width="4.5" height="10" rx="1.5" /><rect x="9" y="3" width="4.5" height="10" rx="1.5" />
    {:else if name === "message"}<path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5a1.5 1.5 0 0 1-1.5 1.5H7l-3 2.5V11h.5" stroke-linejoin="round" /><path d="M3 4.5V11" />
    {:else if name === "model"}<rect x="4" y="4" width="8" height="8" rx="2" /><path d="M6.5 2v2M9.5 2v2M6.5 12v2M9.5 12v2M2 6.5h2M2 9.5h2M12 6.5h2M12 9.5h2" stroke-width="1.3" stroke-linecap="round" />
    {:else if name === "compact"}<path d="M8 2v4M6 4.5 8 6.5l2-2M8 14v-4M6 11.5 8 9.5l2 2M3 8h10" stroke-linecap="round" stroke-linejoin="round" />
    {:else if name === "check"}<path d="m3.5 8.5 3 3 6-7" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
    {:else if name === "send-back"}<path d="M6 4 3 7l3 3" stroke-linecap="round" stroke-linejoin="round" /><path d="M3.5 7H10a3 3 0 0 1 0 6H8" stroke-linecap="round" />
    {:else if name === "clock"}<circle cx="8" cy="8" r="5.5" /><path d="M8 5v3.2l2 1.3" stroke-linecap="round" stroke-linejoin="round" />
    {:else if name === "stop"}<circle cx="8" cy="8" r="5.5" /><rect x="6" y="6" width="4" height="4" rx=".8" fill="currentColor" stroke="none" />
    {:else if name === "copy"}<rect x="5.5" y="5.5" width="8" height="8" rx="1.5" stroke-width="1.4" /><path d="M10.5 3.5v-.5a1 1 0 0 0-1-1H3.5a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h.5" stroke-width="1.4" />
    {:else if name === "dots"}<circle cx="3.5" cy="8" r="1.2" fill="currentColor" stroke="none" /><circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none" /><circle cx="12.5" cy="8" r="1.2" fill="currentColor" stroke="none" />
    {:else if name === "eye"}<path d="M1.8 8S4 3.8 8 3.8 14.2 8 14.2 8 12 12.2 8 12.2 1.8 8 1.8 8Z" stroke-width="1.4" stroke-linejoin="round" /><circle cx="8" cy="8" r="2" stroke-width="1.4" />
    {:else if name === "chevron"}<path d="M6.5 4.5 10 8l-3.5 3.5" stroke-linecap="round" stroke-linejoin="round" />
    {/if}
  </svg>
{/if}

<style>
  .cv-item-icon { display: block; flex: none; fill: none; stroke: currentColor; stroke-width: 1.5; }
  .cv-item-icon--glyph { stroke-linecap: round; stroke-linejoin: round; }
</style>
