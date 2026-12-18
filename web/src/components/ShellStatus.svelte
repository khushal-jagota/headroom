<script lang="ts">
  import { onDestroy, tick, untrack } from "svelte";
  import { get } from "svelte/store";
  import { connectionStatus, probeServer, type ConnectionStatus } from "../lib/liveSocket";
  import { desktopBridge } from "../desktop/bridge";
  import { refreshScreen } from "../lib/resourceVersions/refresh";
  import type { NavigationHealth } from "../lib/navigation/owner";
  import { releaseState, requestReleaseReload } from "../lib/releaseMonitor";
  import { retryChangeStream } from "../lib/changeStream";
  import type { UpdateStatus } from "../lib/updates/contracts";
  import { machineFailureCard, updateCard, type UpdateCard, type UpdateCardState } from "../lib/updates/logic/presentation";
  import { RAIL_MOTION } from "../lib/workspaceRailMotion";

  let { connectionState, navigationHealth = null, showsSavedSession = false, status, presentation,
    blocked, actionError, version = null, oninstall, onretry }: {
    connectionState: ConnectionStatus; navigationHealth?: NavigationHealth; showsSavedSession?: boolean;
    status: UpdateStatus | undefined; presentation: UpdateCardState | null;
    blocked: boolean; actionError: string | null;
    /** The Mac app's version, which the Updated card names. Null in a browser. */
    version?: string | null;
    oninstall: () => void; onretry: (action: "retry" | "retry_machines") => void;
  } = $props();
  const desktop = typeof location !== "undefined" && location.protocol === "panels:" && location.host === "app";
  let reachDialog = $state<HTMLDialogElement | null>(null);
  let serverAddress = $state("");
  let checking = $state(false);
  let reachFailed = $state(false);
  const reachTitle = $props.id();

  async function openReachDialog(): Promise<void> {
    reachFailed = false;
    serverAddress = await desktopBridge().storedServerAddress() ?? "";
    if (!reachDialog?.open) reachDialog?.showModal();
  }

  async function retryServer(): Promise<void> {
    checking = true;
    reachFailed = false;
    try {
      if (!await probeServer() && get(connectionStatus) !== "connected") {
        reachFailed = true;
        return;
      }
      retryChangeStream();
      void refreshScreen();
      reachDialog?.close();
    } finally { checking = false; }
  }

  $effect(() => {
    if (connectionState === "connected") reachDialog?.close();
  });

  // The desktop app opens with the last session's data. Until the server replaces it on
  // screen, the line says so. A navigation warning, when there is one, says more.
  const SAVED_SESSION = { state: "saved_session" } as const;
  type ShownHealth = NavigationHealth | typeof SAVED_SESSION;
  // One signal at a time. While the card says Panels cannot be reached, or that it is
  // updating, the line under it says nothing more: a lost connection is the card's to report.
  const shownHealth = $derived<ShownHealth>(blocked || presentation === "unreachable" || presentation === "offline" ? null
    : navigationHealth ?? (showsSavedSession ? SAVED_SESSION : null));
  const statusKey = $derived(presentation ?? (shownHealth ? "navigation" : null));
  let displayedWord = $state<UpdateCardState | "navigation" | null>(null);
  let displayedHealth = $state.raw<ShownHealth>(null);
  let textOut = $state(false);
  // The card follows the displayed word, so its text changes with the crossfade.
  const card = $derived(displayedWord === "machine_failed" ? machineFailureCard(status)
    : displayedWord === null || displayedWord === "navigation" ? null : updateCard(displayedWord, status, version));
  const additionalFailure = $derived(
    (displayedWord === "available" || displayedWord === "mac_available" || displayedWord === "failed") &&
    connectionState === "connected" && !$releaseState.pageBehindServer ? machineFailureCard(status) : null);
  /** The whole card is the press. The desktop app refreshes on its own, and its lost
   * connection opens the connection dialog instead of trying at once. */
  function press(shown: UpdateCard): (() => void) | null {
    const action = shown.action;
    if (!action || (desktop && action.does === "refresh")) return null;
    switch (action.does) {
      case "install": return oninstall;
      case "refresh": return requestReleaseReload;
      case "reconnect": return desktop && displayedWord === "unreachable" ? () => void openReachDialog() : retryChangeStream;
      case "retry": return () => onretry("retry");
      case "retry_machines": return () => onretry("retry_machines");
    }
  }
  let open = $state(false);
  let closing = $state(false);
  let slot = $state<HTMLDivElement | null>(null);
  let resize: Animation | null = null;

  // The slot's height has one lifecycle and one rule: every handover starts from the
  // size on screen. The 0fr to 1fr row carries an entrance and an exit on its own, but
  // it cannot carry a swap between two open occupants, and it cannot be handed a
  // different starting size part way through one. So three moments take the height
  // here — a swap, a collapse, and a return during that collapse — and each reads the
  // rendered size first. Opposite directions share the rule, so neither can expose a
  // size the user was not already looking at.
  //
  // A cancelled animation settles its promise after the replacement is already in
  // hand, so cleanup releases the handle only while it still owns it. Otherwise a
  // later handover has nothing to cancel, and a stale effect outlives it.
  function animateHeight(from: number, to: number, delay = 0): void {
    dropResize();
    if (!slot || typeof slot.animate !== "function") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (Math.abs(to - from) <= 0.5) return;
    const animation = slot.animate([{ height: `${from}px` }, { height: `${to}px` }],
      { duration: RAIL_MOTION.space, delay, easing: RAIL_MOTION.ease, fill: "backwards" });
    resize = animation;
    void animation.finished.catch(() => {}).then(() => {
      if (resize === animation) resize = null;
    });
  }

  // The endpoint is always the card's own height. The slot is not a reliable endpoint:
  // its row can still be entering or reopening, so measuring it targets an intermediate
  // size, and the height snaps to the full card when the effect ends. The card does not
  // move with the row, because the row clips it rather than sizing it.
  function cardHeight(): number | null {
    const card = slot?.querySelector<HTMLElement>(".status-card");
    if (!card) return null;
    return card.getBoundingClientRect().height
      + (parseFloat(window.getComputedStyle(card).marginBottom) || 0);
  }

  // One contract for a handoff that keeps the card: leave from the size on screen, land
  // on the card's own height. A swap and a return during the collapse both use it.
  function takeHeight(previous: number): void {
    const target = cardHeight();
    if (target === null) { dropResize(); return; }
    animateHeight(previous, target);
  }

  // The collapse leaves from the size on screen. Cancelling the swap first would put
  // the slot back at the taller intrinsic height for the row transition to start from,
  // which reads as a jump up before the fall. The row still collapses underneath on the
  // same schedule, so both land on zero together.
  function collapseHeight(): void {
    if (!resize || !slot) { dropResize(); return; }
    animateHeight(slot.getBoundingClientRect().height, 0, RAIL_MOTION.exit);
  }

  function dropResize(): void {
    resize?.cancel();
    resize = null;
  }

  // The slot leaves with the component. A detached node keeps a running effect alive.
  onDestroy(dropResize);
  const motionStyle = `--glide-space:${RAIL_MOTION.space}ms;--glide-fade:${RAIL_MOTION.fadeIn}ms;--glide-delay:${RAIL_MOTION.fadeDelay}ms;--glide-exit:${RAIL_MOTION.exit}ms;--glide-ease:${RAIL_MOTION.ease};--glide-enter:${RAIL_MOTION.enter};--glide-leave:${RAIL_MOTION.leave}`;

  $effect(() => {
    const word = statusKey;
    const health = shownHealth;
    let obsolete = false;
    let frame: number | undefined;
    let timer: number | undefined;
    if (word !== null) {
      // A swap between two open occupants owns its own distance. An entrance does not:
      // the row glide already carries it.
      const replacing = untrack(() => open && displayedWord !== null && (displayedWord !== word || displayedHealth?.state !== health?.state));
      const previousHeight = replacing && slot ? slot.getBoundingClientRect().height : null;
      // A return during the collapse keeps the size the collapse had reached.
      const returningHeight = untrack(() =>
        !replacing && !open && resize !== null && slot ? slot.getBoundingClientRect().height : null);
      const applyWord = async () => {
        if (obsolete) return;
        // The row can still move during the text fade. Start from its current
        // rendered height, rather than the height from before that fade.
        const handoverHeight = previousHeight !== null && slot ? slot.getBoundingClientRect().height : null;
        displayedWord = word;
        displayedHealth = health;
        textOut = false;
        closing = false;
        await tick();
        if (!obsolete && handoverHeight !== null) takeHeight(handoverHeight);
      };
      if (replacing && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        textOut = true;
        timer = window.setTimeout(() => { void applyWord(); },
          parseFloat(getComputedStyle(slot!).getPropertyValue("--motion-fast")) || 90);
      } else { void applyWord(); }
      // Establish collapsed layout before entrance. Updates retain the card,
      // including a reversal during exit.
      void tick().then(() => {
        if (obsolete) return;
        if (previousHeight !== null) return;
        if (slot) void slot.offsetHeight;
        frame = window.requestAnimationFrame(() => {
          if (obsolete) return;
          open = true;
          if (returningHeight === null) { dropResize(); return; }
          // Take the height only once the row is open, so the restored card is measurable.
          void tick().then(() => { if (!obsolete) takeHeight(returningHeight); });
        });
      });
    } else {
      collapseHeight();
      open = false;
      closing = true;
      timer = window.setTimeout(() => {
        displayedWord = null;
        displayedHealth = null;
        closing = false;
      }, RAIL_MOTION.exit + RAIL_MOTION.space);
    }
    return () => {
      obsolete = true;
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  });
</script>

<!-- One card per message, the height and gaps of the stage cards. A message with an action is one button. -->
{#snippet row(shown: UpdateCard, extra: Record<string, string | undefined> = {})}
  {@const action = press(shown)}
  {#snippet inside()}
    <span class="status-label swap" data-out={textOut ? "" : undefined}>
      {#if shown.mark === "done"}
        <svg class="status-mark status-mark--done" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg>
      {:else if shown.mark === "problem"}
        <svg class="status-mark status-mark--problem" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.25" /><path d="M8 4.75v3.75M8 11h.01" /></svg>
      {/if}
      <span class="status-word">{shown.word}</span>
      {#if shown.version}<span class="status-version">{shown.version}</span>{/if}
    </span>
    {#if action}
      <svg class="status-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M19.25 12A7.25 7.25 0 0 1 6.6 16.85" /><path d="M4.75 12A7.25 7.25 0 0 1 17.4 7.15" /><path d="M17.75 3.75v3.6h-3.6" /><path d="M6.25 20.25v-3.6h3.6" /></svg>
    {/if}
  {/snippet}
  {#if action}
    <button type="button" class="status-card" data-tone={shown.tone} data-status-action={shown.action?.does} {...extra} onclick={action}>{@render inside()}</button>
  {:else}
    <div class="status-card" data-tone={shown.tone} {...extra}>{@render inside()}</div>
  {/if}
{/snippet}

<div bind:this={slot} class="status-slot" data-shell-status data-update-attempt={status?.attempt?.attempt_id}
  data-open={open ? "" : undefined} data-closing={closing ? "" : undefined}
  aria-hidden={statusKey === null ? "true" : undefined} style={motionStyle}>
  <div role="status" aria-live="polite" inert={closing ? true : undefined}>
    {#if displayedWord}
      {#if additionalFailure}{@render row(additionalFailure)}{/if}
      {#if card}
        {@render row(card, { "data-connection-status": "", "data-connection-state": connectionState, "data-status-state": presentation ?? "none" })}
        {#if actionError && !blocked}<span class="status-error" role="alert">{actionError}</span>{/if}
      {/if}
      {#if displayedHealth}
        {@render row({ word: displayedHealth.state === "saved_session" ? "Showing your last session" : `Navigation ${displayedHealth.state}`, tone: "quiet" },
          { "data-navigation-health": displayedHealth.state })}
      {/if}
    {/if}
  </div>
</div>

{#if desktop}
  <dialog bind:this={reachDialog} aria-labelledby={reachTitle} data-desktop-connection-dialog
    onclick={(event) => { if (event.target === reachDialog) reachDialog?.close(); }}>
    <div class="reach-dialog">
      <h2 id={reachTitle}>Can't reach the server</h2>
      <p>{serverAddress}</p>
      {#if reachFailed}<p class="reach-problem" role="alert">Still no answer.</p>{/if}
      <footer>
        <a class="button button--ghost" href="panels://setup/">Change server…</a>
        <button type="button" class="button button--primary" onclick={retryServer} disabled={checking}>
          {#if checking}<span class="reach-spinner" aria-hidden="true"></span>{/if}{checking ? "Checking…" : "Try again"}
        </button>
      </footer>
    </div>
  </dialog>
{/if}

<style>
  dialog { width: min(var(--desktop-dialog-width), calc(100% - var(--space-5))); margin: auto; padding: 0; border: var(--border-hairline) solid var(--border-color); border-radius: var(--radius-lg); background: var(--surface-2); color: var(--text-default); box-shadow: var(--shadow-float); }
  dialog[open] { animation: reach-in var(--motion-slow) var(--motion-ease); }
  dialog::backdrop { background: var(--scrim); }
  .reach-dialog { padding: var(--space-5); display: flex; flex-direction: column; gap: var(--space-3); }
  .reach-dialog h2 { font-size: var(--type-row); font-weight: var(--weight-title); color: var(--text-strong); margin: 0; }
  .reach-dialog p { font-size: var(--type-body); color: var(--text-muted); overflow-wrap: anywhere; margin: 0; }
  .reach-dialog .reach-problem { color: var(--accent-error); }
  .reach-dialog footer { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: var(--space-2); margin-top: var(--space-2); }
  .reach-spinner { width: var(--button-icon); height: var(--button-icon); border: var(--border-hairline) solid currentColor; border-right-color: transparent; border-radius: var(--radius-pill); animation: reach-spin var(--motion-loop-spin) linear infinite; }
  @keyframes reach-spin { to { transform: rotate(360deg); } }
  @keyframes reach-in { from { opacity: 0; transform: translateY(var(--space-1)); } to { opacity: 1; transform: none; } }
  @media (prefers-reduced-motion: reduce) { dialog[open], .reach-spinner { animation: none; } }

  .status-slot { display: grid; grid-template-rows: 0fr; transition: grid-template-rows var(--glide-space) var(--glide-ease); }
  .status-slot > div { min-height: 0; overflow: hidden; }
  .status-slot[data-open] { grid-template-rows: 1fr; }
  .status-slot[data-closing] { grid-template-rows: 0fr; transition-delay: var(--glide-exit); }
  /* The size and rounding of the stage cards, with the Review card's padding. */
  .status-card {
    display: flex; align-items: center; gap: var(--space-2); box-sizing: border-box; width: 100%; height: var(--stage-card-height);
    padding: 0 13px 0 14px; margin: 0 0 var(--stage-gap); border: 0; border-radius: var(--radius-lg);
    background-color: var(--surface-rail); color: var(--tone-primary); font: inherit; font-size: var(--type-row); font-weight: 500; line-height: 20px;
    text-align: left; white-space: nowrap;
    opacity: 0; transform: translateY(var(--space-1));
    transition: opacity var(--glide-fade) var(--glide-enter) var(--glide-delay), transform var(--glide-fade) var(--glide-enter) var(--glide-delay), background-color var(--motion-slow) var(--motion-ease);
  }
  .status-card[data-tone="update"] { background-color: var(--accent-surface); color: var(--accent-text); }
  .status-card[data-tone="quiet"] { color: var(--tone-tertiary); font-weight: var(--weight-small); }
  button.status-card { cursor: pointer; }
  button.status-card:hover { background-image: var(--interaction-hover); }
  button.status-card:focus-visible { outline: var(--focus-width) solid var(--focus-ring); outline-offset: 2px; }
  .status-slot[data-open] .status-card { opacity: 1; transform: none; }
  .status-slot[data-closing] .status-card {
    opacity: 0; transform: translateY(calc(var(--space-1) * -1));
    transition: opacity var(--glide-exit) var(--glide-leave), transform var(--glide-exit) var(--glide-leave);
  }
  .swap { transition: opacity var(--motion-fast) var(--motion-ease); }
  .swap[data-out] { opacity: 0; }
  .status-label { flex: 1; min-width: 0; display: flex; align-items: center; gap: var(--space-2); overflow: hidden; }
  .status-word { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .status-version { flex: none; color: var(--tone-tertiary); font-weight: var(--weight-small); font-variant-numeric: tabular-nums; }
  .status-card[data-tone="update"] .status-version { color: color-mix(in srgb, var(--accent-text) 55%, transparent); }
  .status-mark { flex: none; width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-linecap: round; stroke-linejoin: round; }
  .status-mark--done { color: var(--accent-done); stroke-width: 1.8; }
  .status-mark--problem { color: var(--accent-error); stroke-width: 1.6; }
  /* Drawn like the bottom card's place icons. */
  .status-glyph { flex: none; width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round;
    color: var(--tone-secondary); transition: transform var(--motion-enter) var(--motion-ease); }
  .status-card[data-tone="update"] .status-glyph { color: var(--accent-bright); }
  button.status-card:hover .status-glyph { transform: rotate(180deg); }
  .status-error { display: block; margin: calc(var(--space-1) * -1) var(--space-1) var(--stage-gap); color: var(--accent-error); font-size: var(--type-small); white-space: normal; }
  @media (prefers-reduced-motion: reduce) {
    .status-slot, .status-card, .swap, .status-glyph { transition-duration: 0ms; transition-delay: 0ms; }
    button.status-card:hover .status-glyph { transform: none; }
  }
</style>
