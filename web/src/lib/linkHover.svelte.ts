/** The link pop-up names a link and says where a press takes it if it leaves Panels.
 *
 * One pop-up serves the whole window. It is for links that someone wrote: on the Panels
 * page, links in rendered Markdown and links that opt in with `data-link-hover-on`, such as
 * the sidebar icons. Panels' own controls that are built as links get no pop-up. Inside an
 * artifact, every link is written, so every link gets it. Keyboard focus on a sidebar icon
 * shows the pop-up immediately. Pointer hover waits a moment.
 *
 * The rules that name a link are plain functions, so every case is testable without a
 * browser. Names come from what the app already holds. The one read is the title of an HTML
 * file, which happens once per file, after the pop-up is on screen.
 */
import { untrack } from "svelte";
import { isManagedFile, resolvePreview, targetFromHref, targetFromPreviewHref, type FilePreviewKind, type ManagedFileTarget } from "./filePreview";
import { appPreview, panelsOrigin } from "./appPreview";
import { parseShellDestination } from "./shellDestination";

/** What the pop-up says about one link. */
export type LinkDescription = {
  /** What the link is: a file's title, a screen's name, a site. */
  what: string;
  /** More about what it is, such as the kind of file and whose it is. */
  detail: string | null;
  /** Where a press takes it when it leaves Panels. */
  where: string | null;
  /** The address, when it says something the other lines do not. */
  address: string | null;
  /** The Panels file the link opens, whose own title can replace its file name. */
  file: ManagedFileTarget | null;
};

/** The names the app holds for the things a Panels link can open. */
export type LinkNames = {
  ticket: (id: string) => string | null;
  manager: (id: string) => string | null;
};

const KIND_NAMES: Record<FilePreviewKind, string> = {
  markdown: "Markdown document",
  image: "Image",
  video: "Video",
  audio: "Audio",
  html: "HTML page",
  pdf: "PDF",
  text: "Text file",
  download: "File",
  external: "Web page"
};

function fileDescription(file: ManagedFileTarget, names: LinkNames): LinkDescription {
  const resolved = resolvePreview(file);
  const owner = file.kind === "ticket-file"
    ? `Ticket “${names.ticket(file.ticketId) ?? file.ticketId}”`
    : file.kind === "manager-file"
      ? `Manager “${names.manager(file.managerId) ?? file.managerId}”`
      : "the Chief’s home";
  const kind = KIND_NAMES[resolved.kind];
  return {
    what: resolved.label,
    detail: `${kind} in ${owner}`,
    where: resolved.kind === "download" ? "Opens the file in your browser" : null,
    address: null,
    file
  };
}

function screen(what: string, detail: string | null = null): LinkDescription {
  return { what, detail, where: null, address: null, file: null };
}

/** The screen a Panels address opens. */
function screenDescription(hash: string, names: LinkNames): LinkDescription {
  const preview = targetFromPreviewHref(hash);
  if (preview) return fileDescription(preview, names);
  const destination = parseShellDestination(hash);
  const selection = destination.workspace?.selection;
  if (destination.workspace?.openFile?.kind === "app-preview") return screen("App preview");
  if (destination.workspace?.openFile) return fileDescription(destination.workspace.openFile, names);
  if (selection?.kind === "ticket") return screen(names.ticket(selection.id) ?? selection.id, "Ticket");
  if (selection?.kind === "manager") return screen(names.manager(selection.id) ?? selection.id, "Manager");
  if (selection?.kind === "chief") return screen("Chief of Staff");
  if (destination.name === "workspace") return screen("Workspace");
  if (destination.name === "review") return screen("Review");
  if (destination.name === "settings") return screen(destination.params.section === "usage" ? "Usage" : "Settings");
  return screen("Panels");
}

/** What a link is and where a press takes it, or null for a link the pop-up says nothing
 *  about, such as a script.
 *
 * `page` is the Panels address. `desktop` is the desktop app, where an outside page opens
 * in the default browser rather than a new tab. */
export function describeLink(url: URL, page: { origin: string }, desktop: boolean, names: LinkNames): LinkDescription | null {
  if (url.protocol === "javascript:") return null;
  if (url.protocol === "mailto:") {
    const to = decodeURIComponent(url.pathname);
    return { what: to || "Email", detail: "Email address", where: "Opens your email app", address: null, file: null };
  }
  if (appPreview(url.href, panelsOrigin() || page.origin)) return screen("App preview");
  if (url.origin === page.origin) {
    if (url.pathname.startsWith("/files/")) {
      const target = targetFromHref(url.pathname + url.search + url.hash);
      if (isManagedFile(target)) {
        return fileDescription(target, names);
      }
    }
    if (url.hash.startsWith("#/") && (url.pathname === "/" || url.pathname === "")) return screenDescription(url.hash, names);
    return { what: "Panels", detail: null, where: null, address: url.pathname + url.search + url.hash, file: null };
  }
  if (url.protocol === "http:" || url.protocol === "https:") {
    return {
      what: url.hostname.replace(/^www\./, ""),
      detail: "Outside page",
      where: desktop ? "Opens in your browser" : "Opens in a new tab",
      address: url.href,
      file: null
    };
  }
  const scheme = url.protocol.replace(/:$/, "");
  return { what: `${scheme} link`, detail: "Link to an app", where: "Opens its app", address: url.href, file: null };
}

