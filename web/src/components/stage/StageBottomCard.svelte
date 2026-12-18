<script lang="ts">
  /** The sidebar's bottom bar: the places outside the list, as two cards side by side. The Review
   *  card is the link to Review and reads as the Review page's own sentence: how many wait, "to
   *  review", and its icon, or "All clear". Settled, Usage and Settings are icons in the card
   *  beside it. Each opens upward in one card above both, to the height of its own content, with
   *  one motion; one is open at a time, and the same icon closes it. The Settings section links
   *  open their pages. From a Settings page, closing the list returns to the previous page. */
  import type { Snippet } from "svelte";
  import DestinationIcon from "../DestinationIcon.svelte";
  import UsageCard from "../usage/UsageCard.svelte";
  import SettingsSectionList from "../settings/SettingsSectionList.svelte";
  import type { SettingsSection } from "../../lib/settings/address";
  import { returnPlace } from "../../lib/settings/returnPlace";
  import { stageSidebar, toggleStageSidebar, type StageDrawer } from "../../lib/stage/frame.svelte";
  import { registerEscapeCloser, registerShortcut } from "../../lib/keyboard/layer.svelte";
  import { shortcutAttributes } from "../../lib/keyboard/shortcuts";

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

  // The words ("to review", or "All clear") stay while the card has room for them beside the
  // count and the icon. When they go, the count and the icon come together in the middle of the
  // card. The count's width varies, so the card measures rather than keeping a breakpoint.
  let review = $state<HTMLElement | null>(null);
  let reviewNumber = $state<HTMLElement | null>(null);
  let reviewWords = $state<HTMLElement | null>(null);
  let wordsWidth = $state(0);
  let wordsFit = $state(true);
  const WORDS_GAP = 6, ICON_GAP = 8;
  $effect(() => {
    if (!review || !reviewWords) return;
    const card = review, number = reviewNumber, words = reviewWords;
    const measure = () => {
      const style = getComputedStyle(card);
      const room = card.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const icon = card.querySelector(".stage-review-icon")?.getBoundingClientRect().width ?? 0;
      wordsWidth = words.scrollWidth;
      wordsFit = (number ? number.offsetWidth + WORDS_GAP : 0) + wordsWidth + ICON_GAP + icon <= room;
    };
    const sizes = new ResizeObserver(measure);
    sizes.observe(card);
    if (number) sizes.observe(number);
    measure();
    return () => sizes.disconnect();
  });

  function settingsPressed(): void {
    if (drawer !== "settings") {
      drawer = "settings";
    } else if (settingsSection !== null) {
      window.location.hash = returnPlace();
    } else {
      drawer = null;
    }
  }
</script>

