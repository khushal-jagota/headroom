<script lang="ts">
  import type { SettingsSection } from "../lib/settings/address";
  import AppearanceSettings from "../components/settings/AppearanceSettings.svelte";
  import NotificationSettings from "../components/settings/NotificationSettings.svelte";
  import AgentSettings from "../components/settings/AgentSettings.svelte";
  import WorkerSettings from "../components/settings/WorkerSettings.svelte";
  import UsageSettings from "../components/settings/UsageSettings.svelte";
  import MachineSettings from "../components/settings/MachineSettings.svelte";
  import BackendSettings from "../components/settings/BackendSettings.svelte";
  import DiagnosticsSettings from "../components/settings/DiagnosticsSettings.svelte";
  import { parseUsageSelection } from "../lib/usageAddress";

  /* The Settings page. Its section list opens in the sidebar's bottom card. */
  let { section = "notifications", detail = null }: { section?: SettingsSection; detail?: string | null } = $props();
</script>

<div class="settings-screen" data-screen="settings" data-settings-section={section}>
  {#if section === "appearance"}<AppearanceSettings />
  {:else if section === "notifications"}<NotificationSettings />
  {:else if section === "agents"}<AgentSettings {detail} />
  {:else if section === "workers"}<WorkerSettings {detail} />
  {:else if section === "usage"}<UsageSettings tab={parseUsageSelection(detail ? [detail] : [])?.tab ?? "limits"} />
  {:else if section === "machines"}<MachineSettings />
  {:else if section === "backends"}<BackendSettings />
  {:else}<DiagnosticsSettings />{/if}
</div>
