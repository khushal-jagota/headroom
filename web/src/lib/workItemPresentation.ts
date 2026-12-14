import { WORKER_STATUS_LABEL, type TicketGroup } from "../../../server/tickets/logic/status_presentation";
import type { WorkAttention } from "./types";

export type WorkItemAttentionFacts = Omit<WorkAttention, 'awaiting_reply' | 'awaiting_answer' | 'agent_state'> & {
  awaiting_reply: boolean | null;
  awaiting_answer: boolean | null;
  agent_state: import('./types').AgentState | null;
};

export type WorkItemTicketFacts = WorkItemAttentionFacts & {
  /** Where the server placed the Ticket. Screens show it as sent. */
  group: TicketGroup;
  integrity_error?: {reason:string};
  machine_id?: string;
  locale?: import("./ticketMachines").TicketLocale;
  conversation_signal?: Partial<import("./conversationSignal").ConversationSignal>;
  worker_setup?: import("./navigation/contracts").WorkerSetup | null;
  id: string;
  title: string;
  recap?: string;
  recap_updated_at?: number | null;
  recap_reference?:import("./navigation/contracts").ViewContentReference|null;
  recap_preview?: string;
  blocked?: boolean;
  stage: string;
  stage_label?: string;
  ceiling?: string;
  ceiling_label?: string;
  ceiling_holder?: import("./navigation/contracts").PrincipalValue;
  ceiling_holder_name?: string;
  stage_ownership?: string | null;
  terminal?: boolean;
  worker_type?: string | null;
  conversation_id?: string | null;
  ticket_status: string;
  is_backlogged?: boolean;
  gating_field?: string | null;
  activity_at?: number;
};

/** The groups a work list shows. An unread message is a row mark there, never a group. */
export type WorkItemTicketGroupKey = Exclude<TicketGroup, "awaiting_reply">;

export type WorkItemTicketGroupDefinition = {
  key: WorkItemTicketGroupKey;
  label: string;
  /** Starts collapsed. */
  quiet: boolean;
  /** Its rows wait on the owner, so its heading reads in the attention tone. */
  attention: boolean;
};

/** Each group's label, display order, default and tone. The server decides membership. */
export const WORK_ITEM_TICKET_GROUPS: readonly WorkItemTicketGroupDefinition[] = [
  { key: "awaiting_approval", label: "Needs your approval", quiet: false, attention: true },
  { key: "awaiting_answer", label: "Needs your answer", quiet: false, attention: true },
  { key: "assigned", label: "Paired", quiet: false, attention: true },
  { key: "errored", label: "Errored", quiet: false, attention: true },
  { key: "backlog", label: "Backlog", quiet: false, attention: false },
  { key: "agent", label: WORKER_STATUS_LABEL, quiet: false, attention: false },
  { key: "status_awaiting_approval", label: "Awaiting an agent's approval", quiet: true, attention: false },
  { key: "empty", label: "Empty", quiet: true, attention: false },
  { key: "blocked", label: "Blocked", quiet: true, attention: false },
  { key: "done", label: "Done", quiet: true, attention: false }
] as const;

export type WorkItemTicketGroup<T extends WorkItemTicketFacts> =
  WorkItemTicketGroupDefinition & { tickets: T[] };

export function workItemTicketOrder(
  left: WorkItemTicketFacts,
  right: WorkItemTicketFacts
): number {
  return (
    (right.activity_at ?? 0) - (left.activity_at ?? 0) ||
    left.title.localeCompare(right.title, undefined, { sensitivity: "base" }) ||
    left.id.localeCompare(right.id)
  );
}

/** Work lists place each row in the group the server sent, in the shared order. */
export function workItemWorkGroups<T extends WorkItemTicketFacts>(
  tickets: readonly T[]
): WorkItemTicketGroup<T>[] {
  return WORK_ITEM_TICKET_GROUPS.flatMap((definition) => {
    const grouped = tickets.filter((ticket) => ticket.group === definition.key).sort(workItemTicketOrder);
    return grouped.length ? [{ ...definition, tickets: grouped }] : [];
  });
}
