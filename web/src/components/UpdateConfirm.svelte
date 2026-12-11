<script lang="ts">
  import { tick } from "svelte";
  import Button from "./Button.svelte";
  import { updateWords } from "../lib/updates/logic/presentation";
  import type { UpdateStatus } from "../lib/updates/contracts";

  let { onconfirm, oncancel, mac = false, macCheckFailed = false }: {
    onconfirm: (status: UpdateStatus | undefined) => void;
    oncancel?: () => void;
    mac?: boolean;
    macCheckFailed?: boolean;
  } = $props();
  let dialog: HTMLDialogElement;
  let status = $state.raw<UpdateStatus>();
  const words = $derived(updateWords(status).confirm);
  const heading = $props.id();

  export async function open(offer?: UpdateStatus): Promise<void> {
    status = offer;
    dialog.showModal();
    await tick();
    dialog.querySelector<HTMLButtonElement>('[type="submit"]')?.focus();
  }

  export function close(): void {
    dialog?.close();
  }

  function confirm(event: SubmitEvent): void {
    event.preventDefault();
    dialog.close();
    onconfirm(status);
  }

  function cancel(event?: Event): void {
    event?.preventDefault();
    dialog.close();
    oncancel?.();
  }
</script>

<dialog bind:this={dialog} aria-labelledby={heading} data-update-confirm oncancel={cancel}>
  <form onsubmit={confirm}>
    <h2 id={heading}>{words.title}</h2>
    <p>{mac ? "The Mac app restarts after the update." : words.lead}{status?.interruption?.stops_agents ? " " + words.interruption : ""}</p>
    {#if macCheckFailed}
      <p class="warning">The Mac app could not check for updates.</p>
    {/if}
    {#each status?.card?.warnings ?? [] as warning (warning)}
      <p class="warning">{warning}</p>
    {/each}
    <footer>
      <Button variant="ghost" onclick={() => cancel()}>{words.cancel}</Button>
      <Button variant="primary" type="submit">{words.action}</Button>
    </footer>
  </form>
</dialog>

<style>
  dialog { width: min(var(--desktop-dialog-width), calc(100% - var(--space-5))); margin: auto; padding: 0; border: var(--border-hairline) solid var(--border-color); border-radius: var(--radius-lg); background: var(--surface-2); color: var(--text-default); box-shadow: var(--shadow-float); }
  dialog[open] { animation: enter var(--motion-slow) var(--motion-ease); }
  dialog::backdrop { background: var(--scrim); }
  form { padding: var(--space-5); display: flex; flex-direction: column; gap: var(--space-3); }
  h2 { font-size: var(--type-row); font-weight: var(--weight-title); color: var(--tone-strong); margin: 0; }
  p { color: var(--tone-secondary); margin: 0; }
  .warning { color: var(--accent-attention); }
  footer { display: flex; justify-content: flex-end; gap: var(--space-2); margin-top: var(--space-2); }
  @keyframes enter { from { opacity: 0; transform: translateY(var(--space-1)); } }
  @media (prefers-reduced-motion: reduce) { dialog[open] { animation: none; } }
</style>
