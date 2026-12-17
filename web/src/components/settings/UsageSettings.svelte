<script lang="ts">
  // Usage, a Settings section: recorded tokens and cost on every machine, and each account's
  // limits. Svelte/query translation of T3 mobile UsageRouteScreen and runtime/state/usage.
  import { onMount } from "svelte";
  import { createQueries, createQuery, useQueryClient } from "@tanstack/svelte-query";
  import { shownReadError } from "../../lib/connectionSign";
  import SkeletonRegion from "../SkeletonRegion.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import UsageHeader from "../usage/UsageHeader.svelte";
  import UsageActions from "../usage/UsageActions.svelte";
  import RecordedUsage from "../usage/RecordedUsage.svelte";
  import UsageLedger from "../usage/UsageLedger.svelte";
  import type { UsageTab } from "../../lib/usageAddress";
  import { queries } from "../../lib/queryCatalogue";
  import { type UsageDays } from "../../lib/conversation/recordedUsageWire";
  import { observedLine, refreshUsageAccounts } from "../../lib/usage/usageAccounts";
  import { refreshUsage } from "../../lib/usage/usage";
  import { makeWindow } from "../../lib/usage/usageFormat";
  import { mergeUsageSummaries, type MachineUsage } from "../../lib/usage/usageMerge";
  let { tab = "limits" }: { tab?: UsageTab } = $props();
  const queryClient = useQueryClient();
  const machines = createQuery(() => queries.machines());
  const driversQuery = createQuery(() => queries.drivers());
  // Usage names, colours and stacking come from the driver list, so the usage body waits
  // for it. A failed list falls back to each key's own name and the neutral colour.
  const drivers = $derived(driversQuery.data?.drivers ?? (driversQuery.isError ? [] : undefined));
  let days = $state<UsageDays>(1);
  let windowSelection = $state(makeWindow(1, new Date(), "hour"));
  let providerSelection = $state<string[] | null>(null);
  // Tokens and Cost add every machine's recorded usage. The home read never waits for
  // the machine list or a joined machine; each joined answer joins the totals as it lands.
  const recordedTab = $derived(tab === "tokens" || tab === "cost");
  const homeMachine = $derived(machines.data?.machines.find(item => item.is_home));
  const joinedMachines = $derived(machines.data?.machines.filter(item => !item.is_home) ?? []);
  const recorded = createQuery(() => ({ ...queries.recordedUsage(windowSelection), enabled: recordedTab, retry: false }));
  const joinedRecorded = createQueries(() => ({ queries: joinedMachines.map(item => ({
    // The machine list polls. A failed machine is asked again on Refresh, not on each poll.
    ...queries.recordedUsage(windowSelection, item.machine_id), enabled: recordedTab, retryOnMount: false })) }));
  const merged = $derived(mergeUsageSummaries([
    ...(recorded.data ? [{ machineId: homeMachine?.machine_id ?? "", name: homeMachine?.name ?? "", isHome: true, summary: recorded.data }] : []),
    ...joinedMachines.flatMap((item, index): MachineUsage[] => {
      const summary = joinedRecorded[index]?.data;
      return summary ? [{ machineId: item.machine_id, name: item.name, isHome: false, summary }] : [];
    }),
  ]));
  const summary = $derived(merged?.summary ?? null);
  const machineNotices = $derived(joinedMachines.flatMap((item, index) => {
    const read = joinedRecorded[index];
    if (!read || !shownReadError(read.error, read.data !== undefined)) return [];
    return [{ machineId: item.machine_id, text: read.data
      ? `${item.name} could not refresh. ${read.error?.message} Showing its saved totals.`
      : `${item.name} is not in these totals. ${read.error?.message}` }];
  }));
  // Limits belong to provider accounts, not machines: the server reads them by account.
  const limits = createQuery(() => ({ ...queries.usageAccounts(), enabled: tab === "limits" }));
  const providerKeys = $derived([...new Set(summary?.sources.map(source => source.fingerprint.provider) ?? [])]);
  const selectedProviders = $derived(providerSelection === null ? providerKeys : providerKeys.filter(provider => providerSelection?.includes(provider)));
  let refreshing = $state(false);
  let refreshError = $state<string | null>(null);
  let now = $state(Date.now());
  function selectWindow(value: UsageDays) {
    days = value;
    windowSelection = makeWindow(value, new Date(), value === 1 ? "hour" : "day");
  }
  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    refreshError = null;
    try {
      if (tab === "limits") {
        // The one refresh. The ledger follows each account as its machines answer.
        await refreshUsageAccounts();
        await limits.refetch();
      } else {
        const nextWindow = makeWindow(days, new Date(), days === 1 ? "hour" : "day");
        await refreshUsage(async () => {
          // Fetch before selecting the window so its observer reuses this result.
          // A joined machine rescans alongside and never holds the home answer back.
          for (const item of joinedMachines)
            void queryClient.prefetchQuery({ ...queries.recordedUsage(nextWindow, item.machine_id), staleTime: 0 });
          await queryClient.fetchQuery({ ...queries.recordedUsage(nextWindow), staleTime: 0 });
          windowSelection = nextWindow;
        });
      }
      now = Date.now();
    } catch (problem) {
      refreshError = problem instanceof Error ? problem.message : "Usage could not refresh.";
    } finally { refreshing = false; }
  }
  onMount(() => { const timer = setInterval(() => now = Date.now(), 60_000); return () => clearInterval(timer); });
