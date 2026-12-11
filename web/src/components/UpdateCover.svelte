<script lang="ts">
  import { fade } from "svelte/transition";
  import type { UpdateCoverView } from "../lib/updates/cover";
  import Button from "./Button.svelte";

  let { view, boot = false, oncontinue, onretry, onhidden, error }: {
    view: UpdateCoverView | null;
    boot?: boolean;
    oncontinue?: () => void;
    onretry?: () => void;
    onhidden?: () => void;
    error?: string | null;
  } = $props();
  const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let panel = $state<HTMLDialogElement>();
  $effect(() => {
    if (view && panel && !panel.open) panel.showModal();
  });
</script>

{#if view}
  <dialog class="cover" data-update-cover data-update-phase={view.phase}
    aria-label={view.title} bind:this={panel} oncancel={(event) => event.preventDefault()}
    in:fade={{ duration: boot || reducedMotion() ? 0 : 260 }}
    out:fade={{ duration: boot || reducedMotion() ? 0 : 260 }}
    onoutroend={() => { panel?.close(); onhidden?.(); }}>
    <div class="drag" aria-hidden="true"></div>
    <div class="scroll"><div class="column">
      <img class="app-icon" src="/static/icon-192.png" alt="" />
      <div role={view.phase === "failed" ? "alert" : "status"} aria-live={view.phase === "failed" ? "assertive" : "polite"}>
        {#key view.phase}
          <div class="message">
            <h1>{view.title}</h1>
            {#if view.lead}<p class="lead">{view.lead}</p>{/if}
          </div>
        {/key}
        {#if view.detail}<p class="note">{view.detail}</p>{/if}
      </div>
      {#if view.phase === "updating" || view.phase === "late"}
        <div class="track" aria-hidden="true"><i></i></div>
      {:else if view.retry || view.continue}
        <div class="actions">
          {#if view.retry}<Button variant="secondary" class="button--main" onclick={onretry}>{view.retry}</Button>{/if}
          {#if view.continue}<Button variant="primary" class="button--main" onclick={oncontinue}>{view.continue}</Button>{/if}
        </div>
      {/if}
      {#if error && view.phase === "failed"}<p class="note" role="alert">{error}</p>{/if}
    </div></div>
  </dialog>
{/if}

<style>
  .cover { position: fixed; inset: 0; width: 100%; height: 100dvh; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; overflow: visible; background: var(--surface-1); color: var(--text-default); outline: none; }
  .cover::backdrop { background: transparent; pointer-events: none; }
  .scroll { position: absolute; inset: 0; display: flex; justify-content: center; overflow: auto; }
  :global(:root[data-desktop-window]) .cover { top: var(--window-top-row); height: calc(100dvh - var(--window-top-row)); }
  .drag { display: none; }
  :global(:root[data-desktop-window]) .drag { display: block; position: fixed; inset: 0 0 auto; height: var(--window-top-row); -webkit-app-region: drag; }
  .column { width: min(var(--desktop-update-width), calc(100% - 2 * var(--space-6))); padding: clamp(40px, 16dvh, 120px) 0 var(--space-6); }
  :global(:root[data-desktop-window]) .column { padding-top: clamp(40px, 15dvh, 96px); }
  .app-icon { display: block; width: var(--desktop-icon-size); height: var(--desktop-icon-size); border-radius: var(--desktop-icon-radius); box-shadow: var(--desktop-icon-ring), var(--desktop-icon-shadow); margin-bottom: var(--space-5); }
  h1 { margin: 0; color: var(--tone-strong); font-size: var(--type-page-title); font-weight: var(--weight-title); line-height: 1.25; }
  .lead { color: var(--tone-secondary); margin: var(--space-2) 0 0; }
  .note { color: var(--tone-tertiary); font-size: var(--type-small); margin: var(--space-2) 0 0; overflow-wrap: anywhere; user-select: text; }
  .track { height: var(--desktop-update-track-height); border-radius: calc(var(--radius-sm) / 2); background: var(--surface-input); overflow: hidden; margin-top: var(--space-6); }
  .track i { display: block; height: 100%; width: 30%; background: var(--tone-secondary); border-radius: inherit; animation: slide var(--desktop-update-track-duration) var(--motion-move) infinite; }
  .actions { display: flex; flex-wrap: wrap; gap: var(--space-2); margin-top: var(--space-6); }
  .message { animation: appear var(--motion-base) var(--motion-ease); }
  @keyframes appear { from { opacity: 0; } }
  @keyframes slide { from { transform: translateX(-100%); } to { transform: translateX(340%); } }
  @media (prefers-reduced-motion: reduce) { .track i, .message { animation: none; } }
</style>
