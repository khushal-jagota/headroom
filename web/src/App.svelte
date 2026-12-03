<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "./lib/queryCatalogue";
  import { COMPACT_LAYOUT_MEDIA_QUERY } from "./lib/compactLayout";
  import LazyRegion from "./components/LazyRegion.svelte";
  import { cachedImport } from "./lib/lazyViews";
  import ErrorLine from "./components/ErrorLine.svelte";
  import { onMount, tick } from "svelte";
  import { recoverSavedReviewDecisions } from "./lib/review/decision";
  import { provideNavigationApplication } from "./lib/navigation/application.svelte";
  import { startChangeStream, stopChangeStream } from "./lib/changeStream";
  import { connectionStatus } from "./lib/liveSocket";
  import { releaseState, observeRunningAppSha, requestReleaseReload, startReleaseMonitor, stopReleaseMonitor } from "./lib/releaseMonitor";
  import type { WorkspaceAddress } from "./lib/workspaceAddress";
  import type { UsageTab } from "./lib/usageAddress";
  import BoardRoute from "./routes/BoardRoute.svelte";
  import ShellStatus from "./components/ShellStatus.svelte";
  import UpdatePause from "./components/UpdatePause.svelte";
  import LinkHover from "./components/LinkHover.svelte";
  import { observeUpdateAdmission, updatePause } from "./lib/updates/writePause";
  import { isUpdateScreenReplacement, startUpdateHandoff, recoverUpdateWrites } from "./lib/updates/handoff";
  import { atUpdateDeadline } from "./lib/updates/deadline";
  import { UPDATE_RECOVERY_POLL_MS } from "./lib/updates/config";
  import { updateConfirmationUntil, updateNeedsPolling, updatePresentation } from "./lib/updates/logic/presentation";
  import { settleUpdateStarting, updateStarting } from "./lib/updates/api";
  import { mutateJson } from "./lib/mutate";
  import { savedSessionOnScreen } from "./lib/savedSession";

  import { parseShellDestination, type ShellDestination } from "./lib/shellDestination";
  import { SHELL_DESTINATIONS } from "./lib/shellDestinations";
  import { keyTogglesRailFocus, railFocus, setRailFocus } from "./lib/railFocus.svelte";
  import { rememberPlace } from "./lib/settings/returnPlace";
  import { clearSettingsSearch } from "./lib/settings/search.svelte";
  import type { SettingsSection } from "./lib/settings/address";
  import SettingsRail from "./components/settings/SettingsRail.svelte";
  // VPS lives in Settings (owner): the dock and the More sheet no longer list it; #/vps still opens it.
  const DOCK_DESTINATIONS = SHELL_DESTINATIONS.filter(destination => destination.key !== "vps");
  import DestinationIcon from "./components/DestinationIcon.svelte";
  import WindowTopRow from "./components/desktopWindow/WindowTopRow.svelte";
  // Capture shortcuts before bubble listeners. Inert does not stop window listeners.
  const blockUpdateKeys = (event: KeyboardEvent): void => {
    if (!$updatePause.blocked) return;
    event.preventDefault();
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

  const pausedForPolling = $derived($updatePause.blocked);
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
  let updateClock = $state(Date.now());
  $effect(() => {
    const status = updates.data;
    updates.dataUpdatedAt;
    observeRunningAppSha(status?.app_sha ?? null);
    settleUpdateStarting(status);
    updateClock = Date.now();
    const resume = observeUpdateAdmission(status, $releaseState.pageBehindServer, isUpdateScreenReplacement());
    if (resume === "reload") requestReleaseReload();
    else if (resume === "recover") void recoverUpdateWrites(status!.app_sha);
  });
  // Advance either deadline even when no more changes arrive from the home.
  $effect(() => {
    const deadline = updateConfirmationUntil(updates.data) ?? Date.parse(updates.data?.deadline_at ?? "");
    if (!Number.isFinite(deadline) || deadline <= Date.now()) return;
    return atUpdateDeadline(deadline, () => { updateClock = Date.now(); });
  });
  const update = $derived(updatePresentation({ status: updates.data, connection: $connectionStatus,
    pageIsBehind: $releaseState.pageBehindServer, starting: $updateStarting !== null, now: updateClock }));
  let route = $state<ShellDestination>(parseRoute());
  const routeModule = $derived.by(() => {
    switch (route.name) {
      case "review": return cachedImport("./ReviewRoute.svelte", () => import("./routes/ReviewRoute.svelte"));
      case "goals": return cachedImport("./GoalsRoute.svelte", () => import("./routes/GoalsRoute.svelte"));
      case "settings": return cachedImport("./SettingsRoute.svelte", () => import("./routes/SettingsRoute.svelte"));
      case "backends": return cachedImport("./BackendsRoute.svelte", () => import("./routes/BackendsRoute.svelte"));
      case "preview": return cachedImport("./FilePreviewRoute.svelte", () => import("./routes/FilePreviewRoute.svelte"));
      default: return null;
    }
  });
  let routeShape = $derived(route.name === "review" ? "block" as const
    : ["goals", "backends"].includes(route.name) ? "rows" as const : "document" as const);

  let moreOpen = $state(false);
  let moreMenuElement = $state<HTMLDivElement | null>(null);
  let moreButtonElement = $state<HTMLButtonElement | null>(null);

  function parseRoute(): ShellDestination {
    const destination = parseShellDestination(window.location.hash);
    if (destination.hash !== window.location.hash) window.location.replace(destination.hash);
    rememberPlace(destination.hash);
    return destination;
  }
  const emptyAddress: WorkspaceAddress = { selection: { kind: "none" }, view: "managers", openFile: null };
  let workspaceRouteAddress = $derived(route.workspace ?? emptyAddress);
  let selectedDestination = $derived(route.name === "backends" ? "usage" : route.name === "workspace" ? route.workspace?.selection.kind === "utility" ? route.workspace.selection.utility : "workspace" : route.name);
  let desktopFoot = $state<HTMLElement | null>(null);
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
    lastNavigationFocus = desktopFoot?.contains(element) || compactFoot?.contains(element) ? element : null;
  }

  function onWindowPointerDown(event: PointerEvent): void {
    const target = event.target as Node;
    if (!desktopFoot?.contains(target) && !compactFoot?.contains(target)) lastNavigationFocus = null;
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
    if ($updatePause.blocked) return;
    if (keyTogglesRailFocus(event)) {
      event.preventDefault();
      setRailFocus(!railFocus.on);
      return;
    }
    if (event.key === "Escape" && moreOpen) {
      closeMore();
      moreButtonElement?.focus();
    }
  }

  onMount(() => {
    const stopHandoff = startUpdateHandoff();
    void recoverSavedReviewDecisions();
    const media = window.matchMedia(COMPACT_LAYOUT_MEDIA_QUERY);
    const syncCompact = () => {
      const activeElement = document.activeElement as HTMLElement | null;
      // Hiding a focused control can blur it before the media change is delivered.
      const focusedElement = activeElement === document.body && lastNavigationFocus
        && lastNavigationFocus.getClientRects().length === 0 ? lastNavigationFocus : activeElement;
      const focusedScreen = focusedElement?.closest<HTMLElement>("[data-screen]")?.dataset.screen;
      const restoreFocus = moreOpen || desktopFoot?.contains(focusedElement) || compactFoot?.contains(focusedElement);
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
          target = desktopFoot?.querySelector<HTMLElement>(`[data-screen="${focusedScreen}"]`) ?? null;
        }
        (target ?? (compact ? moreButtonElement : desktopFoot?.querySelector<HTMLElement>("a")))?.focus({ preventScroll: true });
      });
    };
    syncCompact();
    media.addEventListener("change", syncCompact);
    const onHash = () => {
      clearSettingsSearch();
      route = parseRoute();
      closeMore();
    };
    window.addEventListener("hashchange", onHash);
    startChangeStream();
    startReleaseMonitor();
    return () => {
      stopHandoff();
      media.removeEventListener("change", syncCompact);
      window.removeEventListener("hashchange", onHash);
      stopChangeStream();
      stopReleaseMonitor();
    };
  });
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeydown} onfocusin={onWindowFocusIn} />

