<script lang="ts">
  /** The Worker brief inside its open card:
   *  its pieces, as the thread draws them, in the card's quiet words (13 px, --cv-t3). It is
   *  the card's `.cv-item-words`, so the card gives it its balanced margins. */
  import MessagePieces from "../MessagePieces.svelte";
  import type { MessagePiece, SentMessagePiece } from "../../../lib/conversation/wire";

  let { content, conversationId }: {
    content: readonly (MessagePiece | SentMessagePiece)[];
    conversationId: string;
  } = $props();
</script>

<div class="cv-item-words cv-message-words" data-conversation-message-words>
  <MessagePieces {content} {conversationId} />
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
