/**
 * Where a link the window follows or opens ends up: a screen of the app, the default browser,
 * the app that owns its scheme, nowhere, or a message that says why not.
 *
 * Nothing here touches Electron, so every case is testable without an app host.
 */

/** How long after the person's own click or key press a link counts as theirs. A page
 *  script that opens a link at any other time is not the person asking for it. */
export const USER_ACTION_WINDOW_MS = 1000;

/** The native input that counts as the person acting: a click or a key press. */
export const USER_ACTION_INPUTS = new Set(['mouseDown', 'mouseUp', 'rawKeyDown', 'keyDown']);

/**
 * Link schemes that Panels never opens. They reach a file, a network share, a remote
 * desktop, a remote document, a terminal, a program launcher or the browser's own internals.
 * Each can run something on the Mac from a page.
 */
export const REFUSED_LINK_SCHEMES: ReadonlySet<string> = new Set([
  // Files and network shares.
  'file:', 'smb:', 'afp:', 'nfs:', 'cifs:', 'ftp:', 'ftps:', 'sftp:', 'webdav:', 'webdavs:', 'dav:', 'davs:',
  // Remote access and terminals.
  'ssh:', 'telnet:', 'rlogin:', 'tn3270:', 'vnc:', 'rdp:', 'ms-rd:', 'x-man-page:',
  // Program and installer launchers.
  'jnlp:', 'jnlps:', 'itms-services:', 'applescript:', 'help:', 'search-ms:', 'ms-msdt:',
  'ms-officecmd:', 'ms-appinstaller:', 'ms-settings:',
  // Office documents opened from a remote address.
  'ms-word:', 'ms-excel:', 'ms-powerpoint:', 'ms-visio:', 'ms-access:', 'ms-project:', 'ms-publisher:',
  'ms-onenote:', 'onenote:', 'ms-spd:', 'ms-infopath:',
  // The browser's own internals.
  'javascript:', 'data:', 'blob:', 'about:', 'chrome:', 'devtools:', 'view-source:',
]);

export type LinkRoute =
  /** A page of the connected server, shown in the app at this address. */
  | { kind: 'screen'; url: string }
  /** The default browser, or Mail for an email link. */
  | { kind: 'browser'; url: string }
  /** The app that owns the link's scheme, such as Slack for `slack:`. */
  | { kind: 'app'; url: string }
  /** Nothing happens: a page script asked for an app with no click from the person. */
  | { kind: 'ignore' }
  | { kind: 'refuse'; reason: string };

export function isScreenEntryPath(pathname: string): boolean {
  return pathname === '/' || pathname === '/index.html';
}

export function routeLink(
  link: string,
  context: {
    /** The connected server's address, or null before the first one. */
    serverAddress: string | null;
    /** The app's own screens, such as `panels://app/`. */
    screensUrl: string;
    /** Whether the person clicked or pressed a key in the window just now. */
    userJustActed: boolean;
  },
): LinkRoute {
  let url: URL;
  try { url = new URL(link); } catch { return { kind: 'refuse', reason: 'It is not a valid address.' }; }
  const screens = new URL(context.screensUrl);
  const address = context.serverAddress;
  const ownServer = address !== null && url.protocol !== 'mailto:' && url.origin === new URL(address).origin;
  const ownScreens = url.protocol === screens.protocol && url.host === screens.host;
  // The screens share one entry page and use the fragment to select a screen.
  if ((ownServer || ownScreens) && isScreenEntryPath(url.pathname)) {
    return { kind: 'screen', url: `${screens.protocol}//${screens.host}${url.pathname}${url.search}${url.hash}` };
  }
  if (['http:', 'https:', 'mailto:'].includes(url.protocol)) return { kind: 'browser', url: url.href };
  // Relative links from the screens resolve to the app host. Open server paths at the server instead.
  if (ownScreens && address) {
    return { kind: 'browser', url: `${address}${url.pathname}${url.search}${url.hash}` };
  }
  if (url.protocol === screens.protocol || REFUSED_LINK_SCHEMES.has(url.protocol)) {
    return { kind: 'refuse', reason: 'Panels does not open links to files, network shares, remote access, program launchers or its own internal pages.' };
  }
  // An app link (slack:, zoommtg:, vscode:) opens its app directly, as the owner chose, but
  // only when the person clicked it. A page script that asks on its own gets nothing.
  return context.userJustActed ? { kind: 'app', url: url.href } : { kind: 'ignore' };
}

/** Whether the person's last click or key press was recent enough to be this request. */
export function userJustActed(lastUserActionAt: number, now: number): boolean {
  return lastUserActionAt > 0 && now - lastUserActionAt >= 0 && now - lastUserActionAt <= USER_ACTION_WINDOW_MS;
}
