/** Risk: a Worker step opener draws as one "Message received from loop", Focus shows the
 * Chief's decision or the brief, or Full loses the brief. SSR proves the body reaches the
 * decision lines and that each lens keeps its part; the server test proves the split. */
import { render } from "svelte/server";
import { describe, expect, it, vi } from "vitest";
import ConversationTranscript from "../src/components/conversation/ConversationTranscript.svelte";
import { rowForBody } from "../src/lib/conversation/view/presentation";

vi.mock("@tanstack/svelte-query", async (actual) => ({ ...(await actual<object>()), createQuery: () => ({ data: undefined }) }));

function draw(lens: "focus" | "full"): string {
  const row = rowForBody(
    { key: "e4", source_sequence: 4, created_at: 4 },
    {
      kind: "prompt",
      content: [{ piece: "text", text: "Whole opener" }],
      sender_label: "loop",
      sender: null,
      mode: "queue",
      sent_at_unix_milliseconds: 4000,
      worker_step: {
        decisions: [
          { decision: "send_back", field_label: "Wireframe", decided_by: { kind: "owner", id: "owner" }, decided_by_label: "Khushal",
            note: "Make it one line.", attachments: [], in_focus: true },
          { decision: "approve", field_label: "Plan", decided_by: { kind: "chief", id: "chief" }, decided_by_label: "Chief",
            note: null, attachments: [], in_focus: false },
        ],
        brief: "Work ticket t_synthetic — the brief.",
        brief_attachments: [],
      },
    },
  );
  return render(ConversationTranscript, {
    props: { rows: [], visibleRows: [], lens, conversationId: "c", projectedItems: [{ kind: "row", key: row.key, row, behindTheFoldOf: null }] },
  }).body;
}

describe("a Worker step opener", () => {
  it("shows the owner's decision and its note in Focus, and nothing else", () => {
    const html = draw("focus");
    expect(html).toContain("Sent back Wireframe");
    expect(html).toContain("by Khushal");
    // The note's words render through the markdown worker, so SSR shows their place.
    expect(html.match(/data-conversation-step-decision-note/g)).toHaveLength(1);
    expect(html).not.toContain("Approved Plan");
    expect(html).not.toContain("Worker brief");
    expect(html).not.toContain("Message received");
  });

  it("shows every decision and the folded brief in Full", () => {
    const html = draw("full");
    expect(html).toContain("Sent back Wireframe");
    expect(html).toContain("Approved Plan");
    expect(html).toContain("by Chief");
    expect(html).toContain("Worker brief");
    expect(html).toContain("Work ticket t_synthetic — the brief.");
  });
});
