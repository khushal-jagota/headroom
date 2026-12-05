<script lang="ts">
  // Usage's tabs, and the period for Tokens and Cost, under the page title.
  import type { UsageDays } from "../../lib/conversation/recordedUsageWire";
  import { settingsHref } from "../../lib/settings/address";
  import type { UsageTab } from "../../lib/usageAddress";
  const USAGE_PERIODS = [{ days: 1, label: "24h" }, { days: 7, label: "7d" }, { days: 30, label: "30d" }, { days: 90, label: "90d" }] as const;
  const TABS: readonly { tab: UsageTab; label: string }[] = [{ tab: "tokens", label: "Tokens" }, { tab: "cost", label: "Cost" }, { tab: "limits", label: "Limits" }];
  let { tab, days, onDays }: { tab: UsageTab; days: UsageDays; onDays: (days: UsageDays) => void } = $props();
</script>
<header class="usage-header">
  <nav class="segmented metrics" aria-label="Usage tabs">
    {#each TABS as item (item.tab)}
      <a class="segmented-option" href={settingsHref("usage", item.tab)} aria-current={tab === item.tab ? "page" : undefined}>{item.label}</a>
    {/each}
  </nav>
  {#if tab !== "limits"}
    <div class="segmented periods" role="group" aria-label="Usage period">
      {#each USAGE_PERIODS as period}
        <button class="segmented-option" aria-pressed={days === period.days} onclick={() => onDays(period.days)}>{period.label}</button>
      {/each}
    </div>
  {/if}
</header>
<style>
  .usage-header { display:flex; justify-content:space-between; align-items:center; gap:var(--space-3); flex-wrap:wrap; margin-bottom:var(--page-block-gap); }
  .metrics a { text-decoration:none; }
  a:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:var(--space-1); }
</style>
