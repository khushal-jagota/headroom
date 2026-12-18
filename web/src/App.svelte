<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { arrive, leave } from "./lib/motion/presence";
  import { queries } from "./lib/queryCatalogue";
  import { COMPACT_LAYOUT_MEDIA_QUERY } from "./lib/compactLayout";
  import LazyRegion from "./components/LazyRegion.svelte";
  import { cachedImport } from "./lib/lazyViews";
  import ErrorLine from "./components/ErrorLine.svelte";
  import { onMount, tick, untrack } from "svelte";
  import { recoverSavedReviewDecisions } from "./lib/review/decision";
  import { provideNavigationApplication } from "./lib/navigation/application.svelte";
  import { startChangeStream, stopChangeStream } from "./lib/changeStream";
  import { connectionStatus } from "./lib/liveSocket";
  import { shownConnection } from "./lib/connectionSign";
  import { releaseState, observeRunningAppSha, requestReleaseReload, startReleaseMonitor, stopReleaseMonitor } from "./lib/releaseMonitor";
  import type { WorkspaceAddress } from "./lib/workspaceAddress";
  import BoardRoute from "./routes/BoardRoute.svelte";
  import ShellStatus from "./components/ShellStatus.svelte";
  import UpdatePause from "./components/UpdatePause.svelte";
  import UpdateCover from "./components/UpdateCover.svelte";
  import UpdateConfirm from "./components/UpdateConfirm.svelte";
  import LinkHover from "./components/LinkHover.svelte";
  import { observeUpdateAdmission, updatePause } from "./lib/updates/writePause";
  import { isUpdateScreenReplacement, startUpdateHandoff, recoverUpdateWrites } from "./lib/updates/handoff";
  import { atUpdateDeadline } from "./lib/updates/deadline";
  import { UPDATE_DONE_HOLD_MS, UPDATE_RECOVERY_POLL_MS } from "./lib/updates/config";
  import { updateConfirmationUntil, updateNeedsPolling, updatePresentation, updateSuccess } from "./lib/updates/logic/presentation";
  import { performUpdateAction, settleUpdateStarting, updateAccepted, updatePressedAt, updateStarting } from "./lib/updates/api";
  import { readUpdateSession, saveUpdateSession, startingUpdateProgress, updateCoverView } from "./lib/updates/cover";
  import type { UpdateStatus } from "./lib/updates/contracts";
  import { mutateJson } from "./lib/mutate";
  import { savedSessionOnScreen } from "./lib/savedSession";

  import { parseShellDestination, type ShellDestination } from "./lib/shellDestination";
  import { SHELL_DESTINATIONS } from "./lib/shellDestinations";
  import { cycleRailFocus } from "./lib/railFocus.svelte";
  import { rememberPlace, returnPlace, reviewReturnPlace } from "./lib/settings/returnPlace";
  import { settingsHref, type SettingsSection } from "./lib/settings/address";
  import { installKeyboardLayer, keyboardOverlay, registerShortcut } from "./lib/keyboard/layer.svelte";
  import { pageBox } from "./lib/keyboard/pageBox";
  import { toggleStageSidebar, wideLayout } from "./lib/stage/frame.svelte";
  import CommandMenu from "./components/keyboard/CommandMenu.svelte";
  import ShortcutSheet from "./components/keyboard/ShortcutSheet.svelte";
  import ShortcutTooltip from "./components/keyboard/ShortcutTooltip.svelte";
  import SettingsSectionList from "./components/settings/SettingsSectionList.svelte";
  // VPS lives in Settings (owner): the phone's More sheet does not list it; #/vps still opens it.
  const SHEET_DESTINATIONS = SHELL_DESTINATIONS.filter(destination => destination.key !== "vps");
  import DestinationIcon from "./components/DestinationIcon.svelte";
  import { desktopBridge } from "./desktop/bridge";
  // Capture shortcuts before bubble listeners. Inert does not stop window listeners.
  const blockUpdateKeys = (event: KeyboardEvent): void => {
    if (!shellBlocked) return;
    if (!(event.target instanceof Element && event.target.closest("[data-update-cover]"))) event.preventDefault();
    event.stopImmediatePropagation();
  };
  onMount(() => {
    window.addEventListener("keydown", blockUpdateKeys, true);
    return () => window.removeEventListener("keydown", blockUpdateKeys, true);
  });
  const navigation = provideNavigationApplication();
  let displayed = $state.raw<import("./lib/navigation/knowledge").EffectiveNavigationView | null>(null);
  $effect(() => { const view = navigation.selectors.effective; if (view) displayed = view; });
  // The server's Review count. The queue's own window holds the same members.
  let reviewCount = $derived(displayed ? navigation.presentationFor(displayed).globalCounts?.review ?? 0 : 0);

  // A server receipt can predate the Mac restart, or a dismissed failure.
  let desktopResult = $state.raw<import("../../desktop/src/updates/contracts").DesktopUpdateResult | null>();
  void Promise.resolve(desktopBridge()?.desktopUpdateResult?.() ?? null)
    .then(value => { desktopResult = value; }).catch(() => {});
  const initialUpdateSession = readUpdateSession();
  let updateSession = $state.raw(initialUpdateSession);
  // One instant for the start, so a done hold that this check keeps is still kept by the cover.
  const mountedAt = Date.now();
  const startedCovered = !!startingUpdateProgress(initialUpdateSession, mountedAt);
  let coverOnScreen = $state(startedCovered);
  // A cover that the page starts with is already on screen: its frame does not fade in again.
  let coverBoot = $state(startedCovered);
  const pausedForPolling = $derived($updatePause.blocked || !!updateSession.progress);
  const updates = createQuery(() => {
    // The status follows its revision: the server announces discovery, a new attempt, and an
    // attempt that another client started. While an update runs, or the page is paused, the
    // change signal can pause with the server, so the read polls until that ends.
    const pressed = $updateStarting !== null, paused = pausedForPolling;
    return { ...queries.updates(),
      refetchInterval: (query: {state: {data?: {body: import("./lib/updates/contracts").UpdateStatus}}}) =>
        updateNeedsPolling(query.state.data?.body, pressed, paused) ? UPDATE_RECOVERY_POLL_MS : false,
      refetchIntervalInBackground: true, retry: false };
  });
  let updateClock = $state(mountedAt);
  $effect(() => {
    const status = updates.data;
    updates.dataUpdatedAt;
    observeRunningAppSha(status?.app_sha ?? null);
    settleUpdateStarting(status, updates.dataUpdatedAt);
    updateClock = Date.now();
    const resume = observeUpdateAdmission(status, $releaseState.pageBehindServer, isUpdateScreenReplacement());
    if (resume === "reload") requestReleaseReload();
    else if (resume === "recover") void recoverUpdateWrites(status!.app_sha);
  });
  $effect(() => {
    const deadline = Date.parse(updates.data?.deadline_at ?? $updateAccepted?.deadline_at ?? updateSession.progress?.deadlineAt ?? "");
    const expires = updateConfirmationUntil(updateSession.success);
    const doneAt = updateSession.progress?.doneAt;
    const handBack = doneAt != null ? doneAt + UPDATE_DONE_HOLD_MS : null;
    // A hold that ended before this ran hands back at once.
    const cancelHandBack = handBack !== null ? atUpdateDeadline(handBack, () => { updateClock = Date.now(); }) : undefined;
    const cancelDeadline = Number.isFinite(deadline) && deadline > Date.now()
      ? atUpdateDeadline(deadline, () => { updateClock = Date.now(); }) : undefined;
    const cancelExpiry = expires !== null && expires > Date.now()
      ? atUpdateDeadline(expires, () => { updateClock = Date.now(); }) : undefined;
    return () => { cancelDeadline?.(); cancelExpiry?.(); cancelHandBack?.(); };
  });
  const cover = $derived(updateCoverView({
    status: updates.data, connection: $connectionStatus, starting: $updateStarting !== null,
    accepted: $updateAccepted, pause: $updatePause.reason, behind: $releaseState.pageBehindServer,
    session: updateSession, now: updateClock, pressedAt: $updatePressedAt,
  }));
  const shellBlocked = $derived($updatePause.blocked || coverOnScreen || !!cover);
  $effect(() => {
    const view = cover;
    const status = updates.data;
    const previous = untrack(() => updateSession);
    const running = status?.attempt?.state === "preparing" || status?.attempt?.state === "installing";
    const progress = view && view.phase !== "failed" ? {
      deadlineAt: status?.deadline_at ?? $updateAccepted?.deadline_at ?? previous.progress?.deadlineAt ?? null,
      view,
      startedAt: view.startedAt ?? previous.progress?.startedAt ?? null,
      step: (running ? status.attempt!.step : null) ?? previous.progress?.step ?? null,
      // Keep the original deadline while a reload checks a saved browser success.
      doneAt: !status ? previous.progress?.doneAt : view.phase === "done" ? previous.progress?.doneAt ?? Date.now() : null,
    } : null;
    const observedAttempt = $updateAccepted?.attempt_id ??
      (status?.attempt?.state === "preparing" || status?.attempt?.state === "installing"
        ? status.attempt.attempt_id : previous.observedAttempt);
    const success = desktopResult === undefined ? previous.success :
      updateSuccess(status, previous.success, observedAttempt, Date.now(), !!view || coverOnScreen, desktopResult);
    const continued = status && status.attempt?.attempt_id !== previous.continued ? null : previous.continued;
    const next = { progress, observedAttempt, success, continued };
    if (JSON.stringify(next) !== JSON.stringify(previous)) updateSession = next;
    if (view) {
      coverOnScreen = true;
      confirmDialog?.close();
    }
  });
  $effect(() => saveUpdateSession(updateSession));
  let confirmDialog: UpdateConfirm;
  let macAvailable = $state(false);
  /** A shell from this version on keeps a picture of the screen for the confirm, and its update
   *  page can retry a failed update. Older shells lack the call. */
  const shellKeepsPicture = () =>
    typeof (desktopBridge() as { desktopUpdatePage?: unknown } | undefined)?.desktopUpdatePage === "function";
  /** In the Mac app, the bundled update page confirms and runs the update. False in a browser. */
  async function openUpdatePage(): Promise<boolean> {
    const bridge = desktopBridge();
    const nativeUpdate = await (bridge?.supportsDesktopUpdate?.() ?? bridge?.macUpdateAvailable?.())?.catch(() => false);
    if (!nativeUpdate) return false;
    // A shell that keeps a picture of the screen for the confirm saves the screens itself, after
    // the picture. An older shell expects them saved before the page leaves.
    if (!shellKeepsPicture() && await window.__panelsPrepareScreenReplacement?.() === false) {
      updateError = "Panels could not save the current screen for the update. Try again.";
      return true;
    }
    location.assign("panels://update/");
    return true;
  }
  async function openUpdate(): Promise<void> {
    if (await openUpdatePage() || !updates.data) return;
    confirmAction = "install";
    void confirmDialog.open(updates.data);
  }
  /** Install opens the confirm. So does Try again on the card, and it then retries. In the Mac
   *  app the update page confirms it, when the shell's update page can retry a failed update. */
  let confirmAction: "install" | "retry" = "install";
  async function retryFromCard(action: "retry" | "retry_machines"): Promise<void> {
    if (action !== "retry") return void runUpdate(action);
    if (shellKeepsPicture() && await openUpdatePage()) return;
    if (!updates.data) return;
    confirmAction = "retry";
    void confirmDialog.open(updates.data);
  }
  // The Mac app's own version, for the Updated card. A browser has none to name.
  let desktopVersion = $state<string | null>(null);
  void Promise.resolve(desktopBridge()?.liveConnection?.() ?? null)
    .then(connection => { desktopVersion = connection?.identity.version ?? null; }).catch(() => {});
  let updateError = $state<string | null>(null);
  async function runUpdate(action: "install" | "retry" | "retry_machines", status = updates.data): Promise<void> {
    if (!status) return;
    updateError = null;
    try { await performUpdateAction(status, { action }); }
    catch (cause) { updateError = cause instanceof Error ? cause.message : "The update action failed."; }
  }
  function continueAfterFailure(): void {
    updateError = null;
    updateSession = { ...updateSession, continued: updates.data?.attempt?.attempt_id ?? null };
  }
  const update = $derived(updatePresentation({ status: updates.data, connection: $shownConnection,
    pageIsBehind: $releaseState.pageBehindServer, covered: !!cover || coverOnScreen,
    macAvailable, success: desktopResult === undefined ? null : updateSession.success, now: updateClock }));
  let route = $state<ShellDestination>(parseRoute());
  let reviewSelection = $state(0);
  const routeModule = $derived.by(() => {
    switch (route.name) {
      case "review": return cachedImport("./ReviewRoute.svelte", () => import("./routes/ReviewRoute.svelte"));
      case "settings": return cachedImport("./SettingsRoute.svelte", () => import("./routes/SettingsRoute.svelte"));
      case "preview": return cachedImport("./FilePreviewRoute.svelte", () => import("./routes/FilePreviewRoute.svelte"));
      default: return null;
    }
  });
  let routeShape = $derived(route.name === "review" ? "block" as const : "document" as const);

  let moreOpen = $state(false);
  let moreMenuElement = $state<HTMLDivElement | null>(null);
  let moreButtonElement = $state<HTMLButtonElement | null>(null);

  function parseRoute(): ShellDestination {
    const destination = parseShellDestination(window.location.hash);
    if (destination.hash !== window.location.hash) window.location.replace(destination.hash);
    rememberPlace(destination.hash);
    return destination;
  }
  function selectReview(event: MouseEvent): void {
    if (route.name !== "review" || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    closeMore();
    reviewSelection += 1;
  }
  const emptyAddress: WorkspaceAddress = { selection: { kind: "none" }, view: "managers", openFile: null };
  let workspaceRouteAddress = $derived(route.workspace ?? emptyAddress);
  let settingsSection = $derived(route.name === "settings" ? route.params.section as SettingsSection : null);
  let selectedDestination = $derived(settingsSection === "usage" ? "usage" : route.name);
  // The wide layout's places sit in the sidebar's bottom card.
  const desktopFoot = (): HTMLElement | null => document.querySelector<HTMLElement>("[data-stage-bottom-row]");
  let compactFoot = $state<HTMLElement | null>(null);
  let compact = $state(false);

  function closeMore(): void {
    moreOpen = false;
  }

  function toggleMore(): void {
    moreOpen = !moreOpen;
  }

  let lastNavigationFocus: HTMLElement | null = null;
  function onWindowFocusIn(event: FocusEvent): void {
    const element = event.target as HTMLElement;
    if (element === document.body) return;
    lastNavigationFocus = desktopFoot()?.contains(element) || compactFoot?.contains(element) ? element : null;
  }

  function onWindowPointerDown(event: PointerEvent): void {
    const target = event.target as Node;
    if (!desktopFoot()?.contains(target) && !compactFoot?.contains(target)) lastNavigationFocus = null;
    if (
      moreOpen &&
      moreMenuElement &&
      !moreMenuElement.contains(event.target as Node) &&
      !moreButtonElement?.contains(event.target as Node)
    ) {
      closeMore();
    }
  }

  function onWindowKeydown(event: KeyboardEvent): void {
    if (shellBlocked) return;
    if (event.key === "Escape" && moreOpen) {
      event.preventDefault();
      closeMore();
      moreButtonElement?.focus();
    }
  }

  // The keys that work on every page. Pages register their own (lib/keyboard/layer.svelte.ts).
  function toggleOverlay(name: "commands" | "sheet"): void {
    keyboardOverlay.open = keyboardOverlay.open === name ? null : name;
  }
  onMount(() => {
    const stops = [
      installKeyboardLayer(),
      registerShortcut({ id: "commands", run: () => toggleOverlay("commands") }),
      registerShortcut({ id: "sheet", run: () => toggleOverlay("sheet") }),
      // Review, and pressed on Review, back to where the owner was.
      registerShortcut({ id: "review", run: () => { window.location.hash = route.name === "review" ? reviewReturnPlace() : "#/review"; } }),
      registerShortcut({ id: "settings", run: () => { window.location.hash = settingsSection !== null ? returnPlace() : settingsHref(null); } }),
      registerShortcut({ id: "sidebar", available: () => wideLayout.current, run: toggleStageSidebar }),
      registerShortcut({ id: "focus", run: cycleRailFocus }),
      registerShortcut({ id: "box", available: () => pageBox() !== null, run: () => pageBox()?.focus() }),
    ];
    return () => { for (const stop of stops) stop(); };
  });

  onMount(() => {
    const stopHandoff = startUpdateHandoff();
    const bridge = desktopBridge();
    let macOfferTimer: number | undefined;
    if (location.protocol === "panels:" && location.host === "app" && bridge?.macUpdateAvailable) {
      const readMacOffer = () => { void bridge.macUpdateAvailable().then(value => { macAvailable = value; }).catch(() => {}); };
      readMacOffer();
      macOfferTimer = window.setInterval(readMacOffer, 2_000);
    }
    void recoverSavedReviewDecisions();
    const media = window.matchMedia(COMPACT_LAYOUT_MEDIA_QUERY);
    const syncCompact = () => {
      const activeElement = document.activeElement as HTMLElement | null;
      // Hiding a focused control can blur it before the media change is delivered.
      const focusedElement = activeElement === document.body && lastNavigationFocus
        && lastNavigationFocus.getClientRects().length === 0 ? lastNavigationFocus : activeElement;
      const focusedScreen = focusedElement?.closest<HTMLElement>("[data-screen]")?.dataset.screen;
      const restoreFocus = moreOpen || desktopFoot()?.contains(focusedElement) || compactFoot?.contains(focusedElement);
      compact = media.matches;
      moreOpen = false;
      if (restoreFocus) void tick().then(() => {
        let target: HTMLElement | null = null;
        if (focusedScreen === "review") {
          target = Array.from(document.querySelectorAll<HTMLElement>('a[data-screen="review"]')).find(element => element.getClientRects().length > 0) ?? null;
        } else if (!compact && focusedScreen === "workspace") {
          target = document.querySelector<HTMLElement>('.workspace-rail [aria-current="page"]')
            ?? document.querySelector<HTMLElement>(".workspace-rail [data-chief-destination]");
        } else if (!compact && focusedScreen && focusedScreen !== "more") {
          target = desktopFoot()?.querySelector<HTMLElement>(`[data-screen="${focusedScreen}"]`) ?? null;
        }
        (target ?? (compact ? moreButtonElement : desktopFoot()?.querySelector<HTMLElement>("a")))?.focus({ preventScroll: true });
      });
    };
    syncCompact();
    media.addEventListener("change", syncCompact);
    const onHash = () => {
      route = parseRoute();
      closeMore();
    };
    window.addEventListener("hashchange", onHash);
    startChangeStream();
    startReleaseMonitor();
    return () => {
      window.clearInterval(macOfferTimer);
      stopHandoff();
      media.removeEventListener("change", syncCompact);
      window.removeEventListener("hashchange", onHash);
      stopChangeStream();
      stopReleaseMonitor();
    };
  });
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeydown} onfocusin={onWindowFocusIn} />

