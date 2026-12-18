import type { DesktopUpdateResult, DesktopUpdateView } from './updates/contracts';

/**
 * The bridge: every call a page in the app can make to the native side.
 *
 * This file is the one definition. The preload script exposes it as `window.panels`, and
 * the native side answers each call. A later change adds its call here.
 *
 * Artifact HTML runs at the app's own origin and can reach this object through `parent`.
 * Calls that act answer only shell-owned origins.
 * An artifact can call parent.panels as the top app frame. Only the address read is
 * available there. Server changes answer `panels://setup` alone. Screen retry answers
 * `panels://recovery` alone.
 */

export type ServerAddressResult =
  | { ok: true; address: string }
  | { ok: false; problem: string };

/** The desktop wire shape of server/client_versions/contracts.ts. */
export interface DesktopClientIdentity {
  kind: 'desktop';
  device_id: string;
  version: string;
  bridge_version: number;
}

/** What the page needs to open its own WebSocket: the server and who the app is. */
export interface LiveConnection {
  address: string;
  /** Send it in the socket's first frame. The server reads it as it reads `X-Panels-Client`. */
  identity: DesktopClientIdentity;
}

export interface PanelsBridge {
  /** The sidebar can show an offer, including when the server has no update. */
  macUpdateAvailable(): Promise<boolean>;
  /** The shell supports a fresh Mac release check when Update opens. */
  supportsDesktopUpdate(): Promise<boolean>;
  /** Read-only outcome for the workspace after the native page closes. */
  desktopUpdateResult(): Promise<DesktopUpdateResult | null>;
  /** Bundled update page only: a picture of the screen it replaced, and the Mac app's version. */
  desktopUpdatePage(): Promise<{ backdrop: string | null; version: string }>;
  /** Bundled update page only. The native process owns the offer and confirmed run. */
  desktopUpdate(action: 'open' | 'ready' | 'status' | 'confirm' | 'retry' | 'dismiss'): Promise<DesktopUpdateView>;
  /** Native recovery page only: retry the rejected screen copy. */
  retryScreens(): Promise<boolean>;
  /** Setup only: the default local address. Does not connect. */
  localServerAddress(): Promise<string>;
  /** Setup only: cancel a change and return to the current server. */
  returnToServer(): Promise<void>;
  /** The server address the app holds, or null before the first one. Read-only in the app and setup. */
  storedServerAddress(): Promise<string | null>;
  /**
   * The server address and the app's identity, read together, or null before the first address.
   * The page opens its own WebSocket with them: a socket cannot pass through the `panels://` relay.
   */
  liveConnection(): Promise<LiveConnection | null>;
  /** Subscribe to native resume events and return a function that removes the listener. */
  onResume?(listener: (resumedAt: number) => void): () => void;
  /** Check that a Panels server answers at the address, store it, and open the screens. Address page only. */
  useServerAddress(address: string): Promise<ServerAddressResult>;
}

/** The native window's state, which the main process sends to the page as it changes. */
export interface DesktopWindowState {
  focused: boolean;
  fullScreen: boolean;
}

/** The channel that carries `DesktopWindowState` from the main process to the page. */
export const WINDOW_STATE_CHANNEL = 'panels:window-state';

/** The channel that carries the native resume time to the workspace. */
export const RESUME_CHANNEL = 'panels:resume';

/** Each call travels on the channel `panels:<method name>`. */
export function bridgeChannel(method: keyof PanelsBridge): string {
  return `panels:${method}`;
}
