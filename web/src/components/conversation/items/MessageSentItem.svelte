<script lang="ts">
  /** A message this agent sent another agent through Panels: "Message sent · to <name>". When
   *  Panels could not deliver it, the row ends "Failed" and the note says why in plain words. */
  import AgentMessageItem from "./AgentMessageItem.svelte";
  import { messageNotDelivered, refusalSentence, type TranscriptRow } from "../../../lib/conversation/transcript";
  import type { PromptDeliveryRefusalReason } from "../../../lib/conversation/wire";

  let { row, conversationId }: {
    row: Extract<TranscriptRow, { kind: "message_to_agent" }>;
    conversationId: string;
  } = $props();

  /** The record keeps a refusal's code (`recipient_unavailable`) or the error's own words. */
  const failure = $derived.by(() => {
    const said = row.deliveryFailure?.trim();
    if (!said) return null;
    const isCode = /^[a-z]+(?:_[a-z]+)+$/.test(said);
    return messageNotDelivered(isCode ? refusalSentence(said as PromptDeliveryRefusalReason) : said);
  });
</script>

<AgentMessageItem direction="sent" principal={row.recipient} content={row.content} {conversationId} {failure}
  data-conversation-row="message_to_agent" />