<div class="shell" inert={$updatePause.blocked} aria-busy={$updatePause.blocked}>
  <!-- The desktop window's top row; nothing in a browser. -->
  <WindowTopRow {reviewCount} unreachable={update.state === "unreachable" || update.state === "offline"} />
  <main class="shell-content" class:update-dimmed={update.dimmed} class:update-in-progress={update.state === "updating"}>
    <BoardRoute address={workspaceRouteAddress} externalPane={route.name === "workspace" ? undefined : destinationPane} railFoot={foot} {railStatus}
      settingsRail={route.name === "settings" ? settingsRail : undefined} settingsInSection={route.params.chosen === "true"} />
  </main>
  {#if moreOpen}<button type="button" class="compact-scrim" aria-label="Close navigation menu" onclick={closeMore}></button>{/if}
  <nav class="compact-bar workspace-mobile-nav" aria-label="Destinations" bind:this={compactFoot}>
    {#if moreOpen}
      <div class="destination-sheet" bind:this={moreMenuElement} id="destination-sheet" data-shell-more-menu>
        <div class="sheet-grab" aria-hidden="true"></div>
        {#each ["Work", "System"] as group}
          {#if group === "System"}<div class="sheet-divider"></div>{/if}
          <div class="sheet-group">{group}</div>
          {#each DOCK_DESTINATIONS.filter(destination => destination.group === group) as destination}
            <a class="sheet-item" href={destination.href} aria-current={selectedDestination === destination.key ? "page" : undefined}><DestinationIcon name={destination.key} />{destination.label}</a>
          {/each}
        {/each}
      </div>
    {/if}
    <ShellStatus connectionState={$connectionStatus} navigationHealth={navigation.state.health} showsSavedSession={$savedSessionOnScreen} status={updates.data} presentation={update.state} />
    <div class="compact-bar-row">
      <a href="#/review" class="bar-item" data-screen="review" aria-current={selectedDestination === "review" ? "page" : undefined}>Review<span class="count-badge" data-review-badge class:hidden={reviewCount === 0}>{reviewCount > 0 ? reviewCount : ""}</span></a>
      <a href="#/workspace" class="bar-item" data-screen="workspace" aria-current={selectedDestination === "workspace" ? "page" : undefined}>Workspace</a>
      <button type="button" class="bar-item" data-screen="more" bind:this={moreButtonElement} aria-expanded={moreOpen} aria-controls="destination-sheet" onclick={toggleMore}>More <span class="bar-caret" aria-hidden="true">▾</span></button>
    </div>
  </nav>
</div>

<UpdatePause />
<LinkHover />

{#snippet foot()}
  <div class="rail-foot" bind:this={desktopFoot}>
    <nav class="rail-utilities workspace-utility-nav" aria-label="Destinations">
      {#each DOCK_DESTINATIONS as destination}
        <a href={destination.href} class="utility" data-screen={destination.key} aria-label={destination.label} aria-current={selectedDestination === destination.key ? "page" : undefined}>
          <DestinationIcon name={destination.key} />
          {#if destination.key === "review"}<span class="count-badge" data-review-badge class:hidden={reviewCount === 0}>{reviewCount > 0 ? reviewCount : ""}</span>{/if}
          <span class="utility-label">{destination.label}</span>
        </a>
      {/each}
    </nav>
    <!-- Focus (owner): the sidebar shows only what needs you while it is on. -->
    <button type="button" class="focus-switch" role="switch" aria-checked={railFocus.on} aria-label="Focus" aria-keyshortcuts="Shift+F" title="Focus (Shift+F)" onclick={() => setRailFocus(!railFocus.on)}>
      <span class="focus-switch-track" aria-hidden="true"><span class="focus-switch-knob"></span></span>
      <span class="utility-label">Focus</span>
    </button>
  </div>
{/snippet}

<!-- Settings takes the workspace rail's place while it is open. -->
{#snippet settingsRail()}
  <SettingsRail section={route.params.section as SettingsSection} />
{/snippet}

<!-- The desktop card sits between the active work and Settled. Phone has its own above the bar. -->
{#snippet railStatus()}
  <ShellStatus connectionState={$connectionStatus} navigationHealth={navigation.state.health} showsSavedSession={$savedSessionOnScreen} status={updates.data} presentation={update.state} />
{/snippet}

{#snippet destinationPane()}
  {#key route.key}
    <div class="destination-pane" data-utility-scroll class:destination-pane--document={!["review", "preview"].includes(route.name)} class:screen-enter={true}>
      {#snippet selectedRoute()}
        {#if route.name === "review"}
          {#await import("./routes/ReviewRoute.svelte") then view}<view.default />{:catch error}<ErrorLine {error} />{/await}
        {:else if route.name === "goals"}
          {#await import("./routes/GoalsRoute.svelte") then view}<view.default />{:catch error}<ErrorLine {error} />{/await}
        {:else if route.name === "settings"}
          {#await import("./routes/SettingsRoute.svelte") then view}<view.default section={route.params.section as SettingsSection} detail={route.params.detail ?? null} />{:catch error}<ErrorLine {error} />{/await}
        {:else if route.name === "backends"}
          {#await import("./routes/BackendsRoute.svelte") then view}<view.default tab={route.params.tab as UsageTab} />{:catch error}<ErrorLine {error} />{/await}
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
  .shell-content.update-dimmed :global(.board-workspace-right) { opacity: .5; }
  /* A read that fails while Panels restarts is the update, which the card already says. */
  .shell-content.update-in-progress :global(.board-workspace-right .error-line) { visibility: hidden; }
  @media (prefers-reduced-motion: reduce) {
    .shell-content :global(.board-workspace-right) { transition: none; }
  }
</style>
