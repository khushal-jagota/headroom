<script lang="ts">
  /** The sidebar's top card: the window's own controls. The window buttons (drawn by macOS in
   *  the desktop app), the sidebar button, and the Focus switch at the right edge. With the
   *  sidebar away the card goes and the sidebar button stays on the page, with the Review count
   *  on its corner. */
  import { TOOLTIP_DELAY_MS } from "../../lib/stage/config";
  import { isDesktopWindow, keyTogglesStageSidebar, stageSidebar, toggleStageSidebar } from "../../lib/stage/frame.svelte";
  import RailFocusSwitch from "../RailFocusSwitch.svelte";

  let { reviewCount, unreachable = false }: { reviewCount: number; unreachable?: boolean } = $props();

  const desktopWindow = isDesktopWindow();
  let tipShown = $state(false);
  let tipTimer: ReturnType<typeof setTimeout> | undefined;
  const sidebarLabel = $derived((stageSidebar.hidden ? "Show sidebar" : "Hide sidebar") + (stageSidebar.hidden && unreachable ? " — cannot reach Panels" : ""));

  function toggle(): void {
    hideTip();
    toggleStageSidebar();
  }

  function onKeydown(event: KeyboardEvent): void {
    if (!keyTogglesStageSidebar(event)) return;
    event.preventDefault();
    toggle();
  }

  function showTipSoon(): void {
    clearTimeout(tipTimer);
    tipTimer = setTimeout(() => { tipShown = true; }, TOOLTIP_DELAY_MS);
  }

  function hideTip(): void {
    clearTimeout(tipTimer);
    tipShown = false;
  }

  $effect(() => () => clearTimeout(tipTimer));
</script>

<svelte:window onkeydown={onKeydown} />

