/** The artifact viewer as a small browser.
 *
 * A page inside the viewer can move: a screenshot link loads the bare image, another
 * artifact replaces the first. The viewer gives the ways back that a browser gives: Back
 * and Forward over the frame's own history, the page it is on, a way to open that page
 * outside, and keys that reach Panels after a click inside the page.
 *
 * Artifacts are served from the Panels address, so the viewer can read and listen inside
 * the frame. A page of another site is closed to it, and there it keeps out of the way.
 *
 * The rules are plain functions, so every case is testable without a browser. The one
 * piece that touches a frame is `watchArtifactFrame`.
 */
import { isChord, isMacPlatform } from "./keyboard/shortcuts";
import { flushSync, untrack } from "svelte";
import type { LinkClick } from "./linkClick";
import { leaveLink, linkHoverAvailable, watchLinkHover } from "./linkHover.svelte";

/** How many viewers are open, and whether the reader brought the sidebar back over one.
 *
 * An open viewer covers the whole window, so the sidebar steps aside while one is open and
 * returns when the last one closes. On desktop the sidebar button and ⌃⌘S bring it back
 * over the viewer; each new viewer starts without it. */
export const artifactViewerWindow = $state({ open: 0, sidebarShown: false });

/** Count a viewer as open until the returned function is called. The page lays out again
 *  around the first viewer and after the last one, and that change jumps: the viewer is
 *  the motion the reader sees, never the page moving under it. */
export function artifactViewerOpened(): () => void {
  untrack(() => {
    if (artifactViewerWindow.open === 0) {
      artifactViewerWindow.sidebarShown = false;
      holdLayoutJumpBriefly();
    }
    artifactViewerWindow.open += 1;
  });
  return () => untrack(() => {
    artifactViewerWindow.open -= 1;
    if (artifactViewerWindow.open === 0) holdLayoutJumpBriefly();
  });
}

/* --- The fade ---------------------------------------------------------------------------
 * The file comes and goes as one layer over the whole window, and it fades. Nothing under it
 * slides: the browser's view transition keeps a picture of the screen as it was, the page
 * changes its layout at once behind that picture (the sidebar steps aside, the conversation
 * returns to rest), and the new screen fades in over the picture. Closing is the same the
 * other way: the picture of the file fades out over the page, already back in place.
 *
 * A phone and reduced motion have no fade: the viewer appears and goes at once. */

/** How long an opening waits for its file before the viewer comes without it. */
export const VIEWER_OPEN_WAIT_MS = 240;
/** How long Back, Forward, Refresh or a link keep the old file while the next one loads. */
export const VIEWER_SWITCH_WAIT_MS = 1000;

/** While this mark is on the root, layout changes jump to their end: the sidebar's slide,
 *  the reading column's insets and the conversation dock's motion. */
const LAYOUT_JUMP = "data-artifact-viewer-swap";
let layoutJumpHolds = 0;

function holdLayoutJump(): () => void {
  if (typeof document === "undefined") return () => undefined;
  layoutJumpHolds += 1;
  document.documentElement.setAttribute(LAYOUT_JUMP, "");
  let released = false;
  return () => {
    if (released) return;
    released = true;
    layoutJumpHolds -= 1;
    if (layoutJumpHolds === 0) document.documentElement.removeAttribute(LAYOUT_JUMP);
  };
}

/** Long enough for the layout change in this task to be styled and drawn. */
/** A phone keeps its own motion: its file is a layer that rises and drops, and the page
 *  under it does not lay out again. */
function holdLayoutJumpBriefly(): void {
  if (typeof requestAnimationFrame === "undefined" || !wide()) return;
  const release = holdLayoutJump();
  requestAnimationFrame(() => requestAnimationFrame(release));
}

/** Whether layout changes are to jump rather than move just now. */
export function layoutChangesJump(): boolean {
  return typeof document !== "undefined" && document.documentElement.hasAttribute(LAYOUT_JUMP);
}

function wide(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(min-width: 721px)").matches;
}

/** Whether the viewer fades here: wider than a phone, without reduced motion, in a browser
 *  that can fade the whole screen. Elsewhere the viewer moves as it did before the fade. */
export function viewerFades(): boolean {
  return wide() && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    && typeof (document as DocumentWithTransitions).startViewTransition === "function";
}

/** The file's opacity at a point of a fade that runs from `from` to `to`, given the fade's
 *  eased progress. A fade that is turned around starts from here, not from its end. */
export function fadeOpacity(from: number, to: number, progress: number | null | undefined): number {
  const done = Math.min(1, Math.max(0, progress ?? 0));
  return from + (to - from) * done;
}

