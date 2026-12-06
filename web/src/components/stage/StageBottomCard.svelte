<script lang="ts">
  /** The sidebar's bottom card: the places outside the list. Review is a named button with its
   *  count, tinted while items wait; it is the card's only word. Settled, Usage and Settings are
   *  icons beside it. Each opens upward in the card, to the height of its own content, with one
   *  motion; one is open at a time, and the same icon closes it. Settings also shows the
   *  Settings page, and its icon closes the list and returns to the page the owner came from. */
  import type { Snippet } from "svelte";
  import DestinationIcon from "../DestinationIcon.svelte";
  import UsageCard from "../usage/UsageCard.svelte";
  import SettingsSectionList from "../settings/SettingsSectionList.svelte";
  import { settingsHref, type SettingsSection } from "../../lib/settings/address";
  import { returnPlace } from "../../lib/settings/returnPlace";
  import { stageSidebar, toggleStageSidebar, type StageDrawer } from "../../lib/stage/frame.svelte";
  import { registerEscapeCloser, registerShortcut } from "../../lib/keyboard/layer.svelte";
  import { shortcutAttributes } from "../../lib/keyboard/shortcuts";
  import KeyCaps from "../keyboard/KeyCaps.svelte";

  let { place, reviewCount, onReview, selectReview, settingsSection, settledCount, settled, drawer = $bindable(null) }: {
    /** The address on screen. A new one closes Settled and Usage. */
    place: string;
    reviewCount: number;
    /** Whether Review is the page on screen. */
    onReview: boolean;
    selectReview: (event: MouseEvent) => void;
    /** The Settings section on screen, or null away from Settings. */
    settingsSection: SettingsSection | null;
    /** Null until the workspace has loaded. */
    settledCount: number | null;
    settled: Snippet;
    drawer?: StageDrawer | null;
  } = $props();

  // Settings opens with its list; any other move closes what was open.
  $effect(() => {
    void place;
    drawer = settingsSection !== null ? "settings" : null;
  });

  // What the drawer shows: the open one, or the one closing, so it closes with its content.
  let shown = $state<StageDrawer | null>(null);
  $effect(() => { if (drawer) shown = drawer; });
  let content = $state<HTMLElement | null>(null);
  let contentHeight = $state(0);
  $effect(() => {
    if (!content) return;
    const observed = content;
    const measure = () => { contentHeight = observed.offsetHeight; };
    const sizes = new ResizeObserver(measure);
    sizes.observe(observed);
    measure();
    return () => sizes.disconnect();
  });

  // Closing one on a Settings page brings the Settings list back.
  function toggle(kind: "settled" | "usage"): void {
    drawer = drawer === kind ? (settingsSection !== null ? "settings" : null) : kind;
  }

  // ⌘U opens and closes Usage, and shows the sidebar if it is hidden. Esc closes Settled or
  // Usage; the Settings list stays while its page is on screen.
  $effect(() => {
    const stops = [
      registerShortcut({ id: "usage", run: () => {
        if (stageSidebar.hidden) toggleStageSidebar();
        toggle("usage");
      } }),
      registerEscapeCloser(() => {
        if (drawer !== "settled" && drawer !== "usage") return false;
        toggle(drawer);
        return true;
      }),
    ];
    return () => { for (const stop of stops) stop(); };
  });

  function settingsPressed(event: MouseEvent): void {
    // On a Settings page with another drawer open, the icon brings the list back.
    if (settingsSection !== null && drawer !== "settings") {
      event.preventDefault();
      drawer = "settings";
    }
  }
</script>

