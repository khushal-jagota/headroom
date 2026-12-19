<script lang="ts">
  import SegmentedControl from "../SegmentedControl.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import { APPEARANCE_CHOICES, appearance, setAppearance, type AppearanceChoice } from "../../lib/appearance.svelte";

  /* Appearance: light or dark for this device. System follows the device's own setting. */
</script>

<SettingsPage title="Appearance">
  <SettingsSection first>
    <SettingsRow label="Theme" description="System follows this device’s setting. Each device keeps its own choice.">
      {#snippet control()}
        <SegmentedControl name="appearance" label="Theme" options={APPEARANCE_CHOICES.map((option) => ({ ...option }))}
          bind:value={() => appearance.choice, (value) => setAppearance((value ?? "system") as AppearanceChoice)} />
      {/snippet}
    </SettingsRow>
  </SettingsSection>
</SettingsPage>
