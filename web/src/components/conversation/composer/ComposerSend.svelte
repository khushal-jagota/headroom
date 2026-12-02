<script lang="ts">
  /** The shared send control keeps the plain arrow, including while a send goes. */
  type Attributes = Record<string, string | boolean | undefined>;
  let {
    label,
    title,
    ready,
    sending = false,
    disabled = false,
    asking = false,
    attributes = {},
    onclick
  }: {
    label: string;
    title?: string;
    ready: boolean;
    sending?: boolean;
    disabled?: boolean;
    asking?: boolean;
    attributes?: Attributes;
    onclick: () => void;
  } = $props();
</script>

{#snippet face()}
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
{/snippet}

<!-- Sending leaves the cursor in the field, so a phone's keyboard stays up for the reply. -->
<button
  type="button"
  class="chat-send"
  class:on={ready}
  class:chat-ask-send={asking}
  {...attributes}
  aria-label={label}
  {title}
  aria-busy={sending ? "true" : undefined}
  {disabled}
  onmousedown={(event) => event.preventDefault()}
  {onclick}
>{#if asking}<span class="chat-ask-send-round" aria-hidden="true">{@render face()}</span>{:else}{@render face()}{/if}</button>
