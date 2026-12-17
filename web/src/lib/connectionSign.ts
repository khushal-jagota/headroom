import { readable, type Readable } from "svelte/store";
import { connectionStatus, type ConnectionStatus } from "./liveSocket";
import { errorCode } from "./ui";

// The page shows a lost connection only after it has lasted a few seconds. A short drop shows
// nothing, and the page does not change while it lasts. The sign goes as soon as the socket is
// ready again. `connectionStatus` stays the socket's own truth; this is what the person sees.

/** How long the connection must stay down before the page says so. */
export const CONNECTION_SIGN_DELAY_MS = 5_000;

/** The words under a send that never left because Panels could not be reached. */
export const NOT_SENT_UNREACHABLE = "Not sent: can't reach Panels.";
/** The words on a card whose button did nothing because Panels could not be reached. */
export const NOT_DONE_UNREACHABLE = "Not done: can't reach Panels.";

/** The connection as the page shows it: `unreachable` or `offline` only once the delay is over. */
export type ShownConnection = "connected" | "unreachable" | "offline";

function isDown(status: ConnectionStatus): status is "unreachable" | "offline" {
  return status === "unreachable" || status === "offline";
}

let latest: ConnectionStatus = "connecting";
let shown: ShownConnection = "connected";
let timer: ReturnType<typeof setTimeout> | undefined;
/** Counts the drops the page showed, so a note from an earlier drop does not come back. */
let outage = 0;
const shownListeners = new Set<(value: ShownConnection) => void>();

function publish(next: ShownConnection): void {
  if (shown === next) return;
  if (shown === "connected") outage += 1;
  shown = next;
  for (const listener of [...shownListeners]) listener(next);
}

connectionStatus.subscribe(status => {
  const wasDown = isDown(latest);
  latest = status;
  if (!isDown(status)) {
    clearTimeout(timer);
    timer = undefined;
    publish("connected");
    return;
  }
  // A drop that is already shown switches between unreachable and offline at once.
  if (shown !== "connected") return publish(status);
  if (wasDown && timer) return;
  timer = setTimeout(() => {
    timer = undefined;
    if (isDown(latest)) publish(latest);
  }, CONNECTION_SIGN_DELAY_MS);
});

/** The connection that the page shows. */
export const shownConnection: Readable<ShownConnection> = readable<ShownConnection>(shown, set => {
  set(shown);
  shownListeners.add(set);
  return () => { shownListeners.delete(set); };
});

/** A send or a button press that did not go, because Panels could not be reached. */
export class PanelsUnreachableError extends Error {
  readonly code = "unreachable";
  /** The drop this belongs to. */
  readonly outage = outage;
}

/**
 * Whether a problem is a note from a send or press that Panels was out of reach for, and the page
 * no longer shows that drop. Such a note stays hidden, also when a later drop shows.
 * Pass the shown connection so that a component reads it as a store and follows it.
 */
export function isPastUnreachable(problem: unknown, connection: ShownConnection): boolean {
  return isPanelsUnreachable(problem) && (connection === "connected" || problem.outage !== outage);
}

/**
 * Wait until Panels can be reached, before a send or a button press. With the connection up it
 * returns at once. In the first seconds of a drop it waits: it returns when the connection is
 * back, and throws once the page shows the drop. With the drop already shown it throws at once.
 * The thrown error carries `message`, which the caller shows.
 */
export function reachPanels(message: string): Promise<void> {
  if (!isDown(latest)) return Promise.resolve();
  if (shown !== "connected") return Promise.reject(new PanelsUnreachableError(message));
  return new Promise((resolve, reject) => {
    let stopStatus: () => void = () => {};
    const onShown = (value: ShownConnection) => {
      if (value === "connected") return;
      finish();
      reject(new PanelsUnreachableError(message));
    };
    const finish = () => { stopStatus(); shownListeners.delete(onShown); };
    shownListeners.add(onShown);
    stopStatus = connectionStatus.subscribe(status => {
      if (isDown(status)) return;
      queueMicrotask(() => { finish(); resolve(); });
    });
  });
}

const pressesGoing = new Set<string>();

/**
 * Run a press at most once at a time for its key. A second press of the same thing while the
 * first still waits for Panels, or is still going, does nothing and returns false.
 */
export async function pressOnce(key: string, press: () => Promise<void>): Promise<boolean> {
  if (pressesGoing.has(key)) return false;
  pressesGoing.add(key);
  try { await press(); return true; } finally { pressesGoing.delete(key); }
}

export function isPanelsUnreachable(error: unknown): error is PanelsUnreachableError {
  return error instanceof PanelsUnreachableError;
}

/**
 * A failed read as the page shows it. A read that got no answer, or none in time, while its data
 * is on screen shows nothing: the connection sign tells of the drop, and the read runs again when
 * Panels is back. Any other failure shows.
 */
export function shownReadError<T>(error: T, hasData: boolean): T | null {
  if (!error) return null;
  const code = errorCode(error);
  return hasData && (code === "network" || code === "timeout") ? null : error;
}
