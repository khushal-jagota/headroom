<script lang="ts">
  import {headlineTag} from "../lib/pageKit/headlines";
  import type {HolderHeadline} from "../lib/pageKit/contracts";
  let { project, title, settled = false, rail = false, busy = false, onSettle, headline = null, chief = false, onHeadlineFocus, onHeadlineBlur, onHeadline }: {
    project: string | null; title: string; settled?: boolean; rail?: boolean; busy?: boolean;
    onSettle: () => void; headline?: HolderHeadline | null; chief?: boolean; onHeadlineFocus?: (event: FocusEvent) => void; onHeadlineBlur?: (event: FocusEvent) => void; onHeadline?: () => void;
  } = $props();
  let tag = $derived(headlineTag(headline));
</script>
<div class="manager-eyebrow" class:rail class:chief class:has-headline={Boolean(tag)}>
  <span>{chief ? "All projects" : project ?? ""}</span>
  {#if tag}<button type="button" class="headline-tag" data-headline-status={tag.status} aria-label={`Headline: ${tag.label}`} onclick={(event)=>{event.stopPropagation();onHeadline?.();}} onfocus={onHeadlineFocus} onblur={onHeadlineBlur}>{tag.label}</button>{/if}
  {#if !chief}
  <button type="button" class="settle" disabled={busy} aria-label={`${settled ? "Reopen" : "Settle"} ${title}`} onclick={(event) => { event.stopPropagation(); onSettle(); }}>
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
    {settled ? "Reopen" : "Settle"}
  </button>{/if}
</div>
<style>
  /* The project, in the rail's label voice, over the name it belongs to. */
  .manager-eyebrow { position:relative; display:flex; align-items:center; gap:var(--space-2); min-height:16px; font-size:var(--rail-label-size); font-weight:var(--rail-label-weight); line-height:16px; color:var(--rail-tone-label); font-variant-numeric:tabular-nums; }
  .headline-tag ~ .settle { margin-left:var(--space-2); }
  .settle { margin-left:auto; display:inline-flex; align-items:center; gap:5px; color:var(--rail-tone-label); white-space:nowrap; background:none; border:0; font:inherit; cursor:pointer; padding:0; transition:opacity var(--motion-fast) var(--motion-ease), color var(--motion-fast) var(--motion-ease); }
  .settle svg { width:12px; height:12px; flex:none; }
  .rail { line-height:16px; }
  .rail > span { min-width:0; overflow-wrap:anywhere; }
  .rail.has-headline > span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .rail.has-headline { --settle-space:60px; display:grid; grid-template-columns:minmax(0,1fr) auto; }
  .rail.has-headline > span { transition:margin-right var(--motion-fast) var(--motion-ease); }
  .rail.has-headline .headline-tag { margin-left:0; }
  :global(.manager-card .identity:hover) .rail.has-headline:not(.chief) > span, :global(.manager-card .identity:focus-within) .rail.has-headline:not(.chief) > span { margin-right:var(--settle-space); }
  :global(.manager-card .identity:hover) .rail.has-headline:not(.chief) .headline-tag, :global(.manager-card .identity:focus-within) .rail.has-headline:not(.chief) .headline-tag { transform:translateX(calc(-1 * var(--settle-space))); }
  .rail.has-headline.chief > span { flex:1; }
  .rail .settle { flex-shrink:0; opacity:0; pointer-events:none; }
  .rail.has-headline .settle { position:absolute; right:0; }
  .rail .settle:focus-visible, :global(.manager-card .identity:hover) .settle, :global(.manager-card .identity:focus-within) .settle { opacity:1; pointer-events:auto; }
  .headline-tag { margin-left:auto; flex:none; white-space:nowrap; border:0; padding:0; background:none; font:inherit; font-variant-numeric:tabular-nums; cursor:pointer; }
  .headline-tag[data-headline-status=bad]{color:var(--accent-error)}.headline-tag[data-headline-status=attention]{color:var(--accent-attention)}.headline-tag[data-headline-status=good]{color:var(--accent-done)}
  .headline-tag:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:var(--focus-offset); border-radius:var(--radius-sm); }
  @media(any-pointer:coarse){
    .rail .settle { opacity:1; pointer-events:auto; }
    .rail.has-headline:not(.chief) > span { margin-right:var(--settle-space); }
    .rail.has-headline:not(.chief) .headline-tag { transform:translateX(calc(-1 * var(--settle-space))); }
  }
  @media(prefers-reduced-motion:reduce){.headline-tag,.settle,.rail.has-headline > span{transition:none}}
  :global(.manager-card .identity:hover) .settle, :global(.manager-card .identity:focus-within) .settle, .settle:focus-visible { opacity:1; pointer-events:auto; }
  .settle:hover { color:var(--rail-tone-bright); }
  .settle:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:2px; border-radius:var(--radius-sm); }
</style>
