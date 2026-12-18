import { describe, expect, it } from "vitest";
import { buildWorkspaceRail } from "../src/lib/workspaceRail";
import type { BoardManager } from "../src/lib/types";
import type { WorkAttention } from "../src/lib/types";

const quiet: WorkAttention = {
  awaiting_reply: false, awaiting_answer: false, awaiting_approval: false,
  awaiting_agent_approval: false, assigned: false, agent_state: "idle"
};

describe("conversation dots across Worker references", () => {
  it("places a literal Worker by its group without inventing a conversation signal", () => {
    const ticket = {
      ...quiet, id: "literal-worker", title: "Literal Worker", group: "agent" as const,
      stage: "needs_implementation", ticket_status: "agent_owned", conversation_id: null
    };
    const card = buildWorkspaceRail([], [{ id: "item", title: "Item", tickets: [ticket], ...quiet } as BoardManager]).items[0].groups[0];
    expect(card.key).toBe("idle");
    expect(card.cards[0].group).toBe("agent");
    expect(card.cards[0].conversation_signal).toBeUndefined();
  });

  it("keeps the manager canonical signal separate from children and legacy attention", () => {
    const own = { working:true, message_for_owner:true };
    const item = {id:"item",title:"Item",recap:"",recap_preview:"",created_at:1,updated_at:1,tickets:[],conversation_id:"own",
      ...quiet, awaiting_reply:false, conversation_signal:own} as BoardManager;
    expect(buildWorkspaceRail([], [item]).items[0].conversationSignal).toEqual(own);
    delete item.conversation_signal;
    expect(buildWorkspaceRail([], [item]).items[0].conversationSignal).toBeUndefined();
  });

});
