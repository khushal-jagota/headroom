<script lang="ts">
  /** A proposal this agent filed, or a decision it made on one: "Proposed What Changes",
   *  "Approved Brief" or "Sent back Plan", then the Ticket's title. One item that opens the
   *  Ticket. The title is the one the Ticket had then. */
  import { workspaceAddress } from "../../lib/workspaceAddress";
  import ConversationItem from "./items/ConversationItem.svelte";

  let { ticketId, ticketTitle, fieldLabel, decision = null }: {
    ticketId: string;
    ticketTitle: string;
    fieldLabel: string;
    /** Null for a filed proposal. */
    decision?: "approve" | "send_back" | null;
  } = $props();
  const action = $derived(decision === null ? "Proposed" : decision === "approve" ? "Approved" : "Sent back");
</script>

<ConversationItem icon={decision === null ? "ticket" : decision === "approve" ? "check" : "send-back"}
  label={`${action} ${fieldLabel}`} preview={ticketTitle} href={workspaceAddress({ kind: "ticket", id: ticketId })}
  data-conversation-row={decision === null ? "proposal_filed" : "proposal_decided"} />
