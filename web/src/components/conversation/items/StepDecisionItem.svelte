<script lang="ts">
  /** A decision on a Ticket proposal, as one item: "Sent back Wireframe · by Khushal" or
   *  "Approved Plan · by Chief". The note and its files follow under the line, in the thread's
   *  own words, because the note is what was said. A decision with no note is the line alone. */
  import ConversationItem from "./ConversationItem.svelte";
  import MessagePieces from "../MessagePieces.svelte";
  import { principalName } from "./principalName.svelte";
  import type { ViewStepDecision } from "../../../lib/conversation/view/contracts";
  import type { MessagePiece } from "../../../lib/conversation/wire";

  let { decision, conversationId }: { decision: ViewStepDecision; conversationId: string } = $props();
  const name = principalName(() => decision.decided_by, () => decision.decided_by_label);
  const said = $derived<MessagePiece[]>([
    ...(decision.note ? [{ piece: "text" as const, text: decision.note }] : []),
    ...decision.attachments.map(piece => piece.piece === "image" ? { ...piece, file_name: piece.file_name ?? undefined } : piece),
  ]);
</script>

{#snippet note()}
  <div data-conversation-step-decision-note><MessagePieces content={said} {conversationId} /></div>
{/snippet}

<div class="cv-step-decision" data-conversation-step-decision={decision.decision}>
  <ConversationItem icon={decision.decision === "approve" ? "check" : "send-back"}
    label={`${decision.decision === "approve" ? "Approved" : "Sent back"} ${decision.field_label}`}
    preview={`by ${name.current}`} note={said.length ? note : undefined} />
</div>
