<script lang="ts">
  import { untrack } from "svelte";
  import { autoUpdate, computePosition, flip, offset, shift } from "@floating-ui/dom";
  import { isDesktopWindow } from "../lib/desktopWindow/windowState.svelte";
  import { navigationApplication } from "../lib/navigation/application.svelte";
  import {
    describeLink,
    htmlTitleOf,
    linkHover,
    linkHoverAvailable,
    watchLinkHover,
    LINK_HOVER_DELAY_MS,
    type HoveredLink,
    type LinkDescription,
    type LinkNames
  } from "../lib/linkHover.svelte";

  /** The link pop-up for the whole window. It listens to the Panels page here, for written
   *  links only; the artifact viewer reports the links inside an artifact. A screen without
   *  hover has no pop-up. */
  const navigation = navigationApplication();
  const desktop = isDesktopWindow();

  const names: LinkNames = {
    ticket: (id) => presentation()?.rawTicketsById.get(id)?.value.title ?? null,
    manager: (id) => presentation()?.rawManagersById.get(id)?.value.title ?? null
  };
  function presentation() {
    const effective = navigation?.selectors.effective;
    return effective ? navigation!.presentationFor(effective) : null;
  }

  /** How long after one pop-up closes the next link still shows at once, so a move along a
   *  row of links does not wait again on each. */
  const SWITCH_GRACE_MS = 300;

  let shown = $state<{ link: HoveredLink; description: LinkDescription; title: string | null } | null>(null);
  let panel = $state<HTMLElement | null>(null);
  let lastShownAt = 0;

  $effect(() => {
    const link = linkHover.link;
    // What is on screen now is read, not followed: only a new link starts this again.
    const wasShown = untrack(() => shown !== null);
    if (!link) {
      if (wasShown) lastShownAt = Date.now();
      shown = null;
      return;
    }
    const description = describeLink(link.url, window.location, desktop, names);
    if (!description) {
      shown = null;
      return;
    }
    let cancelled = false;
    function show(): void {
      if (cancelled) return;
      shown = { link: link!, description: description!, title: null };
      if (description!.file) void htmlTitleOf(description!.file).then((title) => {
        if (!cancelled && title && shown?.link === link) shown = { ...shown, title };
      });
    }
    const switching = wasShown || Date.now() - lastShownAt < SWITCH_GRACE_MS;
    const immediate = link.immediate || switching;
    if (immediate) show();
    const timer = immediate ? null : setTimeout(show, LINK_HOVER_DELAY_MS);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  });

  $effect(() => {
    const element = panel;
    const link = shown?.link;
    if (!element || !link) return;
    if (!element.matches(":popover-open")) element.showPopover();
    const reference = { getBoundingClientRect: link.rect };
    const stop = autoUpdate(reference, element, () => {
      void computePosition(reference, element, {
        strategy: "fixed",
        placement: "bottom-start",
        middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })]
      }).then(({ x, y }) => {
        element.style.left = `${x}px`;
        element.style.top = `${y}px`;
      });
    }, { ancestorScroll: false, elementResize: false, layoutShift: false });
    return stop;
  });

  // The Panels page itself. The artifact viewer watches the links inside an artifact.
  $effect(() => {
    if (linkHoverAvailable()) return watchLinkHover(window, "written");
  });
</script>

{#if shown}
  <div class="link-hover" popover="manual" role="tooltip" bind:this={panel} data-link-hover>
    <div class="link-hover-what">{shown.title ?? shown.description.what}</div>
    {#if shown.description.detail}<div class="link-hover-detail">{shown.description.detail}</div>{/if}
    {#if shown.description.address}<div class="link-hover-address">{shown.description.address}</div>{/if}
    {#if shown.description.where}<div class="link-hover-where">{shown.description.where}</div>{/if}
  </div>
{/if}

<style>
  .link-hover {
    position: fixed;
    inset: auto;
    margin: 0;
    max-width: min(360px, calc(100vw - 16px));
    padding: 8px 10px;
    border: 1px solid var(--border-raised);
    border-radius: var(--radius-md);
    background: var(--surface-raised);
    color: var(--text-default);
    box-shadow: 0 6px 20px rgb(0 0 0 / 35%);
    font-size: 12px;
    line-height: 1.4;
    pointer-events: none;
    overflow: hidden;
  }
  .link-hover-what {
    color: var(--text-strong);
    font-weight: 500;
    overflow-wrap: anywhere;
  }
  .link-hover-detail,
  .link-hover-where {
    color: var(--text-muted);
  }
  .link-hover-address {
    color: var(--text-faintest);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .link-hover-where {
    margin-top: 2px;
  }
</style>