<div class="stage-bottom-card" data-stage-bottom-card data-stage-drawer={drawer ?? undefined}>
  <div class="stage-drawer" style:height={drawer ? `${contentHeight}px` : "0px"} inert={!drawer} aria-hidden={!drawer} data-stage-drawer-box
    ontransitionend={(event) => { if (event.propertyName === "height" && !drawer) shown = null; }}>
    <div class="stage-drawer-content" bind:this={content}><div class="stage-drawer-card stage-card">
      {#if shown === "settled"}
        <div class="stage-drawer-head"><span>Settled</span>{#if settledCount !== null}<small data-settled-count>{settledCount}</small>{/if}</div>
        {@render settled()}
      {:else if shown === "usage"}
        <UsageCard />
      {:else if shown === "settings"}
        <SettingsSectionList section={settingsSection} />
      {/if}
    </div></div>
  </div>
  <div class="stage-bottom-row" data-stage-bottom-row>
    <a href="#/review" class="stage-review stage-card" data-screen="review" onclick={selectReview} aria-current={onReview ? "page" : undefined}
      class:stage-review--together={!wordsFit} bind:this={review} {...shortcutAttributes("review", "Review")}>
      <span class="stage-review-space stage-review-space--lead"></span>
      {#if reviewCount > 0}
        <span class="stage-review-count" data-review-badge bind:this={reviewNumber}>{reviewCount}</span>
        <span class="stage-review-words" class:stage-review-words--gone={!wordsFit} style:--words-width={`${wordsWidth}px`} bind:this={reviewWords}>to review</span>
      {:else}
        <span class="stage-review-words stage-review-clear" class:stage-review-words--gone={!wordsFit} style:--words-width={`${wordsWidth}px`} bind:this={reviewWords}>All clear</span>
      {/if}
      <span class="stage-review-space stage-review-space--mid"></span>
      <span class="stage-review-icon"><DestinationIcon name="review" /></span>
      <span class="stage-review-space stage-review-space--tail"></span>
    </a>
    <div class="stage-places stage-card">
      <button type="button" class="stage-place" aria-label="Settled" title="Settled" aria-expanded={drawer === "settled"} data-stage-place="settled"
        onclick={() => toggle("settled")}><DestinationIcon name="settled" /></button>
      <button type="button" class="stage-place" aria-label="Usage" {...shortcutAttributes("usage")} aria-expanded={drawer === "usage"} data-stage-place="usage"
        onclick={() => toggle("usage")}><DestinationIcon name="usage" /></button>
      <button type="button" class="stage-place" aria-label="Settings" title="Settings" aria-expanded={drawer === "settings"} data-stage-place="settings"
        onclick={settingsPressed}><DestinationIcon name="settings" /></button>
    </div>
  </div>
</div>

<style>
  /* The bar: two cards side by side, each a bubble like a Manager's, the gap from the column's
     sides and foot and from each other. An open drawer is one card above both. With the sidebar
     hidden (BoardRoute) each card does what the top card does: its fill narrows into the sidebar
     button and fades, and what it holds fades out. */
  .stage-bottom-card { position:relative; z-index:4; flex:none; margin:0 var(--stage-gap) var(--stage-gap); }
  .stage-card { position:relative; isolation:isolate; border-radius:var(--stage-radius); }
  .stage-card::before { content:""; position:absolute; inset:0; z-index:-1; border-radius:inherit; background-color:var(--surface-rail); pointer-events:none;
    transition:right var(--spring-frame-duration) var(--spring-frame-easing), background-color var(--motion-fast) var(--motion-ease); }
  :global(.board-workspace-shell--rail-hidden) .stage-card::before { right:calc(100% - var(--stage-chip-width)); background-color:transparent; transition:right var(--spring-frame-duration) var(--spring-frame-easing), background-color var(--motion-slow) var(--motion-ease); }
  .stage-card > * { transition:opacity var(--motion-base) var(--motion-ease) var(--motion-fast); }
  :global(.board-workspace-shell--rail-hidden) .stage-card > * { opacity:0; transition:opacity var(--motion-fast) var(--motion-ease); }
  /* The drawer opens upward from the row: its box takes its card's height and the gap under it,
     and the row stays where it is. */
  .stage-drawer { height:0; overflow:hidden; transition:height var(--spring-frame-duration) var(--spring-frame-easing); }
  .stage-drawer-content { padding-bottom:var(--stage-gap); }
  .stage-drawer-card { padding:6px 6px var(--space-1); }
  .stage-drawer :global(.stage-drawer-head) { display:flex; align-items:center; justify-content:space-between; height:30px; padding:0 9px; font-size:var(--type-small); font-weight:500; color:var(--tone-tertiary); }
  .stage-drawer :global(.stage-drawer-head small) { font-size:inherit; font-weight:var(--weight-small); font-variant-numeric:tabular-nums; }
  .stage-bottom-row { display:flex; gap:var(--stage-gap); height:44px; }
  /* Review: the whole card is the link. It reads "128 to review" with its icon at the right
     edge. When the words no longer fit they go, and the count and the icon come together in the
     middle of the card. Three spacers carry the move: lead, mid and tail. Their grow moves
     between 0.0001 and 1, never 0, so the change eases rather than jumps. */
  .stage-review { flex:1; min-width:0; display:flex; align-items:center; padding:0 13px 0 14px; color:var(--tone-secondary); font-size:var(--type-row); font-weight:500; text-decoration:none; white-space:nowrap; overflow:hidden;
    transition:color var(--motion-fast) var(--motion-ease); }
  .stage-review-space { flex:0.0001 1 0px; min-width:0; transition:flex-grow var(--spring-frame-duration) var(--spring-frame-easing); }
  .stage-review-space--mid { flex-grow:1; }
  .stage-review--together .stage-review-space--lead, .stage-review--together .stage-review-space--tail { flex-grow:1; }
  .stage-review--together .stage-review-space--mid { flex-grow:0.0001; }
  .stage-review-count { flex:none; font-size:var(--type-page-section); font-weight:var(--weight-title); letter-spacing:-0.01em; font-variant-numeric:tabular-nums; color:var(--accent-bright); }
  .stage-review-words { flex:none; display:inline-block; overflow:hidden; max-width:var(--words-width); margin-left:6px; color:var(--tone-secondary); font-weight:var(--weight-small); opacity:1;
    transition:max-width var(--spring-frame-duration) var(--spring-frame-easing), margin var(--spring-frame-duration) var(--spring-frame-easing), opacity var(--motion-base) var(--motion-ease), color var(--motion-fast) var(--motion-ease); }
  .stage-review-words--gone { max-width:0; margin-left:0; opacity:0; }
  .stage-review-clear { margin-left:0; }
  /* The icon sits in this card's own element, so the card's fade reaches it. */
  .stage-review-icon { flex:none; display:block; width:18px; height:18px; margin-left:8px; color:var(--tone-tertiary);
    transition:opacity var(--motion-base) var(--motion-ease) var(--motion-fast), color var(--motion-fast) var(--motion-ease), margin var(--spring-frame-duration) var(--spring-frame-easing); }
  .stage-review-icon :global(svg) { display:block; width:18px; height:18px; }
  /* Nothing waiting and no room for "All clear": the icon alone, in the middle. */
  .stage-review--together .stage-review-clear + .stage-review-space--mid + .stage-review-icon { margin-left:0; }
  /* Showing the sidebar: the count and the icon come back first, the words after them. Hiding:
     the words and the icon fade with everything else the card holds. */
  .stage-card > .stage-review-words { transition:max-width var(--spring-frame-duration) var(--spring-frame-easing), margin var(--spring-frame-duration) var(--spring-frame-easing), opacity var(--motion-base) var(--motion-ease) var(--motion-base), color var(--motion-fast) var(--motion-ease); }
  :global(.board-workspace-shell--rail-hidden) .stage-card > :is(.stage-review-words, .stage-review-icon) { transition:opacity var(--motion-fast) var(--motion-ease); }
  /* The Review page: the card keeps its own fill. Its words, count and icon step up. */
  .stage-review[aria-current="page"], .stage-review[aria-current="page"] .stage-review-words { color:var(--tone-strong); }
  .stage-review[aria-current="page"] .stage-review-count { color:var(--accent-text); }
  .stage-review[aria-current="page"] .stage-review-icon { color:var(--tone-secondary); }
  /* Settled, Usage and Settings: the card hugs its icons. */
  .stage-places { flex:none; display:flex; align-items:center; gap:2px; padding:6px; }
  .stage-place { position:relative; flex:none; display:grid; place-items:center; width:32px; height:32px; padding:0; border:0; border-radius:var(--radius-md); background:transparent; color:var(--tone-secondary); cursor:pointer; transition:background var(--motion-fast) var(--motion-ease), color var(--motion-fast) var(--motion-ease), opacity var(--motion-base) var(--motion-ease) var(--motion-fast); }
  .stage-place :global(svg) { width:18px; height:18px; }
  .stage-place:hover { background:var(--wash-hover); color:var(--tone-strong); }
  .stage-place:is([aria-expanded="true"]) { background:var(--wash-selected); color:var(--tone-strong); }
  /* A deep tile on hover, one colour per place, the glyph in its partner colour (DESIGN.md,
     "Character in the frame"). After the rules above, so it shows on the page you are on too. */
  .stage-review:hover { color:var(--place-tile-review-ink); }
  .stage-review:hover::before { background-color:var(--place-tile-review); }
  .stage-review:hover :is(.stage-review-count, .stage-review-words) { color:var(--place-tile-review-ink); }
  .stage-review:hover .stage-review-icon { color:var(--place-tile-review-glyph); }
  .stage-place[data-stage-place="settled"]:hover { background:var(--place-tile-settled); color:var(--place-tile-settled-glyph); }
  .stage-place[data-stage-place="usage"]:hover { background:var(--place-tile-usage); color:var(--place-tile-usage-glyph); }
  .stage-place[data-stage-place="settings"]:hover { background:var(--place-tile-settings); color:var(--place-tile-settings-glyph); }
  :is(.stage-review, .stage-place):focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:0; }
  @media (prefers-reduced-motion: reduce) { .stage-drawer, .stage-review, .stage-review-words, .stage-review-space, .stage-review-icon, .stage-place, .stage-card::before, .stage-card > *, .stage-card > .stage-review-words, :global(.board-workspace-shell--rail-hidden) .stage-card > :is(.stage-review-words, .stage-review-icon) { transition:none; } }
  /* A phone reaches Review, Usage and Settings from its bottom bar: the bar keeps Settled. */
  @media (max-width: 720px) {
    .stage-review, .stage-place:not([data-stage-place="settled"]) { display:none; }
  }
</style>
