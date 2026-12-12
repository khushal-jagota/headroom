<script lang="ts">
  import { SETTINGS_GROUPS, settingsHref, type SettingsSection } from "../../lib/settings/address";

  /* The Settings sections in their groups. In the wide layout they open in the sidebar's
     bottom card while Settings is on the page; on a phone they are Settings' first screen. */
  let { section, page = false }: { section: SettingsSection | null; page?: boolean } = $props();
</script>

<nav class="settings-sections" class:settings-sections--page={page} aria-label="Settings" data-settings-sections>
  {#if page}<h1 class="settings-sections-title">Settings</h1>{/if}
  {#each SETTINGS_GROUPS as group (group.label)}
    <div class="settings-sections-group">{group.label}</div>
    {#each group.sections as item (item.key)}
      <a class="settings-sections-item" href={settingsHref(item.key)} aria-current={section === item.key ? "page" : undefined} data-settings-section={item.key}>
        {item.label}
        {#if page}<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 3.5 4.5 4.5L6 12.5" /></svg>{/if}
      </a>
    {/each}
  {/each}
  <a class="settings-sections-item settings-iphone-link" href="https://github.com/khushal-jagota/panels/blob/main/ops/mac-home/installation.md#panels-for-iphone" target="_blank" rel="noreferrer">
    Panels for iPhone
  </a>
</nav>

<style>
  .settings-sections { display:flex; flex-direction:column; gap:0; padding:var(--space-1) 0 var(--space-2); }
  .settings-sections-group { padding:var(--space-2) 9px 3px; font-size:var(--rail-heading-size); font-weight:var(--rail-heading-weight); letter-spacing:var(--rail-heading-tracking); line-height:var(--rail-heading-line); text-transform:uppercase; color:var(--rail-tone-heading); }
  .settings-sections-item { display:flex; align-items:center; height:30px; padding:0 9px; border-radius:var(--radius-md); color:var(--tone-secondary); font-size:var(--type-row); text-decoration:none; transition:background var(--motion-fast) var(--motion-ease), color var(--motion-fast) var(--motion-ease); }
  .settings-sections-item:hover { background:var(--wash-hover); color:var(--tone-strong); }
  .settings-iphone-link { margin-top:var(--space-3); }
  .settings-sections-item[aria-current="page"] { background:var(--wash-selected); color:var(--tone-strong); }
  .settings-sections-item:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:calc(-1 * var(--focus-width)); }
  /* A phone's first Settings screen: the page title, then the sections as a list of rows. */
  .settings-sections--page { gap:0; padding:var(--space-4) var(--page-gutter) var(--space-page-tail); }
  .settings-sections-title { margin:var(--space-3) 0 var(--space-2); font-family:var(--font-display); font-size:var(--type-page-title); font-weight:var(--weight-page-title); letter-spacing:var(--tracking-page-title); color:var(--tone-strong); }
  .settings-sections--page .settings-sections-group { margin-top:var(--space-5); padding:0; }
  .settings-sections--page .settings-sections-item { height:44px; padding:0; border-radius:0; color:var(--tone-primary); font-size:var(--type-body); }
  .settings-sections--page .settings-sections-item + .settings-sections-item { border-top:var(--border-hairline) solid var(--border-color); }
  .settings-sections--page .settings-sections-item svg { margin-left:auto; width:14px; height:14px; color:var(--tone-faint); }
  .settings-sections--page .settings-sections-item:is([aria-current="page"], :hover) { background:none; color:var(--tone-strong); }
</style>
