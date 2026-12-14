import { ensureDebug } from "./debug";
import { queryClient } from "./queryClient";
import { refreshScreen, stopScreenRefresh } from "./resourceVersions/refresh";
import { RESOURCE_REFRESH_DEBOUNCE_MS } from "./resourceVersions/config";
import { retryLiveSocket, startLiveSocket, stopLiveSocket } from "./liveSocket";

// The server sends one contentless "something changed" frame per commit over the live socket. The
// browser probes versions for mounted resources and refetches changed bodies.
// A read with no registered revision is read again on each round. The signal stays contentless.
// Whether Panels is connected belongs to the socket: see `connectionStatus` in `liveSocket.ts`.

// Commits inside one fixed window collapse into one round of refetches. A working agent
// commits in bursts of dozens, and each round asks the server for everything on screen
// again. The first commit starts the deadline so a sustained stream cannot keep the visible
// screen stale. Writes without a live result still refresh immediately.
export const INVALIDATE_DEBOUNCE_MS = RESOURCE_REFRESH_DEBOUNCE_MS;

let flushTimer: number | null = null;
let started = false;

function reconcileResources(): Promise<void> {
  // A reconnect or a tab return covers the changes queued before it.
  if (flushTimer !== null) window.clearTimeout(flushTimer);
  flushTimer = null;
  ensureDebug().flushes += 1;
  return refreshScreen();
}

// An open conversation already has a live path for the visible result of a send or
// a receipt. Its ordinary reads join the same bounded round as the commit signal.
export function scheduleScreenRefresh(): void {
  if (document.visibilityState === "hidden" || flushTimer !== null) return;
  flushTimer = window.setTimeout(flush, INVALIDATE_DEBOUNCE_MS);
}

function flush(): void {
  flushTimer = null;
  if (document.visibilityState === "hidden") return;
  void reconcileResources();
}

/**
 * A hidden tab reads nothing. Its return is the one occasion that answers for all of the
 * time away, whether a frame arrived or the stream went silent. The revision check finds
 * what changed, so the cache library's own re-read of every query on focus is off.
 */
function onVisibilityChange(): void {
  if (document.visibilityState !== "visible") return;
  void reconcileResources();
}

export function startChangeStream(): void {
  if (started) return;
  started = true;
  document.addEventListener("visibilitychange", onVisibilityChange);
  startLiveSocket({
    ready: () => {
      ensureDebug().sseOpens += 1;
      // A connection just opened, so anything that changed while it was down is
      // still unseen: reconcile by refetching what is on screen.
      if (document.visibilityState === "hidden") return;
      void reconcileResources().then(() => {
        ensureDebug().sseReconciliations += 1;
      });
    },
    change: scheduleScreenRefresh,
    updateNeeded: () => {
      void queryClient.refetchQueries({ queryKey: ["updates"] });
    },
  });
}

/** The owner's Try now: read the update status again and open a new socket. */
export function retryChangeStream(): void {
  if (!started) return;
  void queryClient.refetchQueries({ queryKey: ["updates"] });
  retryLiveSocket();
}

export function stopChangeStream(): void {
  started = false;
  stopScreenRefresh();
  document.removeEventListener("visibilitychange", onVisibilityChange);
  if (flushTimer !== null) {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
  stopLiveSocket();
}
