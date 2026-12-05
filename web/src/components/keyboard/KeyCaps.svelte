<script lang="ts">
  /** A shortcut's key caps, one per press, as the person's platform names them. Faint caps sit
   *  on a control that carries its own key (the Review place's ⌘I). */
  import { shortcutCaps, type ShortcutId } from "../../lib/keyboard/shortcuts";
  let { id, faint = false }: { id: ShortcutId; faint?: boolean } = $props();
  const caps = $derived(shortcutCaps(id));
</script>

<span class="key-caps" class:key-caps--faint={faint} aria-hidden="true">{#each caps as cap, index (index)}<kbd>{cap}</kbd>{/each}</span>

<style>
  .key-caps { display:inline-flex; flex:none; gap:var(--space-1); }
  .key-caps kbd { display:inline-block; min-width:20px; padding:0 5px; border-radius:var(--radius-sm); background:var(--surface-selected); color:var(--tone-secondary);
    font:var(--weight-small) var(--type-small)/18px var(--font-ui); text-align:center; }
  .key-caps--faint kbd { min-width:0; background:var(--state-step); color:var(--tone-tertiary); }
</style>
