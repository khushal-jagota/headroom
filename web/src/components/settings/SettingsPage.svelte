<script lang="ts">
  import type { Snippet } from "svelte";
  import PageLine from "../pageHeader/PageLine.svelte";

  /* The frame of every Settings page: the top line ("Settings", or "Settings · Agents" on a
     detail page, and the page's line actions), the title row with the page's own action, the
     line under the title, then the page. A phone shows a back button instead of the place. */
  let { title, parent, actions, lineControls, sub, children }: {
    title: string;
    /** The list page a detail page belongs to. */
    parent?: { label: string; href: string };
    actions?: Snippet;
    /** Actions of the whole page, on the top line's right. */
    lineControls?: Snippet;
    /** The line under the title, such as Usage's tabs. */
    sub?: Snippet;
    children: Snippet;
  } = $props();
  let back = $derived(parent ?? { label: "Settings", href: "#/settings" });
</script>

<div class="settings-page" data-settings-page>
  <a class="button button--ghost settings-page-back" href={back.href}>
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5" /></svg>{back.label}
  </a>
  <div class="settings-page-line"><PageLine facts={parent ? ["Settings", parent.label] : ["Settings"]} controls={lineControls} foldControls /></div>
  <div class="settings-page-head">
    <div class="settings-page-title-row">
      <h1 data-page-title>{title}</h1>
      {#if actions}<div class="settings-page-actions">{@render actions()}</div>{/if}
    </div>
    {#if sub}<div class="settings-page-sub">{@render sub()}</div>{/if}
  </div>
  {@render children()}
</div>

<style>
  .settings-page { max-width:var(--page-measure); margin:0 auto; padding:var(--page-top) 0 var(--space-page-tail); animation:settings-page-in var(--motion-base) var(--motion-ease); }
  @keyframes settings-page-in { from { opacity:0; transform:translateY(var(--space-1)); } to { opacity:1; transform:none; } }
  /* In the wide layout the title is the page's first line, at the Stage's title position. */
  .settings-page-title-row { display:flex; align-items:center; justify-content:space-between; gap:var(--space-4); margin-top:0; }
  .settings-page-title-row h1 { margin:0; min-width:0; font-family:var(--font-display); font-size:var(--type-page-title); font-weight:var(--weight-page-title); letter-spacing:var(--tracking-page-title); line-height:1.25; color:var(--tone-strong); }
  .settings-page-head { margin-bottom:var(--page-block-gap); }
  .settings-page-sub { margin-top:var(--page-sub-gap); }
  /* The head holds its height and the body starts under it, as on every page. */
  @media (min-width: 721px) {
    .settings-page-head { min-height:var(--page-head-height); margin-bottom:var(--page-body-gap); }
    .settings-page :global(.settings-section--first) { margin-top:0; }
  }
  .settings-page-actions { display:flex; align-items:center; gap:var(--space-2); }
  .settings-page-back { display:none; }
  .settings-page-back svg { width:var(--button-icon); height:var(--button-icon); }
  @media (max-width: 720px) {
    .settings-page-line :global(.page-line-place) { display:none; }
    .settings-page-back { display:inline-flex; margin-left:calc(-1 * var(--button-pad-x)); }
    .settings-page-title-row { margin-top:var(--space-3); flex-wrap:wrap; }
  }
  @media (prefers-reduced-motion: reduce) { .settings-page { animation:none; } }
</style>