/** Call `ready` once the file drawn in `content` can be seen: an HTML page once its frame
 *  has loaded, Markdown once it is drawn, and a file that cannot be read once it says so.
 *  The browser draws anything else as it comes, so it is ready at once. Returns the way to
 *  stop. */
export function watchFileReady(content: HTMLElement, kind: string, ready: () => void): () => void {
  let done = false;
  let frame: HTMLIFrameElement | null = null;
  function finish(): void {
    if (done) return;
    done = true;
    stop();
  }
  function loaded(): void {
    finish();
    ready();
  }
  function look(): void {
    if (done) return;
    if (content.querySelector("[data-file-unavailable], [data-visible-content-failed]")) return loaded();
    if (kind === "markdown") {
      if (content.querySelector("[data-file-preview-markdown]")) loaded();
      return;
    }
    if (kind !== "html") return loaded();
    const next = content.querySelector("iframe");
    if (next === frame) return;
    frame?.removeEventListener("load", loaded);
    frame = next;
    frame?.addEventListener("load", loaded);
  }
  const watcher = new MutationObserver(look);
  function stop(): void {
    watcher.disconnect();
    frame?.removeEventListener("load", loaded);
  }
  watcher.observe(content, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-visible-content-failed"] });
  // Ready before anything watched it: told once the caller has finished starting.
  queueMicrotask(look);
  return () => {
    done = true;
    stop();
  };
}

type ViewerFade = {
  direction: "in" | "out";
  from: number;
  to: number;
  animation: Animation | null;
};
let runningFade: ViewerFade | null = null;

/** How visible the file is now, part way through a fade. */
function fileOpacityNow(fade: ViewerFade): number {
  if (!fade.animation) return fade.from;
  const timing = fade.animation.effect?.getComputedTiming();
  return fadeOpacity(fade.from, fade.to, timing?.progress ?? (fade.animation.playState === "finished" ? 1 : 0));
}

function motionToken(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

function durationMs(value: string): number {
  return (parseFloat(value) || 0) * (value.endsWith("ms") ? 1 : 1000);
}

type DocumentWithTransitions = Document & {
  startViewTransition?: (update: () => void) => { ready: Promise<void>; finished: Promise<void> };
};

/** Run `update` under the fade. `in` brings the file over the page: `update` puts the page in
 *  its open layout. `out` takes it away: `update` closes it. The promise ends with the fade.
 *
 *  Where the viewer does not fade, `update` runs at once. */
export function fadeViewer(direction: "in" | "out", update: () => void): Promise<void> {
  const page = typeof document === "undefined" ? null : document as DocumentWithTransitions;
  if (!page || typeof page.startViewTransition !== "function" || !viewerFades()) {
    holdLayoutJumpBriefly();
    update();
    return Promise.resolve();
  }
  // A close that turns an opening around starts from where the file is now. An opening always
  // starts from nothing, even over a file that is still fading out.
  const from = direction === "out" && runningFade?.direction === "in" ? fileOpacityNow(runningFade) : direction === "in" ? 0 : 1;
  const fade: ViewerFade = { direction, from, to: direction === "in" ? 1 : 0, animation: null };
  runningFade = fade;
  const release = holdLayoutJump();
  const root = document.documentElement;
  root.setAttribute("data-artifact-viewer-fade", direction);
  const transition = page.startViewTransition(() => flushSync(update));
  void transition.ready.then(() => {
    if (runningFade !== fade) return;
    const duration = durationMs(direction === "in" ? motionToken("--motion-slow", "240ms") : motionToken("--motion-base", "150ms"));
    const easing = direction === "in"
      ? motionToken("--motion-ease", "cubic-bezier(0.2, 0.7, 0.3, 1)")
      : motionToken("--motion-ease-exit", "cubic-bezier(0.4, 0, 1, 1)");
    fade.animation = root.animate([{ opacity: fade.from }, { opacity: fade.to }], {
      duration, easing, fill: "both",
      pseudoElement: direction === "in" ? "::view-transition-new(root)" : "::view-transition-old(root)"
    });
  }, () => undefined);
  return transition.finished.then(() => undefined, () => undefined).finally(() => {
    release();
    if (runningFade !== fade) return;
    runningFade = null;
    root.removeAttribute("data-artifact-viewer-fade");
  });
}

/** The pieces of a link pressed inside the artifact that the decision needs. */
export type FrameLink = { url: URL; target: string; isDownload: boolean };

/** What the viewer does with a press on a link inside the artifact, or null to leave it to
 *  the browser.
 *
 * - `outside`: an outside web page asked to replace the artifact. Outside pages open
 *   outside for now: Chrome on desktop, a new tab on the web. On desktop an app link
 *   (`slack:`, `vscode:`) goes the same way, so the app opens it.
 * - `inside`: a Panels file asked to leave the frame, for the whole window or (on desktop)
 *   for a new window. It loads in the frame instead, where Back returns from it.
 *
 * A plain press on a Panels file is the browser's: it loads in the frame, as in a browser.
 */
export function frameLinkAction(
  link: FrameLink,
  press: LinkClick,
  page: { protocol: string; host: string },
  desktop: boolean
): "outside" | "inside" | null {
  if (link.isDownload || (press.button !== undefined && press.button !== 0)) return null;
  const modified = Boolean(press.metaKey || press.ctrlKey || press.shiftKey || press.altKey);
  const target = link.target.toLowerCase();
  const leavesFrame = target === "_top" || target === "_parent";
  const replacesFrame = !modified && (target === "" || target === "_self" || leavesFrame);
  if (link.url.protocol === page.protocol && link.url.host === page.host) {
    if (leavesFrame && !modified) return "inside";
    if (!/^\/files\//.test(link.url.pathname)) return null;
    return desktop && (modified || target === "_blank") ? "inside" : null;
  }
  if (link.url.protocol === "javascript:") return null;
  const web = link.url.protocol === "http:" || link.url.protocol === "https:";
  return replacesFrame && (web || desktop) ? "outside" : null;
}

/** What a key does to the viewer, or null.
 *
 * `page` is a key that belongs to the Panels page under the viewer: Escape outside a text
 * field, which closes the viewer, and the app's ⌘ keys (lib/keyboard/shortcuts.ts), also in a
 * text field. A key pressed inside the frame never reaches that page by itself, and a key the
 * artifact answers itself (it calls preventDefault) stays with the artifact. On desktop,
 * Command-[ and Command-Left go back, and Command-] and Command-Right go forward, except in a
 * text field. A browser already does those itself. */
export function viewerKeyAction(
  key: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "defaultPrevented">,
  editable: boolean,
  desktop: boolean,
  mac = isMacPlatform()
): "page" | "back" | "forward" | null {
  if (key.defaultPrevented) return null;
  const others = key.ctrlKey || key.altKey || key.shiftKey;
  // Escape in a text field belongs to the field, as it does on the Panels page.
  if (key.key === "Escape" && !key.metaKey && !others) return editable ? null : "page";
  if (isChord(key, mac)) return "page";
  if (!desktop || editable || !key.metaKey || others) return null;
  if (key.key === "[" || key.key === "ArrowLeft") return "back";
  if (key.key === "]" || key.key === "ArrowRight") return "forward";
  return null;
}

/** Whether a key pressed here belongs to a text field. */
export function isEditableTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element || typeof element.closest !== "function") return false;
  return element.isContentEditable || element.closest("input, textarea, select") !== null;
}

/** The page the frame is on, for the bar, or null while it is the artifact that was opened.
 *  A Panels file shows its name. A page the viewer cannot read shows nothing. */
export function framePageLabel(opened: URL, current: URL | null): string | null {
  if (!current || current.pathname === opened.pathname && current.host === opened.host) return null;
  if (current.protocol !== opened.protocol || current.host !== opened.host) return current.host || current.href;
  const name = current.pathname.split("/").filter(Boolean).at(-1) ?? current.pathname;
  try { return decodeURIComponent(name); } catch { return name; }
}

/** The frame's own history and the page it is on.
 *
 * `outside` is a page the viewer cannot read: another site that the frame reached through a
 * form, a redirect or a script. The viewer then knows only `lastKnownUrl`, the last page it
 * could read, and that Back leads toward it. */
export type FrameState = {
  url: URL | null;
  canGoBack: boolean;
  canGoForward: boolean;
  outside: boolean;
  lastKnownUrl: URL | null;
};

export const EMPTY_FRAME_STATE: FrameState = { url: null, canGoBack: false, canGoForward: false, outside: false, lastKnownUrl: null };

/** What the frame reports after a move: its page and history, or nothing for a page of
 *  another site, which the browser closes to the viewer. */
export type FrameReading =
  | { readable: true; url: URL | null; canGoBack: boolean; canGoForward: boolean }
  | { readable: false };

/** The frame's state after a move. A page the viewer cannot read keeps Back live when the
 *  viewer knew a page before it, because the frame's history still holds that page. */
export function nextFrameState(previous: FrameState, reading: FrameReading): FrameState {
  if (reading.readable) {
    return { url: reading.url, canGoBack: reading.canGoBack, canGoForward: reading.canGoForward,
      outside: false, lastKnownUrl: reading.url ?? previous.lastKnownUrl };
  }
  const known = previous.lastKnownUrl;
  return { url: null, canGoBack: known !== null, canGoForward: false, outside: true, lastKnownUrl: known };
}

/** The Navigation API of the frame's page. The browser closes it for a page of another
 *  site, and a browser without the API has none. */
type FrameNavigation = EventTarget & { canGoBack: boolean; canGoForward: boolean; back(): unknown; forward(): unknown };

function navigationOf(frame: HTMLIFrameElement): FrameNavigation | null {
  try {
    return ((frame.contentWindow as (Window & { navigation?: FrameNavigation }) | null)?.navigation) ?? null;
  } catch {
    return null;
  }
}

function readFrame(frame: HTMLIFrameElement): FrameReading {
  let href: string | undefined;
  try {
    href = frame.contentWindow?.location.href;
  } catch {
    return { readable: false };
  }
  const navigation = navigationOf(frame);
  return {
    readable: true,
    url: href && href !== "about:blank" ? new URL(href) : null,
    canGoBack: navigation?.canGoBack ?? false,
    canGoForward: navigation?.canGoForward ?? false
  };
}

/** One step back in the frame. A page of another site keeps its history to itself, so the
 *  step goes through the window's history, where the frame's last move is the newest entry. */
export function frameBack(frame: HTMLIFrameElement, state: FrameState): void {
  if (state.outside) window.history.back();
  else void navigationOf(frame)?.back();
}

export function frameForward(frame: HTMLIFrameElement): void {
  void navigationOf(frame)?.forward();
}

/** Follow one artifact frame: report its history after every move, and take the presses and
 *  keys inside it that are the viewer's. Returns the way to stop. */
export function watchArtifactFrame(
  frame: HTMLIFrameElement,
  handlers: {
    changed: (state: FrameState) => void;
    link: (action: "outside" | "inside", url: URL) => void;
    key: (action: "page" | "back" | "forward", event: KeyboardEvent) => void;
    desktop: boolean;
  }
): () => void {
  let detach: (() => void) | null = null;
  let state = EMPTY_FRAME_STATE;
  function report(): void {
    state = nextFrameState(state, readFrame(frame));
    handlers.changed(state);
  }
  function click(event: MouseEvent): void {
    if (event.defaultPrevented) return;
    const anchor = (event.target as Element | null)?.closest?.("a[href], area[href]") as HTMLAnchorElement | null;
    if (!anchor) return;
    let url: URL;
    try { url = new URL(anchor.href); } catch { return; }
    const action = frameLinkAction(
      { url, target: anchor.getAttribute("target") ?? anchor.ownerDocument.querySelector("base[target]")?.getAttribute("target") ?? "", isDownload: anchor.hasAttribute("download") },
      event,
      window.location,
      handlers.desktop
    );
    if (!action) return;
    event.preventDefault();
    handlers.link(action, url);
  }
  function keydown(event: KeyboardEvent): void {
    const action = viewerKeyAction(event, isEditableTarget(event.target), handlers.desktop);
    if (!action) return;
    event.preventDefault();
    handlers.key(action, event);
  }
  function attach(): void {
    detach?.();
    detach = null;
    report();
    let inside: Window | null = null;
    try {
      inside = frame.contentWindow;
      // A page of another site throws here, and the viewer leaves it alone.
      void inside?.document;
    } catch {
      return;
    }
    if (!inside) return;
    const navigation = navigationOf(frame);
    // Registered after the page's own listeners, so a page that answers the press or the
    // key itself (a lightbox closing on Escape) keeps it.
    inside.addEventListener("click", click);
    inside.addEventListener("keydown", keydown);
    navigation?.addEventListener("currententrychange", report);
    // The link pop-up for links inside the artifact, placed over the frame's content.
    const stopHover = linkHoverAvailable() ? watchLinkHover(inside, "every", () => {
      const box = frame.getBoundingClientRect();
      return { left: box.left + frame.clientLeft, top: box.top + frame.clientTop };
    }) : null;
    const page = inside;
    detach = () => {
      leaveLink();
      // The frame can have moved to a page of another site, which refuses the call. Its
      // listeners left with the page they were on.
      try {
        page.removeEventListener("click", click);
        page.removeEventListener("keydown", keydown);
        navigation?.removeEventListener("currententrychange", report);
        stopHover?.();
      } catch { /* nothing left to remove */ }
    };
  }
  frame.addEventListener("load", attach);
  attach();
  return () => {
    frame.removeEventListener("load", attach);
    detach?.();
    detach = null;
  };
}
