<script lang="ts">
  import type { Snippet } from "svelte";

  /* One flat Settings row: label and description on the left, the control on the right.
     A row with `href` is a link row with a chevron. `rowId` names the row for a test. */
  let { label, tag, description, control, lead, after, error = null, href, rowId }: {
    label: string;
    tag?: string;
    description?: string | Snippet;
    control?: Snippet;
    lead?: Snippet;
    after?: Snippet;
    error?: string | null;
    href?: string;
    rowId?: string;
  } = $props();
</script>

{#snippet body()}
  {@render lead?.()}
  <div class="settings-row-label">
    <div class="settings-row-title">{label}{#if tag}<span class="settings-row-tag">{tag}</span>{/if}</div>
    {#if typeof description === "string"}<div class="settings-row-description">{description}</div>
    {:else if description}<div class="settings-row-description">{@render description()}</div>{/if}
  </div>
  {@render control?.()}
  {#if href}<svg class="settings-row-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 3.5 4.5 4.5L6 12.5" /></svg>{/if}
{/snippet}

<div class="settings-item" data-settings-row={rowId}>
  {#if href}
    <a class="settings-row settings-row--link" {href}>{@render body()}</a>
  {:else}
    <div class="settings-row">{@render body()}</div>
  {/if}
  {#if error}<div class="settings-row-error" role="alert">{error}</div>{/if}
  {@render after?.()}
</div>

<style>
  .settings-row { position:relative; display:flex; align-items:center; gap:var(--space-4); min-height:52px; padding:var(--space-3) 0; color:inherit; text-decoration:none; }
  .settings-row--link { cursor:pointer; }
  .settings-row--link::before { content:""; position:absolute; inset:2px 0; border-radius:var(--radius-md); background:transparent; transition:background var(--motion-fast) var(--motion-ease); pointer-events:none; }
  .settings-row--link:hover::before { background:color-mix(in srgb, var(--action-color) 12%, transparent); }
  .settings-row--link:focus-visible { outline:0; }
  .settings-row--link:focus-visible::before { outline:var(--focus-width) solid var(--focus-ring); }
  .settings-row-label { flex:1; min-width:0; }
  .settings-row-title { display:flex; align-items:baseline; gap:var(--space-2); font-size:var(--type-body); color:var(--tone-primary); }
  .settings-row-tag { color:var(--tone-tertiary); font-size:var(--type-small); font-weight:var(--weight-small); }
  .settings-row-description { margin-top:2px; font-size:var(--type-small); line-height:1.45; color:var(--tone-tertiary); }
  .settings-row-chevron { flex:none; width:14px; height:14px; color:var(--tone-faint); }
  .settings-row--link:hover .settings-row-chevron { color:var(--tone-secondary); }
  .settings-row-error { padding:0 0 var(--space-3); font-size:var(--type-small); color:var(--accent-error); }
  .settings-row-error::before { content:"● "; font-size:8px; vertical-align:2px; }
  @media (max-width: 720px) {
    .settings-row { flex-wrap:wrap; row-gap:var(--space-2); }
    .settings-row-label { flex-basis:60%; }
    .settings-row--link { display:grid; grid-template-columns:minmax(0, 1fr) auto; gap:2px var(--space-3); }
    .settings-row--link .settings-row-label { display:flex; flex-wrap:wrap; align-items:baseline; gap:var(--space-2); }
    .settings-row--link .settings-row-title { font-weight:var(--weight-title); }
    .settings-row--link .settings-row-chevron { grid-area:1 / 2 / 3; }
    .settings-row--link :global(:is(.agent-settings-value, .worker-settings-value)) { white-space:normal; overflow-wrap:anywhere; }
  }
  @media (prefers-reduced-motion: reduce) { .settings-row--link::before { transition:none; } }
</style>
