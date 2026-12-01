<script lang="ts">
  import type { Snippet } from "svelte";
  import { artifactForPressOnThePage, type RegisterManagedArtifactFrame } from "../lib/managedArtifactPress";
  import { resolvePreview, type ManagedFileTarget } from "../lib/filePreview";
  import { isDesktopWindow } from "../lib/desktopWindow/windowState.svelte";
  import {
    artifactViewerOpened,
    frameBack,
    frameForward,
    framePageLabel,
    isEditableTarget,
    viewerKeyAction,
    watchArtifactFrame,
    EMPTY_FRAME_STATE,
    type FrameState
  } from "../lib/artifactViewer.svelte";
  import ManagedHtmlDocument from "./ManagedHtmlDocument.svelte";
  import FileDocument from "./FileDocument.svelte";

  /** The artifact viewer: the artifact over the page it was opened from, with the controls of
   *  a small browser in its bar. */
  let {
    target,
    reloadSignal = 0,
    registerArtifactFrame,
    element = $bindable(),
    history,
    onRefresh,
    onClose,
    bar
  }: {
    target: ManagedFileTarget;
    reloadSignal?: number;
    registerArtifactFrame?: RegisterManagedArtifactFrame;
    element?: HTMLElement | null;
    /** The artifacts the viewer moved through, when a link inside one opened another. */
    history?: { canGoBack: boolean; canGoForward: boolean; back(): void; forward(): void };
    onRefresh: () => void;
    onClose: () => void;
    /** The controls of what held the link, such as a proposal's note and decisions. Given,
     *  they stand under the artifact as its own footer, sized by their content, and the
     *  page's conversation steps aside while the artifact is open. */
    bar?: Snippet;
  } = $props();
  let resolved = $derived(resolvePreview(target));
  const desktop = isDesktopWindow();

  // The open viewer covers the whole window, so the sidebar steps aside while it is here.
  $effect(() => artifactViewerOpened());

  /** The frame of an HTML artifact, and where it is in its own history. */
  let containedHref = $state<string | null>(null);
  let frame = $state<HTMLIFrameElement | null>(null);
  let frameState = $state<FrameState>(EMPTY_FRAME_STATE);
  // A new artifact is a new frame. The host can hand over a new object for the same file.
  $effect(() => {
    resolved.href;
    frameState = EMPTY_FRAME_STATE;
    containedHref = null;
  });

  let canGoBack = $derived(containedHref !== null || frameState.canGoBack || Boolean(history?.canGoBack));
  let canGoForward = $derived(frameState.canGoForward || Boolean(history?.canGoForward));
  let page = $derived(frameState.outside ? "outside page"
    : framePageLabel(new URL(resolved.href, window.location.href), frameState.url));

  function back(): void {
    if (frame && frameState.canGoBack) frameBack(frame, frameState);
    else if (containedHref) containedHref = null;
    else history?.back();
  }
  function forward(): void {
    if (frame && frameState.canGoForward) frameForward(frame);
    else history?.forward();
  }
  /** The page the viewer is on, in a browser: Chrome on desktop, a new tab on the web. A
   *  Panels file goes to the browser at the server's address, as before. The address of a
   *  page of another site is closed to the viewer, so it opens the last page it could read. */
  function openOutside(): void {
    const address = (frameState.url ?? frameState.lastKnownUrl)?.href ?? new URL(resolved.href, window.location.href).href;
    window.open(address, "_blank", "noopener");
  }

  function registerFrame(element: HTMLIFrameElement): () => void {
    const stopShared = registerArtifactFrame?.(element);
    frame = element;
    const stopWatching = watchArtifactFrame(element, {
      desktop,
      changed: (state) => { if (frame === element) frameState = state; },
      link: (action, url) => {
        if (action === "inside") element.contentWindow?.location.assign(url.href);
        else window.open(url.href, "_blank", "noopener");
      },
      key: (action, event) => {
        // Escape and the sidebar key belong to the page under the viewer, which knows whether
        // the conversation is open over it. A key pressed inside the frame never reaches it.
        if (action === "page") window.dispatchEvent(new KeyboardEvent("keydown", {
          key: event.key, code: event.code, repeat: event.repeat, metaKey: event.metaKey, ctrlKey: event.ctrlKey,
          altKey: event.altKey, shiftKey: event.shiftKey, bubbles: true, cancelable: true
        }));
        else if (action === "back") back();
        else forward();
      }
    });
    return () => {
      stopWatching();
      stopShared?.();
      if (frame === element) {
        frame = null;
        frameState = EMPTY_FRAME_STATE;
      }
    };
  }

  function containLinks(element: HTMLElement) {
    element.addEventListener("click", containPress);
    return { destroy: () => element.removeEventListener("click", containPress) };
  }

  // Managed links use the host's normal artifact history. A local address that cannot
  // name a managed target still belongs inside the viewer, including a refused path.
  function containPress(event: MouseEvent): void {
    if (event.defaultPrevented || artifactForPressOnThePage(event)) return;
    const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!anchor || anchor.hasAttribute("download") || anchor.getAttribute("href")?.startsWith("#")) return;
    const url = new URL(anchor.href);
    if (url.origin !== window.location.origin) return;
    event.preventDefault();
    containedHref = url.href;
  }

  /** Command-[ and the other history keys on the Panels page itself. Escape is the page's. */
  function onKeydown(event: KeyboardEvent): void {
    const action = viewerKeyAction(event, isEditableTarget(event.target), desktop);
    if (action !== "back" && action !== "forward") return;
    event.preventDefault();
    if (action === "back") back();
    else forward();
  }
