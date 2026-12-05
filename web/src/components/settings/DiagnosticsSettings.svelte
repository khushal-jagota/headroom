<script lang="ts">
  import VpsPage from "../vps/VpsPage.svelte";
  import SettingsPage from "./SettingsPage.svelte";

  /* The home machine's diagnostics: the VPS page, with its freshness status and window
     control in the title row. */
</script>

<VpsPage>
  {#snippet frame(controls, body)}
    <SettingsPage title="Diagnostics" actions={controls}>{@render body()}</SettingsPage>
  {/snippet}
</VpsPage>
