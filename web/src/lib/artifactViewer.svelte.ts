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
import { untrack } from "svelte";
import type { LinkClick } from "./linkClick";
import { leaveLink, linkHoverAvailable, watchLinkHover } from "./linkHover.svelte";

/** How many viewers are open, and whether the reader brought the sidebar back over one.
 *
 * An open viewer covers the whole window, so the sidebar steps aside while one is open and
 * returns when the last one closes. On desktop the sidebar button and ⌃⌘S bring it back
 * over the viewer; each new viewer starts without it. */
export const artifactViewerWindow = $state({ open: 0, sidebarShown: false });

/** Count a viewer as open until the returned function is called. */
export function artifactViewerOpened(): () => void {
  untrack(() => {
    if (artifactViewerWindow.open === 0) artifactViewerWindow.sidebarShown = false;
    artifactViewerWindow.open += 1;
  });
  return () => untrack(() => { artifactViewerWindow.open -= 1; });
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
 * field, which closes the viewer, and on desktop ⌃⌘S, which shows the sidebar. A key pressed inside the frame never
 * reaches that page by itself. On desktop, Command-[ and Command-Left go back, and
 * Command-] and Command-Right go forward, except in a text field. A browser already does
 * those itself. */
export function viewerKeyAction(
  key: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "defaultPrevented">,
  editable: boolean,
  desktop: boolean
): "page" | "back" | "forward" | null {
  if (key.defaultPrevented) return null;
  const others = key.ctrlKey || key.altKey || key.shiftKey;
  // Escape in a text field belongs to the field, as it does on the Panels page.
  if (key.key === "Escape" && !key.metaKey && !others) return editable ? null : "page";
  if (desktop && key.ctrlKey && key.metaKey && !key.altKey && !key.shiftKey && key.key.toLowerCase() === "s") return "page";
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
    const stopHover = linkHoverAvailable() ? watchLinkHover(inside, () => {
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