</script>

<svelte:window onkeydown={onKeydown} />

<aside
  class="ticket-artifact"
  data-ticket-artifact
  aria-label={resolved.label}
  tabindex="-1"
  bind:this={element}
  data-artifact-with-bar={bar ? "" : undefined}
>
  <div class="ticket-artifact-bar">
    <div class="ticket-artifact-history">
      <button type="button" class="ticket-artifact-step" aria-label="Back" title="Back" disabled={!canGoBack}
        data-ticket-artifact-back onclick={back}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5" /></svg>
      </button>
      <button type="button" class="ticket-artifact-step" aria-label="Forward" title="Forward" disabled={!canGoForward}
        data-ticket-artifact-forward onclick={forward}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3.5 4.5 4.5L6 12.5" /></svg>
      </button>
    </div>
    <span class="ticket-artifact-name" data-ticket-artifact-page>
      <span class="ticket-artifact-opened">{resolved.label}</span>{#if page}<span class="ticket-artifact-separator" aria-hidden="true">{" › "}</span><span class="ticket-artifact-page">{page}</span>{/if}
    </span>
    <div class="ticket-artifact-actions">
      {#if resolved.kind === "html"}
        <button type="button" class="ticket-artifact-action" data-ticket-artifact-refresh onclick={onRefresh}>Refresh</button>
      {/if}
      <button type="button" class="ticket-artifact-action" data-ticket-artifact-outside onclick={openOutside}>Open outside</button>
      <button type="button" class="ticket-artifact-action" data-ticket-artifact-close onclick={onClose}>Close</button>
    </div>
  </div>
  <div class="ticket-artifact-body">
    <div class="ticket-artifact-slot" use:containLinks>
      {#if containedHref}
        <ManagedHtmlDocument href={containedHref} label="Linked page" full registerArtifactFrame={registerFrame} />
      {:else}
      <FileDocument retainWhileSelected {target} {reloadSignal} registerArtifactFrame={registerFrame} />
      {/if}
    </div>
  </div>
  {#if bar}
    <div class="ticket-artifact-footer" data-artifact-bar>
      <div class="ticket-artifact-footer-column">{@render bar()}</div>
    </div>
  {/if}
</aside>
