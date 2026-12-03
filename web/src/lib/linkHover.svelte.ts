/** The link pop-up: a hover on a link says what the link is and where a press takes it.
 *
 * One pop-up serves the whole window. The Panels page reports the links under the pointer,
 * and so does the artifact viewer for links inside an artifact. The pop-up waits a moment
 * before it shows, like a browser tooltip, and stays out of the way of a quick pass.
 *
 * The rules that name a link are plain functions, so every case is testable without a
 * browser. Names come from what the app already holds. The one read is the title of an HTML
 * file, which happens once per file, after the pop-up is on screen.
 */
import { untrack } from "svelte";
import { resolvePreview, targetFromHref, targetFromPreviewHref, type FilePreviewKind, type ManagedFileTarget } from "./filePreview";
import { parseShellDestination } from "./shellDestination";

/** What the pop-up says about one link. */
export type LinkDescription = {
  /** What the link is: a file's title, a screen's name, a site. */
  what: string;
  /** More about what it is, such as the kind of file and whose it is. */
  detail: string | null;
  /** Where a press takes it. */
  where: string;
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

const OPENS_HERE = "Opens here";

function fileDescription(file: ManagedFileTarget, names: LinkNames): LinkDescription {
  const resolved = resolvePreview(file);
  let owner: string | null;
  if (file.kind === "ticket-file") owner = `Ticket “${names.ticket(file.ticketId) ?? file.ticketId}”`;
  else if (file.kind === "manager-file") owner = `Manager “${names.manager(file.managerId) ?? file.managerId}”`;
  else owner = "a Goal";
  const kind = KIND_NAMES[resolved.kind];
  return {
    what: resolved.label,
    detail: `${kind} in ${owner}`,
    where: resolved.kind === "download" ? "Opens the file in your browser" : OPENS_HERE,
    address: null,
    file
  };
}

function screen(what: string, detail: string | null = null): LinkDescription {
  return { what, detail, where: OPENS_HERE, address: null, file: null };
}

/** The screen a Panels address opens. */
function screenDescription(hash: string, names: LinkNames): LinkDescription {
  const preview = targetFromPreviewHref(hash);
  if (preview) return fileDescription(preview, names);
  const destination = parseShellDestination(hash);
  const selection = destination.workspace?.selection;
  if (destination.workspace?.openFile) return fileDescription(destination.workspace.openFile, names);
  if (selection?.kind === "ticket") return screen(names.ticket(selection.id) ?? selection.id, "Ticket");
  if (selection?.kind === "manager") return screen(names.manager(selection.id) ?? selection.id, "Manager");
  if (selection?.kind === "chief") return screen("Chief of Staff");
  if (selection?.kind === "goal") return screen("Goal");
  if (selection?.kind === "utility") return screen("Usage");
  if (destination.name === "workspace") return screen("Workspace");
  if (destination.name === "review") return screen("Review");
  if (destination.name === "goals") return screen("Goals");
  if (destination.name === "settings") return screen("Settings");
  if (destination.name === "backends") return screen("Usage");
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
  if (url.origin === page.origin) {
    if (url.pathname.startsWith("/files/")) {
      const target = targetFromHref(url.pathname + url.search + url.hash);
      if (target.kind === "ticket-file" || target.kind === "manager-file" || target.kind === "goal-file") {
        return fileDescription(target, names);
      }
    }
    if (url.hash.startsWith("#/") && (url.pathname === "/" || url.pathname === "")) return screenDescription(url.hash, names);
    return { what: "Panels", detail: null, where: OPENS_HERE, address: url.pathname + url.search + url.hash, file: null };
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

/** The link under the pointer: its address, and where it is on the Panels page. */
export type HoveredLink = { url: URL; rect: () => DOMRect; ticketName?: string };

/** The link the pointer rests on, or null. The pop-up reads it. */
export const linkHover = $state<{ link: HoveredLink | null }>({ link: null });

/** The pointer is on a link. */
export function hoverLink(link: HoveredLink): void {
  untrack(() => { linkHover.link = link; });
}

/** The pointer left the link, or the page moved under it. */
export function leaveLink(): void {
  untrack(() => { if (linkHover.link) linkHover.link = null; });
}

/** Whether this screen has a pointer that hovers. A phone or a touch screen does not. */
export function linkHoverAvailable(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

/** Report the links under the pointer in one window, and where each sits on the Panels
 *  page. `offset` places that window's content on the page: nothing for the page itself,
 *  the frame's content box for an artifact. Returns the way to stop. */
export function watchLinkHover(inside: Window, offset: () => { left: number; top: number } = () => ({ left: 0, top: 0 })): () => void {
  function over(event: PointerEvent): void {
    if (event.pointerType !== "mouse") return;
    const anchor = linkUnder(event.target);
    if (!anchor) return;
    let url: URL;
    try { url = new URL(anchor.href); } catch { return; }
    hoverLink({
      url,
      // A Ticket link that holds its own title names it for the pop-up.
      ticketName: anchor.getAttribute("data-link-name") ?? undefined,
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

/** The link under a pointer event, or null. */
export function linkUnder(target: EventTarget | null): HTMLAnchorElement | HTMLAreaElement | null {
  const element = target as Element | null;
  return (element?.closest?.("a[href], area[href]") as HTMLAnchorElement | HTMLAreaElement | null) ?? null;
}