</script>
<SettingsPage title="Usage">
  {#snippet lineControls()}
    <UsageActions {tab} {providerKeys} {selectedProviders} busy={tab === "limits" ? refreshing || limits.data?.refresh.running === true : refreshing || recorded.isFetching} {drivers}
      onProviders={value => providerSelection = value} onRefresh={() => void refresh()} />
  {/snippet}
  {#snippet sub()}<UsageHeader {tab} {days} onDays={selectWindow} />{/snippet}
<section class="usage-settings" data-screen="usage">
    {#if refreshError}<p class="error" role="alert">{refreshError}</p>{/if}
    {#if tab === "limits"}
      {#if shownReadError(limits.error, limits.data !== undefined)}<p class="error" role="alert">Could not read limits. {limits.data ? "Showing the last figures." : ""}</p>{/if}
      <p class="observed" aria-live="polite" title={limits.data?.observed_at && !limits.data.refresh.running ? new Date(limits.data.observed_at).toLocaleString() : undefined}>{limits.data ? observedLine(limits.data, now) : ""}</p>
      <SkeletonRegion shape="rows" loading={drivers === undefined || (limits.isPending && !limits.error)} loadingText="Reading subscription limits…">
        {#if drivers !== undefined && limits.data}<UsageLedger accounts={limits.data.accounts} {drivers} {now} />{/if}
      </SkeletonRegion>
    {:else}
      {#if recorded.error}<p class="error" role="alert">Usage unavailable{recorded.data ? " · showing saved totals" : ""}</p>{/if}
      {#each machineNotices as notice (notice.machineId)}<p class="error" role="alert">{notice.text}</p>{/each}
      <SkeletonRegion shape="rows" loading={drivers === undefined || (recorded.isPending && !summary && !recorded.error)} loadingText="Scanning provider transcripts…">
        {#if summary && drivers !== undefined}<RecordedUsage {summary} sources={merged?.sources} input={windowSelection} providers={selectedProviders} metric={tab} {drivers} />{/if}
      </SkeletonRegion>
    {/if}
</section>
</SettingsPage>
<style>
  .observed { margin:0 0 var(--space-3); min-height:1.4em; color:var(--tone-tertiary); font-size:var(--type-small); font-variant-numeric:tabular-nums; }
  .error { color:var(--accent-error); font-size:var(--type-body); }
</style>
