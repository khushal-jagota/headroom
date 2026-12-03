import { conversationSignalReading } from "./support/conversationSignalReading";
import { describe, expect, it } from "vitest";

import type {
  BoardCard,
  BoardManager,
  ManagerWorkspace,
  ManagerWorkspaceTicket
} from "../src/lib/types";
import {
  workItemWorkGroups,
  type WorkItemTicketFacts
} from "../src/lib/workItemPresentation";
import { buildWorkspaceRail } from "../src/lib/workspaceRail";

function ticket(
  id: string,
  values: Partial<ManagerWorkspaceTicket> = {}
): ManagerWorkspaceTicket {
  return {
    id,
    title: id,
    recap: "",recap_preview: "",
    stage: "needs_implementation",
    activity_at: 1,
    is_backlogged: false,
    ticket_status: "empty",
    group: "empty",
    has_pending_proposal: false,
    gating_field: "implementation",
    blocked: false,
    worker_type: "coding",
    awaiting_reply: false,
    awaiting_answer: false,
    awaiting_approval: false,
    awaiting_agent_approval: false,
    assigned: false,
    agent_state: "idle",
    ...values
  };
}

function boardCard(row: ManagerWorkspaceTicket, itemId = "si_mirror"): BoardCard {
  return {
    ...row,
    deadline: null,
    project_id: null,
    project: null,
    group_project_id: null,
    group_project: null,
    stage_label: "Implementation",
    gating_field_label: "Implementation",
    is_done: row.stage === "done",
    conversation_id: null,
    employee_backend: "codex",
    manager_id: itemId,
    manager_title: "Mirror Item",
  };
}

const quiet = {
  awaiting_reply: false,
  awaiting_answer: false,
  awaiting_approval: false,
  awaiting_agent_approval: false,
  assigned: false,
  agent_state: "idle" as const
};

function workspace(rows: ManagerWorkspaceTicket[]): ManagerWorkspace {
  return {
    id: "si_mirror",
    title: "Mirror Item",
    goal: "",
    recap: "",
    project_id: "project_panels",
    project: "Panels",
    created_at: 1,
    updated_at: 1,
    manager: {
      agent_key: "manager:si_mirror",
      conversation_id: null,
      launch_configuration: {
        employee_backend: "codex",
        employee_launch_model: "gpt-5.6-sol",
        employee_launch_reasoning_effort: "medium"
      }
    },
    tickets: rows,
    artifacts: [],
    conversation_history: [],
    ...quiet
  };
}

function boardItem(rows: ManagerWorkspaceTicket[]): BoardManager {
  const full = workspace(rows);
  return { id: full.id, title: full.title, recap: "",recap_preview: "",
    created_at: full.created_at, updated_at:full.created_at, conversation_id: null, tickets: rows,
    ...quiet };
}