<div class="shell" inert={shellBlocked} aria-busy={shellBlocked}>
  <main class="shell-content">
    <BoardRoute address={workspaceRouteAddress} place={route.hash} externalPane={route.name === "workspace" ? undefined : destinationPane} {railStatus}
      {reviewCount} unreachable={update.state === "unreachable" || update.state === "offline"} onReview={route.name === "review"} {selectReview} {settingsSection} />
  </main>
  <!-- Phone: the card stands on the page, the stage gap above the bar. -->
  <div class="compact-status">{@render updateCard()}</div>
  {#if moreOpen}<button type="button" class="compact-scrim" aria-label="Close navigation menu" onclick={closeMore} in:arrive={{ from: { opacity: 0 } }} out:leave={{ to: { opacity: 0 }, spring: "move" }}></button>{/if}
  <nav class="compact-bar workspace-mobile-nav" aria-label="Destinations" bind:this={compactFoot}>
    {#if moreOpen}
      <div class="destination-sheet" bind:this={moreMenuElement} id="destination-sheet" data-shell-more-menu in:arrive={{ from: { opacity: 0, y: 16 } }} out:leave={{ to: { opacity: 0, y: 16 }, spring: "move" }}>
        <div class="sheet-grab" aria-hidden="true"></div>
        {#each ["System"] as group}
          <div class="sheet-group">{group}</div>
          {#each SHEET_DESTINATIONS.filter(destination => destination.group === group) as destination}
            <a class="sheet-item" href={destination.href} aria-current={selectedDestination === destination.key ? "page" : undefined}><DestinationIcon name={destination.key} />{destination.label}</a>
          {/each}
        {/each}
      </div>
    {/if}
    <div class="compact-bar-row">
      <a href="#/review" class="bar-item" data-screen="review" onclick={selectReview} aria-current={selectedDestination === "review" ? "page" : undefined}>Review<span class="count-badge" data-review-badge class:hidden={reviewCount === 0}>{reviewCount > 0 ? reviewCount : ""}</span></a>
      <a href="#/workspace" class="bar-item" data-screen="workspace" aria-current={selectedDestination === "workspace" ? "page" : undefined}>Workspace</a>
      <button type="button" class="bar-item" data-screen="more" bind:this={moreButtonElement} aria-expanded={moreOpen} aria-controls="destination-sheet" onclick={toggleMore}>More <span class="bar-caret" aria-hidden="true">▾</span></button>
    </div>
  </nav>
</div>

<UpdatePause covered={!!cover || coverOnScreen} />
<UpdateConfirm bind:this={confirmDialog} onconfirm={(status) => { if (status) void runUpdate(confirmAction, status); }} />
<UpdateCover view={cover} boot={coverBoot} error={updateError} onretry={() => void runUpdate("retry")} oncontinue={continueAfterFailure}
  onhidden={() => { if (!cover) { coverOnScreen = false; coverBoot = false; } }} />
<LinkHover />
<CommandMenu place={route.name === "review" ? "review" : settingsSection !== null ? "settings" : "other"} />
<ShortcutSheet />
<ShortcutTooltip />

<!-- The desktop card sits at the foot of the list, over the bottom card. Phone has its own above the bar. -->
{#snippet railStatus()}
  {@render updateCard()}
{/snippet}

{#snippet updateCard()}
  <ShellStatus connectionState={$shownConnection} navigationHealth={navigation.state.health}
    showsSavedSession={$savedSessionOnScreen} status={updates.data} presentation={update.state} blocked={shellBlocked}
    actionError={updateError} version={desktopVersion}
    oninstall={openUpdate}
    onretry={retryFromCard} />
{/snippet}

{#snippet destinationPane()}
  {#key route.key}
    <div class="destination-pane" class:destination-pane--document={!["review", "preview"].includes(route.name)} class:screen-enter={true}>
      {#snippet selectedRoute()}
        {#if route.name === "review"}
          {#await import("./routes/ReviewRoute.svelte") then view}<view.default selection={reviewSelection} />{:catch error}<ErrorLine {error} />{/await}
        {:else if route.name === "settings"}
          <!-- A phone's first Settings screen is the section list; the wide layout opens it in the sidebar. -->
          {#if compact && route.params.chosen !== "true"}<SettingsSectionList section={null} page />
          {:else}{#await import("./routes/SettingsRoute.svelte") then view}<view.default section={route.params.section as SettingsSection} detail={route.params.detail ?? null} />{:catch error}<ErrorLine {error} />{/await}{/if}
        {:else if route.name === "preview"}
          {#await import("./routes/FilePreviewRoute.svelte") then view}<view.default />{:catch error}<ErrorLine {error} />{/await}
        {:else}<div class="quiet-line">no such screen</div>{/if}
      {/snippet}
      {#if routeModule}<LazyRegion promise={routeModule} shape={routeShape} layout="fill">{@render selectedRoute()}</LazyRegion>{:else}{@render selectedRoute()}{/if}
    </div>
  {/key}
{/snippet}

<style>
  .shell-content :global(.board-workspace-right) { transition: opacity var(--motion-slow) var(--motion-ease); }
  /* A read that fails while Panels restarts is the update, which the card already says. */
  @media (prefers-reduced-motion: reduce) {
    .shell-content :global(.board-workspace-right) { transition: none; }
  }
</style>