<div class="stage-bottom-card" data-stage-bottom-card data-stage-drawer={drawer ?? undefined}>
  <div class="stage-drawer" style:height={drawer ? `${contentHeight}px` : "0px"} inert={!drawer} aria-hidden={!drawer} data-stage-drawer-box
    ontransitionend={(event) => { if (event.propertyName === "height" && !drawer) shown = null; }}>
    <div class="stage-drawer-content" bind:this={content}>
      {#if shown === "settled"}
        <div class="stage-drawer-head"><span>Settled</span>{#if settledCount !== null}<small data-settled-count>{settledCount}</small>{/if}</div>
        {@render settled()}
      {:else if shown === "usage"}
        <UsageCard />
      {:else if shown === "settings"}
        <SettingsSectionList section={settingsSection} />
      {/if}
    </div>
  </div>
  <div class="stage-bottom-row" data-stage-bottom-row>
    <a href="#/review" class="stage-review" class:stage-review--waiting={reviewCount > 0} data-screen="review" onclick={selectReview} aria-current={onReview ? "page" : undefined}
      aria-keyshortcuts={shortcutAttributes("review")["aria-keyshortcuts"]}>
      <DestinationIcon name="review" /><span>Review</span>
      {#if reviewCount > 0}<span class="stage-review-count" data-review-badge>{reviewCount}</span>{/if}
      <!-- The place carries its key, faint, after the count. -->
      <span class="stage-review-key" aria-hidden="true"><KeyCaps id="review" faint /></span>
    </a>
    <button type="button" class="stage-place" aria-label="Settled" title="Settled" aria-expanded={drawer === "settled"} data-stage-place="settled"
      onclick={() => toggle("settled")}><DestinationIcon name="settled" /></button>
    <button type="button" class="stage-place" aria-label="Usage" {...shortcutAttributes("usage")} aria-expanded={drawer === "usage"} data-stage-place="usage"
      onclick={() => toggle("usage")}><DestinationIcon name="usage" /></button>
    <a class="stage-place" href={drawer === "settings" ? returnPlace() : settingsHref(null)} aria-label="Settings" {...shortcutAttributes("settings")} aria-expanded={drawer === "settings"}
      aria-current={settingsSection !== null ? "page" : undefined} data-screen="settings" data-stage-place="settings"
      onclick={settingsPressed}><DestinationIcon name="settings" /></a>
  </div>
</div>

<style>
  /* The card: a bubble like a Manager's, as wide as them, the gap from the column's sides and
     foot. Its fills sit 6px inside it. With the sidebar hidden (BoardRoute) it does what the top
     card does: its fill narrows into the sidebar button and fades, and what it holds fades out. */
  .stage-bottom-card { position:relative; z-index:4; flex:none; margin:0 var(--stage-gap) var(--stage-gap); padding:6px; border-radius:var(--stage-radius); }
  .stage-bottom-card::before { content:""; position:absolute; inset:0; z-index:-1; border-radius:inherit; background-color:var(--surface-rail); pointer-events:none;
    transition:right var(--motion-slow) var(--motion-ease), background-color var(--motion-slow) var(--motion-ease); }
  :global(.board-workspace-shell--rail-hidden) .stage-bottom-card::before { right:calc(100% - var(--stage-chip-width)); background-color:transparent; }
  .stage-bottom-card > * { transition:opacity var(--motion-base) var(--motion-ease) var(--motion-fast); }
  :global(.board-workspace-shell--rail-hidden) .stage-bottom-card > * { opacity:0; transition:opacity var(--motion-fast) var(--motion-ease); }
  /* The drawer opens upward from the row: its box takes its content's height, and the row
     stays where it is. */
  .stage-drawer { height:0; overflow:hidden; transition:height var(--motion-slow) var(--motion-ease); }
  .stage-drawer-content { padding-bottom:var(--space-1); }
  .stage-drawer :global(.stage-drawer-head) { display:flex; align-items:center; justify-content:space-between; height:30px; padding:0 9px; font-size:var(--type-small); font-weight:500; color:var(--tone-tertiary); }
  .stage-drawer :global(.stage-drawer-head small) { font-size:inherit; font-weight:var(--weight-small); font-variant-numeric:tabular-nums; }
  .stage-bottom-row { display:flex; align-items:center; gap:2px; height:32px; }
  /* Review: the card's one word, with its count. While items wait it takes the accent's tint. */
  .stage-review { flex:1; min-width:0; display:flex; align-items:center; gap:9px; height:32px; padding:0 8px 0 7px; border-radius:var(--radius-md); color:var(--tone-secondary); font-size:var(--type-row); font-weight:500; text-decoration:none; white-space:nowrap; transition:background var(--motion-fast) var(--motion-ease), color var(--motion-fast) var(--motion-ease); }
  .stage-review :global(svg) { width:18px; height:18px; flex:none; }
  .stage-review:hover { background:var(--wash-hover); color:var(--tone-strong); }
  .stage-review[aria-current="page"] { background:var(--wash-selected); color:var(--tone-strong); }
  .stage-review--waiting { color:var(--tone-strong); background:color-mix(in srgb, var(--accent-bright) 13%, transparent); }
  .stage-review--waiting:hover { background:color-mix(in srgb, var(--accent-bright) 20%, transparent); }
  .stage-review-count { margin-left:auto; min-width:18px; height:18px; padding:0 6px; border-radius:var(--radius-pill); background:var(--accent-badge); color:var(--accent-bright); font-size:var(--type-small); font-weight:600; line-height:18px; text-align:center; font-variant-numeric:tabular-nums; }
  /* The key goes where the row has room for it. Where it has none (a wide count, or Ctrl+I in
     place of ⌘I), it wraps to a second line that the place's own height hides. */
  .stage-review { flex-wrap:wrap; align-content:flex-start; row-gap:32px; padding-block:6px; overflow:hidden; }
  .stage-review-key { display:flex; margin-left:auto; }
  .stage-review-count + .stage-review-key { margin-left:var(--space-2); }
  .stage-review--waiting .stage-review-count { background:var(--accent-bright); color:var(--surface-ink); }
  .stage-place { position:relative; flex:none; display:grid; place-items:center; width:32px; height:32px; padding:0; border:0; border-radius:var(--radius-md); background:transparent; color:var(--tone-secondary); cursor:pointer; transition:background var(--motion-fast) var(--motion-ease), color var(--motion-fast) var(--motion-ease); }
  .stage-place :global(svg) { width:18px; height:18px; }
  .stage-place:hover { background:var(--wash-hover); color:var(--tone-strong); }
  .stage-place:is([aria-expanded="true"]) { background:var(--wash-selected); color:var(--tone-strong); }
  :is(.stage-review, .stage-place):focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:0; }
  @media (prefers-reduced-motion: reduce) { .stage-drawer, .stage-review, .stage-place, .stage-bottom-card::before, .stage-bottom-card > * { transition:none; } }
  /* A phone reaches Review, Usage and Settings from its bottom bar: the card keeps Settled. */
  @media (max-width: 720px) {
    .stage-review, .stage-place:not([data-stage-place="settled"]) { display:none; }
  }
</style>
