<script lang="ts">
  /** Usage in the sidebar's bottom card: each account, its limits as bars, and the percent
   *  left, with the one refresh in its header. It reads the same server reading as the Usage
   *  section in Settings and starts the same refresh; the plan, the account label and the
   *  reset times stay there. */
  import KeyCaps from "../keyboard/KeyCaps.svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import RefreshIcon from "../RefreshIcon.svelte";
  import { queries } from "../../lib/queryCatalogue";
  import { refreshUsageAccounts } from "../../lib/usage/usageAccounts";
  import { usageSourceColor, usageSourceLabel } from "../../lib/usage/usageProviders";
  import { remainingPercent, usageIsNearlySpent } from "../../lib/conversation/usagePresentation";

  const limits = createQuery(() => queries.usageAccounts());
  const drivers = createQuery(() => queries.drivers());
  let starting = $state(false);
  let refreshError = $state<string | null>(null);
  const busy = $derived(starting || limits.data?.refresh.running === true);

  async function refresh(): Promise<void> {
    if (busy) return;
    starting = true;
    refreshError = null;
    // The refresh answers at once, as its run starts; each account follows as it answers.
    try { await refreshUsageAccounts(); await limits.refetch(); }
    catch (problem) { refreshError = problem instanceof Error ? problem.message : "Usage could not refresh."; }
    finally { starting = false; }
  }
</script>

<div class="usage-card" data-usage-card>
  <div class="stage-drawer-head">
    <span>Usage</span>
    <!-- Its key, faint, as the Review place carries ⌘I. -->
    <span class="usage-card-key"><KeyCaps id="usage" faint /></span>
    <button type="button" class="usage-card-refresh" aria-label="Refresh usage" title="Refresh" aria-busy={busy} disabled={busy} onclick={() => void refresh()} data-usage-card-refresh><RefreshIcon spinning={busy} /></button>
  </div>
  {#if refreshError}<p class="usage-card-note" role="alert">{refreshError}</p>{/if}
  {#if limits.data}
    {#each limits.data.accounts as account (account.account_key)}
      <section class="usage-card-account" class:is-reading={account.checking} style:--account-color={usageSourceColor(account.backend_key, drivers.data?.drivers)} data-usage-card-account={account.backend_key} aria-busy={account.checking}>
        <div class="usage-card-name">{usageSourceLabel(account.backend_key, drivers.data?.drivers)}</div>
        {#if account.observed_at === null || !account.windows.length}
          <p class="usage-card-note">{account.checking ? "Reading…" : "No figures yet."}</p>
        {:else}
          {#each account.windows as window (window.id)}
            {@const left = remainingPercent(window.used_percent)}
            <div class="usage-card-window" class:is-spent={!account.checking && usageIsNearlySpent(window.used_percent)}>
              <span class="usage-card-label">{window.label}</span>
              <span class="usage-card-meter" role="meter" aria-label={`${window.label} remaining`} aria-valuemin="0" aria-valuemax="100" aria-valuenow={left}><span class="usage-card-fill" style:width={`${left}%`}></span></span>
              <b>{left}% left</b>
            </div>
          {/each}
        {/if}
      </section>
    {:else}
      <p class="usage-card-note">No account reports limits yet.</p>
    {/each}
  {:else if limits.error}
    <p class="usage-card-note" role="alert">Could not read limits.</p>
  {:else}
    <p class="usage-card-note">Reading limits…</p>
  {/if}
</div>

<style>
  .usage-card-key { display:flex; margin-left:auto; margin-right:var(--space-2); }
  .usage-card { padding-bottom:var(--space-1); }
  .usage-card-refresh { display:grid; place-items:center; width:24px; height:24px; margin-right:-4px; padding:0; border:0; border-radius:6px; background:none; color:var(--tone-secondary); cursor:pointer; transition:background var(--motion-fast) var(--motion-ease); }
  .usage-card-refresh:hover:not(:disabled) { background:var(--surface-hover); color:var(--tone-strong); }
  .usage-card-refresh:disabled { cursor:default; color:var(--tone-strong); }
  .usage-card-refresh:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:0; }
  .usage-card-account { padding:2px var(--rail-pad) var(--space-2); }
  .usage-card-account + .usage-card-account { border-top:var(--border-hairline) solid var(--border-color); padding-top:var(--space-2); }
  .usage-card-name { font-size:var(--type-row); font-weight:var(--weight-title); line-height:24px; color:var(--tone-strong); }
  .usage-card-window { display:grid; grid-template-columns:58px minmax(0,1fr) 62px; align-items:center; gap:10px; height:24px; font-size:var(--type-small); color:var(--tone-secondary); }
  .usage-card-label { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .usage-card-window b { text-align:right; font-weight:500; color:var(--tone-strong); font-variant-numeric:tabular-nums; white-space:nowrap; transition:color var(--motion-fast) var(--motion-ease); }
  .usage-card-meter { position:relative; height:4px; border-radius:var(--radius-pill); background:var(--surface-recessed); overflow:hidden; }
  .usage-card-fill { position:absolute; inset:0 auto 0 0; border-radius:inherit; background:var(--account-color); transition:opacity var(--motion-base) var(--motion-ease); }
  .is-spent b { color:var(--accent-error); }
  .is-spent .usage-card-fill { background:var(--accent-error); }
  .is-reading b { color:var(--tone-tertiary); }
  .is-reading .usage-card-fill { opacity:0; }
  .is-reading .usage-card-meter::after { content:""; position:absolute; inset:0; width:36%; background:linear-gradient(90deg, transparent, rgb(255 255 255 / 16%), transparent); animation:usage-card-sweep 1.2s var(--motion-ease) infinite; }
  @keyframes usage-card-sweep { from { transform:translateX(-100%); } to { transform:translateX(280%); } }
  .usage-card-note { margin:0; padding:2px var(--rail-pad) var(--space-2); font-size:var(--type-small); color:var(--tone-tertiary); }
  @media (prefers-reduced-motion: reduce) { .is-reading .usage-card-meter::after { animation:none; } }
</style>
