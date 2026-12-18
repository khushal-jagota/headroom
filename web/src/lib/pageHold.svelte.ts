import { untrack } from "svelte";
import { whatTheAddressOpens, type WorkspaceAddress } from "./workspaceAddress";
import type { PageReads } from "./pageReads";

/** The page an address shows: another view or file on the same page is the same page. */
export function pageOf(address: WorkspaceAddress): string {
  const opening = whatTheAddressOpens(address);
  if (opening.markedTicketId) return `ticket:${opening.markedTicketId}`;
  if (opening.openManagerId) return `manager:${opening.openManagerId}`;
  return opening.chiefMarked ? "chief" : "none";
}

function skeletonDelay(): number {
  const token = getComputedStyle(document.documentElement).getPropertyValue("--skeleton-delay").trim();
  return Math.max(0, parseFloat(token) || 0) * (token.endsWith("ms") || !token ? 1 : 1000);
}

/**
 * The address the workspace draws. A move to another page keeps the page on screen until the
 * next one has what it reads, so the next page draws whole and never over an empty pane. The
 * wait is at most the skeleton delay: past it the next page comes, and `placeholdersAtOnce` says
 * that its placeholders show without a second wait.
 */
export function createPageHold(options: {
  requested: () => WorkspaceAddress;
  /** A page from outside the workspace (Review, Settings) is up, or was up: it changes at once. */
  external: () => boolean;
  read: (address: WorkspaceAddress) => PageReads;
  shown?: () => void;
}) {
  let shown = $state.raw(untrack(options.requested));
  let placeholdersAtOnce = $state(false);
  let pending: { address: WorkspaceAddress; reads: PageReads; timer: ReturnType<typeof setTimeout> } | null = null;
  let wasExternal = untrack(options.external);

  function stopWaiting(): void {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.reads.cancel();
    pending = null;
  }
  function show(address: WorkspaceAddress, ranOut: boolean): void {
    const moved = pageOf(address) !== pageOf(shown);
    stopWaiting();
    shown = address;
    if (!moved) return;
    placeholdersAtOnce = ranOut;
    // The page reads the delay as it mounts, and later loads on it wait as usual.
    if (ranOut) requestAnimationFrame(() => { placeholdersAtOnce = false; });
    options.shown?.();
  }

  $effect.pre(() => {
    const next = options.requested();
    const external = options.external();
    untrack(() => {
      const leaving = wasExternal;
      wasExternal = external;
      const page = pageOf(next);
      if (external || leaving || page === pageOf(shown)) { show(next, false); return; }
      if (pending && pageOf(pending.address) === page) { pending.address = next; return; }
      stopWaiting();
      const reads = options.read(next);
      if (reads.ready) { show(next, false); return; }
      const wait = { address: next, reads, timer: setTimeout(() => { if (pending === wait) show(wait.address, true); }, skeletonDelay()) };
      pending = wait;
      void reads.done.then(() => { if (pending === wait) show(wait.address, false); });
    });
  });
  $effect(() => () => stopWaiting());

  return {
    get address() { return shown; },
    get placeholdersAtOnce() { return placeholdersAtOnce; },
  };
}
