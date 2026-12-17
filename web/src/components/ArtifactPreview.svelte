<script lang="ts">
  import type { Snippet } from "svelte";
  import { artifactForPressOnThePage, type RegisterManagedArtifactFrame } from "../lib/managedArtifactPress";
  import { resolvePreview, type ViewerTarget } from "../lib/filePreview";
  import { appPreview, panelsOrigin } from "../lib/appPreview";
  import { connectDesktopPreview } from "../lib/desktopPreview";
  import { isDesktopWindow, toggleStageSidebar, wideLayout } from "../lib/stage/frame.svelte";
  import { untrack } from "svelte";
  import {
    viewerFades,
    watchFileReady,
    VIEWER_OPEN_WAIT_MS,
    VIEWER_SWITCH_WAIT_MS,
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
    bar,
    revealed = true,
    onReveal
  }: {
    target: ViewerTarget;
    reloadSignal?: number;
    registerArtifactFrame?: RegisterManagedArtifactFrame;
    element?: HTMLElement | null;
    /** The artifacts the viewer moved through, when a link inside one opened another. */
    history?: { canGoBack: boolean; canGoForward: boolean; back(): void; forward(): void; follow(file: ViewerTarget): void };
    onRefresh: () => void;
    onClose: () => void;
    /** The controls of what held the link, such as a proposal's note and decisions. Given,
     *  they stand under the artifact as its own footer, sized by their content, and the
     *  page's conversation steps aside while the artifact is open. */
    bar?: Snippet;
    /** Whether the viewer is on screen. Until then it loads its file unseen. */
    revealed?: boolean;
    /** The file is ready, or the viewer has waited long enough for it: bring it on screen. */
    onReveal?: () => void;
  } = $props();
  let resolved = $derived(target.kind === "app-preview"
    ? { href: target.href, label: "App preview", kind: "html" } : resolvePreview(target));
  const desktop = isDesktopWindow();

  /** The frame of an HTML artifact, and where it is in its own history. */
  let containedHref = $state<string | null>(null);
  let frame = $state<HTMLIFrameElement | null>(null);
  let remote: ReturnType<typeof connectDesktopPreview> | null = null;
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
    if (remote && frameState.canGoBack) remote.move("back");
    else if (frame && frameState.canGoBack) frameBack(frame, frameState);
    else if (containedHref) containedHref = null;
    else history?.back();
  }
  function forward(): void {
    if (remote && frameState.canGoForward) remote.move("forward");
    else if (frame && frameState.canGoForward) frameForward(frame);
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
    function changed(state: FrameState) { if (frame === element) frameState = state; }
    const connection = target.kind === "app-preview" && location.protocol === "panels:"
      ? connectDesktopPreview(element, target.href, { changed, back, forward, close: onClose, sidebar: toggleStageSidebar })
      : null;
    remote = connection;
    const stopWatching = connection?.destroy ?? watchArtifactFrame(element, {
      desktop,
      changed,
      openPreview(url) {
        if (!wideLayout.current || !history || target.kind === "app-preview") return false;
        const preview = appPreview(url.href, panelsOrigin());
        if (!preview) return false;
        history.follow(preview);
        return true;
      },
      link: (action, url) => {
        if (action === "inside") element.contentWindow?.location.assign(url.href);
        else window.open(url.href, "_blank", "noopener");
      },
      key: (action, event) => {
        // Escape and the app's ⌘ keys belong to the page under the viewer, which knows whether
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
        remote = null;
        frame = null;
        frameState = EMPTY_FRAME_STATE;
      }
    };
  }

  /** What the viewer shows: the file, then each file it moves to. Back, Forward, Refresh or a
   *  link keep the file on screen while the next one loads, for up to a second, and the next
   *  one then fades in over it. The one that has arrived replaces those under it. */
  type FileBody = { id: number; key: string; target: ViewerTarget; reloadSignal: number; containedHref: string | null; kind: string; first: boolean };
  let nextBodyId = 0;
  let bodyKey = $derived(`${resolved.href}\n${reloadSignal}\n${containedHref ?? ""}`);
  let bodies = $state<FileBody[]>(untrack(() => [{ id: nextBodyId++, key: bodyKey, target, reloadSignal, containedHref: null, kind: resolved.kind, first: true }]));
  $effect(() => {
    const key = bodyKey;
    const next = target;
    untrack(() => {
      const current = bodies.at(-1);
      const kind = containedHref ? "html" : resolved.kind;
      if (current?.key === key) { if (current.target !== next) current.target = next; return; }
      // Where the viewer does not fade, the file changes in place, as it always did.
      if (current && !viewerFades()) { Object.assign(current, { key, target: next, reloadSignal, containedHref, kind }); return; }
      const body: FileBody = { id: nextBodyId++, key, target: next, reloadSignal, containedHref, kind, first: !current };
      bodies = current ? [...bodies, body] : [body];
    });
  });

  /** One file in the viewer, from its wait to its arrival. */
  function fileBody(element: HTMLElement, body: FileBody) {
    const content = element.firstElementChild as HTMLElement;
    const fades = viewerFades();
    let ready = false;
    let arrived = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const token = (name: string) => getComputedStyle(element).getPropertyValue(name).trim();
    const milliseconds = (value: string) => (parseFloat(value) || 0) * (value.endsWith("ms") ? 1 : 1000);
    // A file that comes after its viewer fades in on its own.
    function contentReady(): void {
      content.style.removeProperty("opacity");
      if (fades) content.animate([{ opacity: 0 }, { opacity: 1 }], { duration: milliseconds(token("--motion-base")), easing: token("--motion-ease") });
    }
    function replaceTheOthers(): void {
      if (element.isConnected) bodies = bodies.filter((other) => other.id >= body.id);
    }
    function arrive(): void {
      if (arrived) return;
      arrived = true;
      clearTimeout(timer);
      if (!ready) content.style.opacity = "0";
      if (body.first) { onReveal?.(); return; }
      element.style.removeProperty("opacity");
      if (!fades) { replaceTheOthers(); return; }
      element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: milliseconds(token("--motion-slow")), easing: token("--motion-ease") })
        .finished.then(replaceTheOthers, () => undefined);
    }
    if (!body.first && fades) element.style.opacity = "0";
    const stopWatching = watchFileReady(content, body.kind, () => {
      ready = true;
      if (arrived) contentReady();
      else arrive();
    });
    if (!fades) arrive();
    else if (!arrived) timer = setTimeout(arrive, body.first ? VIEWER_OPEN_WAIT_MS : VIEWER_SWITCH_WAIT_MS);
    return { destroy: () => { clearTimeout(timer); stopWatching(); } };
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
  data-artifact-waiting={revealed ? undefined : ""}
  inert={!revealed}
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
      {#each bodies as body, index (body.id)}
        <div class="ticket-artifact-file" data-artifact-file use:fileBody={body}
          data-artifact-file-leaving={index < bodies.length - 1 ? "" : undefined} inert={index < bodies.length - 1}>
          <div class="ticket-artifact-file-content">
            {#if body.target.kind === "app-preview"}
              {#key body.key}
                <ManagedHtmlDocument href={location.protocol === "panels:" ? new URL("/?desktop-preview", body.target.href).href : body.target.href}
                  label="App preview" full registerArtifactFrame={registerFrame} />
              {/key}
            {:else if body.containedHref}
              <ManagedHtmlDocument href={body.containedHref} label="Linked page" full registerArtifactFrame={registerFrame} />
            {:else}
              <FileDocument retainWhileSelected target={body.target} reloadSignal={body.reloadSignal} registerArtifactFrame={registerFrame} />
            {/if}
          </div>
        </div>
      {/each}
    </div>
  </div>
  {#if bar}
    <div class="ticket-artifact-footer" data-artifact-bar>
      <div class="ticket-artifact-footer-column">{@render bar()}</div>
    </div>
  {/if}
</aside>
