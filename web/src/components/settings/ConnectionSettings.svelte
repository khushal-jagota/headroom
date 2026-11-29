<script lang="ts">
  import { onMount } from "svelte";
  import { fetchJson } from "../../lib/api";
  import { mutateJson } from "../../lib/mutate";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import SettingsRow from "./SettingsRow.svelte";

  /* Outside accounts that every agent on every machine uses through the home. The home keeps
     each login in its sealed key store and renews it. No machine holds one. */
  type Accounts = { accounts: { email: string; connected_at: number }[]; client_saved: boolean; redirect_uri: string | null };
  let google = $state<Accounts | null>(null);
  let error = $state<string | null>(null);
  let busy = $state<string | null>(null);

  async function load(): Promise<void> {
    try { google = await fetchJson<Accounts>("/api/google-accounts"); error = null; }
    catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
  }
  onMount(() => { void load(); });

  async function connect(): Promise<void> {
    busy = "connect"; error = null;
    try {
      const { url } = await mutateJson<{ url: string }>("/api/google-accounts/sign-in", { method: "POST", body: {} });
      // Google's consent screen returns to the home, which comes back here.
      window.location.assign(url);
    } catch (cause) { error = cause instanceof Error ? cause.message : String(cause); busy = null; }
  }
  async function disconnect(email: string): Promise<void> {
    busy = email; error = null;
    try {
      const answer = await mutateJson<{ revoked_at_google: boolean }>(`/api/google-accounts/${encodeURIComponent(email)}`, { method: "DELETE" });
      await load();
      if (!answer.revoked_at_google) error = `Disconnected ${email} here, but Google did not confirm the revoke. Remove Panels' access at myaccount.google.com/permissions.`;
    }
    catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
    finally { busy = null; }
  }
</script>

<SettingsPage title="Connections">
  <SettingsSection first title="Google accounts" note="Agents read and send Gmail through Panels. The home keeps each login and renews it, so one sign-in works for every agent on every machine.">
    {#if google}
      {#each google.accounts as account (account.email)}
        <SettingsRow label={account.email} description="Gmail · read and send" rowId={`connections:${account.email}`}>
          {#snippet control()}<button type="button" class="button button--secondary" disabled={busy !== null} onclick={() => void disconnect(account.email)}>{busy === account.email ? "Disconnecting…" : "Disconnect"}</button>{/snippet}
        </SettingsRow>
      {/each}
      <SettingsRow label="Connect a Google account" description={google.client_saved ? "Opens Google's consent screen in this tab." : "First save your Google sign-in client as the key google_oauth_client, with the fields client_id and client_secret."}>
        {#snippet control()}<button type="button" class="button button--primary" disabled={busy !== null || !google?.client_saved} onclick={() => void connect()}>{busy === "connect" ? "Opening…" : "Connect"}</button>{/snippet}
      </SettingsRow>
      {#if google.redirect_uri}
        <SettingsRow label="Return address for Google" description={google.redirect_uri} />
      {/if}
    {/if}
    {#if error}<p class="connection-error" role="alert">{error}</p>{/if}
  </SettingsSection>
</SettingsPage>

<style>
  .connection-error { margin:var(--space-2) 0 0; color:var(--tone-danger, #b42318); }
</style>