// The server decides each Ticket's group (server/navigation/views/logic.test.ts holds its table).
// Screens place rows by the group they carry, in one shared order.
describe("the shared Item and Ticket presentation", () => {
  it("places each row in the group the server sent, in the shared order", () => {
    const keys = ["done", "blocked", "empty", "status_awaiting_approval", "agent", "backlog", "errored",
      "assigned", "awaiting_answer", "awaiting_approval"] as const;
    const rows = keys.map((group) => ticket(group, { group }));
    const original = rows.map((row) => ({ ...row }));
    expect(workItemWorkGroups(rows).map((group) => [group.key, group.tickets.map((row) => row.id)])).toEqual(
      [...keys].reverse().map((key) => [key, [key]]));
    expect(rows).toEqual(original);
    expect(workItemWorkGroups(rows).filter((group) => group.quiet).map((group) => group.key))
      .toEqual(["status_awaiting_approval", "empty", "blocked", "done"]);
  });

  it("preserves canonical simultaneous work and message facts alongside attention", () => {
    const approval = ticket("approval", {
      conversation_signal:{working:true,message_for_owner:true},
      awaiting_approval: true,
      awaiting_reply: true,
      agent_state: "working"
    });
    const reply = ticket("reply", { awaiting_reply: true, agent_state: "working", conversation_signal:{working:true,message_for_owner:true} });
    const working = ticket("working", { assigned: true, agent_state: "working", conversation_signal:{working:true,message_for_owner:false} });
    for (const row of [approval, reply]) {
      const html = conversationSignalReading(row);
      expect(html).not.toContain('data-conversation-signal="working"');
      expect(html).toContain('data-conversation-signal="message"');
    }
    expect(conversationSignalReading(working)).toContain('data-conversation-signal="working"');
    expect(conversationSignalReading(working)).not.toContain('data-conversation-signal="message"');
    const readReply = ticket(reply.id, { ...reply, awaiting_reply:false,
      conversation_signal:{ ...reply.conversation_signal!, message_for_owner:false } });
    expect(readReply.conversation_signal?.working).toBe(true);
    expect(conversationSignalReading(readReply)).toContain('data-conversation-signal="working"');
    expect(conversationSignalReading(readReply)).not.toContain('data-conversation-signal="message"');
  });

  it("returns identical groups, counts, marks, and activity order for both payload shapes", () => {
    const rows = [
      ticket("older", { group: "assigned", assigned: true, agent_state: "working", activity_at: 10 }),
      ticket("newer", { group: "assigned", assigned: true, agent_state: "working", activity_at: 20 }),
      ticket("reply", { group: "agent", awaiting_reply: true, activity_at: 30 })
    ];
    const fromWorkspace = workItemWorkGroups(rows);
    const fromBoard = workItemWorkGroups(rows.map((row) => boardCard(row)));
    const reading = (groups: readonly {
      key: string;
      label: string;
      tickets: readonly WorkItemTicketFacts[];
    }[]) => groups.map((group) => ({
      key: group.key,
      label: group.label,
      count: group.tickets.length,
      tickets: group.tickets.map((row) => ({ id: row.id, signal: row.conversation_signal }))
    }));
    expect(reading(fromWorkspace)).toEqual(reading(fromBoard));
    expect(fromWorkspace.find((group) => group.key === "assigned")?.tickets.map((row) => row.id))
      .toEqual(["newer", "older"]);
    expect(fromWorkspace.map((group) => group.label)).toEqual(["Yours", "Agent owned"]);
  });

  it("uses complete board Item tickets even when Today has a different classification", () => {
    const today = ticket("same", { group: "assigned", assigned: true, activity_at: 1 });
    const full = ticket("same", { group: "awaiting_approval", awaiting_approval: true, activity_at: 2 });
    const offDay = ticket("off-day", { group: "awaiting_approval", awaiting_approval: true });
    const summary = boardItem([full, offDay]);
    const rail = buildWorkspaceRail([boardCard(today)], [summary]);
    expect(rail.items[0].conversationSignal).toBeUndefined();
    expect(rail.items[0].groups[0].key).toBe("awaiting_approval");
    expect(rail.items[0].groups[0].cards.map((row) => row.id)).toEqual(["same", "off-day"]);
    expect(buildWorkspaceRail([], []).items).toEqual([]);
  });

  it("keeps supplied board membership and order with complete children", () => {
    const summaries = [
      { ...boardItem([]), id: "si_newer", created_at: 2 },
      { ...boardItem([ticket("done", { stage: "done", group: "done" }), ticket("off-day", { group: "assigned", assigned: true })]), id: "si_mirror", created_at: 1 },
      { ...boardItem([]), id: "si_oldest", created_at: 0 },
      { ...boardItem([]), id: "si_after", created_at: 1 }
    ];
    const rail = buildWorkspaceRail([], summaries);
    expect(rail.items.map((item) => item.id)).toEqual(["si_newer", "si_mirror", "si_oldest", "si_after"]);
    expect(rail.items.find((item) => item.id === "si_mirror")?.rested).toBe(false);
    expect(rail.items.find((item) => item.id === "si_mirror")?.groups[0].cards[0].id).toBe("off-day");
  });

});