/** The `<title>` at the top of an HTML file, or null. Only the start of the file is read,
 *  because the title sits in the head, and a page can carry megabytes of images after it. */
export function titleInHtmlHead(text: string): string | null {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text);
  if (!match) return null;
  const title = decodeHtmlText(match[1]).replace(/\s+/g, " ").trim();
  return title || null;
}

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };

/** The text of a title, with its character references read. */
function decodeHtmlText(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== "#") return NAMED_ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

const HEAD_BYTES = 64 * 1024;
const htmlTitles = new Map<string, Promise<string | null>>();

/** The title of a Panels HTML file, read once and remembered for the session. */
export function htmlTitleOf(file: ManagedFileTarget): Promise<string | null> {
  const resolved = resolvePreview(file);
  if (resolved.kind !== "html") return Promise.resolve(null);
  const href = resolved.href.replace(/[?#].*$/, "");
  let title = htmlTitles.get(href);
  if (!title) {
    title = readHead(href).then(titleInHtmlHead, () => null);
    htmlTitles.set(href, title);
  }
  return title;
}

async function readHead(href: string): Promise<string> {
  const response = await fetch(href, { credentials: "same-origin" });
  if (!response.ok || !response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (text.length < HEAD_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
    if (/<\/title>/i.test(text)) break;
  }
  void reader.cancel().catch(() => undefined);
  return text;
}

/** How long the pointer rests on a link before the pop-up shows. */
export const LINK_HOVER_DELAY_MS = 500;

/** The link to describe, its position on the page, and whether to skip the hover delay. */
export type HoveredLink = { url: URL; rect: () => DOMRect; immediate?: boolean };

/** The link under the pointer or in keyboard focus. */
export const linkHover = $state<{ link: HoveredLink | null }>({ link: null });

/** Show the pop-up for this link. */
function hoverLink(link: HoveredLink): void {
  untrack(() => { linkHover.link = link; });
}

/** Name an icon link as soon as keyboard focus reaches it. */
export function focusLink(anchor: HTMLAnchorElement): void {
  if (!anchor.matches(":focus-visible")) return;
  hoverLink({ url: new URL(anchor.href), rect: () => anchor.getBoundingClientRect(), immediate: true });
}

/** The pointer or focus left the link, or the page moved under it. */
export function leaveLink(): void {
  untrack(() => { if (linkHover.link) linkHover.link = null; });
}

/** Whether this screen has a pointer that hovers. A phone or a touch screen does not. */
export function linkHoverAvailable(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

/** Which links in a window get the pop-up: every link, as in an artifact, or only the
 *  written ones, as on the Panels page. */
export type LinkHoverScope = "every" | "written";

/** Report the links under the pointer in one window, and where each sits on the Panels
 *  page. `offset` places that window's content on the page: nothing for the page itself,
 *  the frame's content box for an artifact. Returns the way to stop. */
export function watchLinkHover(inside: Window, scope: LinkHoverScope, offset: () => { left: number; top: number } = () => ({ left: 0, top: 0 })): () => void {
  function over(event: PointerEvent): void {
    if (event.pointerType !== "mouse") return;
    const anchor = linkUnder(event.target);
    if (!anchor || !getsLinkHover(anchor, scope)) return;
    let url: URL;
    try { url = new URL(anchor.href); } catch { return; }
    hoverLink({
      url,
      rect: () => {
        const box = anchor.getBoundingClientRect();
        const { left, top } = offset();
        return new DOMRect(box.left + left, box.top + top, box.width, box.height);
      }
    });
  }
  function out(event: PointerEvent): void {
    const anchor = linkUnder(event.target);
    if (!anchor || anchor.contains(event.relatedTarget as Node | null)) return;
    leaveLink();
  }
  const events: Array<[string, EventListener, boolean]> = [
    ["pointerover", over as EventListener, false],
    ["pointerout", out as EventListener, false],
    ["pointerdown", leaveLink, false],
    ["keydown", leaveLink, false],
    ["blur", leaveLink, false],
    // Scroll does not bubble, so it is caught on the way down.
    ["scroll", leaveLink, true]
  ];
  for (const [name, listener, capture] of events) inside.addEventListener(name, listener, capture);
  return () => {
    for (const [name, listener, capture] of events) inside.removeEventListener(name, listener, capture);
  };
}

/** Whether a link gets the pop-up. On the Panels page, a link gets it only inside rendered
 *  Markdown, whose root is `.markdown`, or when it opts in with `data-link-hover-on`. */
export function getsLinkHover(anchor: Pick<Element, "closest" | "hasAttribute">, scope: LinkHoverScope): boolean {
  if (scope === "every") return true;
  return anchor.hasAttribute("data-link-hover-on") || anchor.closest(".markdown") !== null;
}

/** The link under a pointer event, or null. */
export function linkUnder(target: EventTarget | null): HTMLAnchorElement | HTMLAreaElement | null {
  const element = target as Element | null;
  return (element?.closest?.("a[href], area[href]") as HTMLAnchorElement | HTMLAreaElement | null) ?? null;
}
