<script lang="ts">
  /** The composer's send round, the last control on its row, in every composer.
   *
   * Quiet until there is something to send, lit when there is, a spinner while a send goes,
   * then for a moment how it ended: a green tick when home accepted it, a red cross when it
   * was refused, an amber question mark when it may not have arrived. Under an ask the round
   * stands inside the answer well, so the button is the well's last piece. */
  type Attributes = Record<string, string | boolean | undefined>;
  let {
    label,
    title,
    ready,
    sending = false,
    result,
    disabled = false,
    asking = false,
    attributes = {},
    onclick
  }: {
    label: string;
    title?: string;
    ready: boolean;
    sending?: boolean;
    result?: "sent" | "failed" | "unsure";
    disabled?: boolean;
    asking?: boolean;
    attributes?: Attributes;
    onclick: () => void;
  } = $props();
  let shown = $derived(sending ? undefined : result);
</script>

{#snippet face()}
  {#if sending}
    <span class="working-spinner" aria-hidden="true"></span>
  {:else if shown === "sent"}
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
  {:else if shown === "unsure"}
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 9.2a3 3 0 1 1 4.6 2.5c-1 .6-1.6 1.2-1.6 2.3M12 17.5h.01" /></svg>
  {:else if shown === "failed"}
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
  {:else}
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
  {/if}
{/snippet}

<!-- Sending leaves the cursor in the field, so a phone's keyboard stays up for the reply. -->
<button
  type="button"
  class="chat-send"
  class:on={ready}
  class:chat-ask-send={asking}
  class:is-sending={sending}
  class:sent={shown === "sent"}
  class:failed={shown === "failed"}
  class:unsure={shown === "unsure"}
  {...attributes}
  aria-label={label}
  {title}
  aria-busy={sending ? "true" : undefined}
  {disabled}
  onmousedown={(event) => event.preventDefault()}
  {onclick}
>{#if asking}<span class="chat-ask-send-round" aria-hidden="true">{@render face()}</span>{:else}{@render face()}{/if}</button>
