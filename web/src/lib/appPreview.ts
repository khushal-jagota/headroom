import { desktopBridge } from "../desktop/bridge";

/** A published app stays at its server address, even in the desktop app. */
export type AppPreview = { kind: "app-preview"; href: string };

let desktopOrigin: string | null = null;

/** Resolve the same address for clicks and restored workspace links. Desktop
 * screens without a release SHA do not carry the server address in their HTML. */
export async function readPreviewOrigin(): Promise<void> {
  if (location.protocol === "panels:") desktopOrigin = await desktopBridge().storedServerAddress();
}

export function panelsOrigin(): string {
  return desktopOrigin ?? (typeof location === "undefined" ? "" : location.origin);
}

/** Only a generation on the connected server belongs in the viewer. A similar path
 * on a different site is still an outside link. */
export function appPreview(href: string | null, origin: string): AppPreview | null {
  if (!href || !origin || !href.includes("/dev/tickets/")) return null;
  let url: URL;
  try { url = new URL(href, origin); } catch { return null; }
  // A relative link inside a desktop HTML file resolves against the app scheme.
  if (url.protocol === "panels:" && url.host === "app") {
    url = new URL(origin + url.pathname + url.search + url.hash);
  }
  if (url.origin !== origin || url.username || url.password ||
      !/^\/dev\/tickets\/t_[a-z0-9]+\/[a-f0-9]{32}\//.test(url.pathname)) return null;
  return { kind: "app-preview", href: url.href };
}