{#if desktopWindow}
  <!-- The window's drag region: the ground's top edge and the top line, under everything, so
       every control drawn over it takes the click instead. -->
  <div class="window-drag-region" aria-hidden="true"></div>
{/if}
<div class="stage-top-card" class:stage-top-card--away={stageSidebar.hidden} data-stage-top-card>
  <button type="button" class="stage-sidebar-button" aria-label={sidebarLabel} aria-expanded={!stageSidebar.hidden} aria-keyshortcuts="Control+Meta+S"
    data-stage-sidebar-button onclick={toggle} onpointerenter={showTipSoon} onpointerleave={hideTip}>
    <!-- The macOS sidebar glyph (sidebar.left) at its native 18x14 size and stroke. -->
    <svg viewBox="0 0 18 14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true"><rect x="0.65" y="0.65" width="16.7" height="12.7" rx="3" /><path d="M6.5 0.9v12.2" /><path d="M2.6 3.6h1.9M2.6 5.8h1.9M2.6 8h1.9" /></svg>
    <span class="stage-offline-dot" class:stage-offline-dot--shown={stageSidebar.hidden && unreachable} aria-hidden="true" data-stage-offline-dot></span>
    {#if reviewCount > 0 && !unreachable}<span class="stage-review-pip" class:stage-review-pip--shown={stageSidebar.hidden} aria-hidden={!stageSidebar.hidden} data-stage-review-pip>{reviewCount}</span>{/if}
  </button>
  <span class="stage-tooltip" class:stage-tooltip--shown={tipShown} aria-hidden="true">{sidebarLabel}<kbd>⌃⌘S</kbd></span>
  <div class="stage-top-card-focus" aria-hidden={stageSidebar.hidden} inert={stageSidebar.hidden}><RailFocusSwitch /></div>
</div>

<style>
  .window-drag-region { position:absolute; z-index:0; top:0; left:0; right:0; height:var(--window-top-row); -webkit-app-region:drag; }
  /* The card: the list's bubbles' colour, the gap from the window's top and left, as wide as the
     list's bubbles. With the sidebar away it narrows to the sidebar button and its fill goes. */
  .stage-top-card { position:absolute; z-index:30; top:var(--stage-gap); left:var(--stage-gap); width:calc(var(--rail-width) - 2 * var(--stage-gap)); height:var(--stage-card-height); border-radius:var(--stage-radius); background:var(--surface-rail); -webkit-app-region:drag;
    transition:width var(--motion-slow) var(--motion-ease), background-color var(--motion-slow) var(--motion-ease); }
  .stage-top-card--away { width:var(--stage-chip-width); background-color:transparent; }
  /* The sidebar button: the glyph alone at rest, a fill under the pointer. Its glyph stands on
     the cards' one text edge, or after the window buttons. */
  .stage-sidebar-button { position:absolute; top:calc((var(--stage-card-height) - var(--window-control-size)) / 2); left:var(--stage-toggle-left); display:grid; place-items:center; width:var(--window-control-size); height:var(--window-control-size); padding:0; border:0; border-radius:var(--radius-md); background:transparent; color:var(--tone-secondary); cursor:pointer; -webkit-app-region:no-drag;
    transition:background var(--motion-fast) var(--motion-ease), color var(--motion-fast) var(--motion-ease); }
  .stage-sidebar-button svg { width:var(--window-control-glyph-width); height:var(--window-control-glyph-height); }
  .stage-sidebar-button:hover { background:var(--surface-hover); color:var(--tone-strong); }
  .stage-sidebar-button:active { background:var(--surface-selected); }
  .stage-sidebar-button:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:0; }
  :global(:root[data-window-inactive]) .stage-sidebar-button:not(:hover) { color:var(--tone-tertiary); }
  .stage-offline-dot { position:absolute; top:var(--space-1); right:calc(var(--space-1) - var(--border-hairline)); width:var(--desktop-status-dot-size); height:var(--desktop-status-dot-size); border-radius:var(--radius-pill); background:var(--accent-error); box-shadow:0 0 0 var(--desktop-status-dot-ring) var(--stage-ground); pointer-events:none; opacity:0; transform:scale(var(--rail-grip-rest-scale)); transition:opacity var(--motion-base) var(--motion-ease), transform var(--motion-base) var(--motion-ease); }
  .stage-offline-dot--shown { opacity:1; transform:none; }
  /* While the sidebar is away, what waits in Review shows on the button's corner, in the
     Review count's colours. */
  .stage-review-pip { position:absolute; top:-2px; right:-3px; min-width:15px; height:15px; padding:0 4px; border-radius:var(--radius-pill); background:linear-gradient(var(--accent-badge), var(--accent-badge)), var(--stage-ground); color:var(--accent-bright); font-size:10px; font-weight:var(--weight-title); line-height:15px; text-align:center; font-variant-numeric:tabular-nums; pointer-events:none;
    opacity:0; transform:scale(0.6); transition:opacity var(--motion-base) var(--motion-ease), transform var(--motion-base) var(--motion-ease); }
  .stage-review-pip--shown { opacity:1; transform:none; }
  /* The button's name after a pause, under it, as macOS shows one. */
  .stage-tooltip { position:absolute; z-index:1; top:calc(100% + 2px); left:var(--stage-toggle-left); padding:3px var(--space-2); border-radius:6px; background:var(--surface-raised); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); color:var(--tone-primary); font-size:var(--type-small); white-space:nowrap; pointer-events:none; opacity:0; transition:opacity var(--motion-base); }
  .stage-tooltip--shown { opacity:1; }
  .stage-tooltip kbd { margin-left:6px; color:var(--tone-tertiary); font:inherit; }
  /* The Focus switch at the card's right edge, 6px in. It names its setting on hover, to its
     left. It leaves with the card. */
  .stage-top-card-focus { position:absolute; top:calc((var(--stage-card-height) - 32px) / 2); right:6px; -webkit-app-region:no-drag; transition:opacity var(--motion-base) var(--motion-ease), visibility 0s; }
  .stage-top-card--away .stage-top-card-focus { opacity:0; visibility:hidden; transition:opacity var(--motion-base) var(--motion-ease), visibility 0s linear var(--motion-base); }
  .stage-top-card-focus :global(.focus-switch) { margin:0; }
  .stage-top-card-focus :global(.focus-switch .utility-label) { bottom:auto; top:0; left:auto; right:calc(100% + 6px); padding:0; background:none; box-shadow:none; line-height:32px; color:var(--tone-secondary); font-size:var(--type-small); }
  .stage-top-card-focus :global(.focus-switch-key) { display:none; }
  @media (prefers-reduced-motion: reduce) { .stage-top-card, .stage-review-pip, .stage-tooltip, .stage-sidebar-button, .stage-offline-dot, .stage-top-card-focus { transition:none; } }
  /* A phone has its own bottom bar and no sidebar to hide. */
  @media (max-width: 720px) { .stage-top-card { display:none; } }
</style>
