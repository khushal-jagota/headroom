<script lang="ts">
  /** The 40 px avatar that leads a Manager's or the Chief's title. It opens the avatar editor. */
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import { shownAvatar, type AvatarOwner } from "../../lib/avatars/avatars.svelte";
  import { react, type AvatarMotion } from "../../lib/avatars/motion";
  import AvatarEditor from "./AvatarEditor.svelte";
  import FeltAvatar from "./FeltAvatar.svelte";

  let { owner, name }: { owner: AvatarOwner; name: string } = $props();
  // Until the avatars are read there is nothing to edit, so the title stands alone.
  const avatars = createQuery(() => queries.avatars());
  const ready = $derived(Boolean(shownAvatar(avatars.data, owner)));
  let open = $state(false);
  let editor = $state<ReturnType<typeof AvatarEditor>>();
  let button = $state<HTMLButtonElement>();
  let head: AvatarMotion | null = null;

  function close(saved: boolean, refocus: boolean) {
    open = false;
    if (saved && head) react(head, true);
    if (refocus) button?.focus({ preventScroll: true });
  }
</script>

{#if ready}
<button bind:this={button} type="button" class="avatar-trigger" aria-label={`Edit ${name} avatar`} title="Edit avatar"
  aria-haspopup="dialog" aria-expanded={open} onclick={() => { if (open) editor?.cancel(); else open = true; }} data-avatar-gaze>
  <FeltAvatar {owner} size={40} role="head" onMotion={(motion) => { head = motion; }} />
  <span class="avatar-trigger-pencil" aria-hidden="true">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m3 16-1 6 6-1L22 7l-5-5L3 16Zm11-11 5 5"/></svg>
  </span>
</button>
{/if}
{#if open && button}<AvatarEditor bind:this={editor} {owner} {name} trigger={button} onClose={close} />{/if}

<style>
  /* A 32 px box on the title's first line; the 40 px avatar overflows it evenly. */
  .avatar-trigger { position:relative; display:inline-flex; flex:none; align-self:flex-start; height:var(--space-6); align-items:center; justify-content:center; padding:0; border:none; border-radius:var(--radius-lg); background:transparent; cursor:pointer; overflow:visible; }
  /* A little more room to press than the avatar itself. */
  .avatar-trigger::before { content:""; position:absolute; inset:calc(-1 * var(--space-1)); }
  .avatar-trigger-pencil { position:absolute; right:calc(-1 * var(--space-1)); bottom:0; display:grid; place-items:center; width:var(--setup-tick-size); height:var(--setup-tick-size); border-radius:var(--radius-pill); background:var(--surface-input-hover); color:var(--tone-strong); opacity:0; transition:opacity var(--motion-fast); }
  .avatar-trigger-pencil svg { width:var(--space-3); height:var(--space-3); }
  .avatar-trigger:hover .avatar-trigger-pencil, .avatar-trigger:focus-visible .avatar-trigger-pencil, .avatar-trigger[aria-expanded="true"] .avatar-trigger-pencil { opacity:1; }
  @media (hover:none), (pointer:coarse), (max-width:720px) { .avatar-trigger-pencil { opacity:1; } }
  @media (prefers-reduced-motion: reduce) { .avatar-trigger-pencil { transition:none; } }
</style>
