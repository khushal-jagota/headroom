<script lang="ts">
  /** A message inside an open item's card (a message between agents, a message from Panels):
   *  its pieces, as the thread draws them, in the card's quiet words (13 px, --cv-t3). It is
   *  the card's `.cv-item-words`, so the card gives it its balanced margins. */
  import MessagePieces from "../MessagePieces.svelte";
  import type { MessagePiece, SentMessagePiece } from "../../../lib/conversation/wire";
  import type { Snippet } from "svelte";

  let { content, conversationId, after = undefined }: {
    content: readonly (MessagePiece | SentMessagePiece)[];
    conversationId: string;
    /** What the card says after the message (why it was not delivered). */
    after?: Snippet;
  } = $props();
</script>

<div class="cv-item-words cv-message-words" data-conversation-message-words>
  <MessagePieces {content} {conversationId} />
  {#if after}{@render after()}{/if}
</div>

<style>
  .cv-message-words :global(.markdown) {
    font-size: inherit;
    line-height: inherit;
    color: inherit;
  }
  /* Bold keeps the words' ink: nothing in a card turns white. */
  .cv-message-words.cv-message-words :global(.markdown :is(strong, b)) { color: inherit; }
</style>
