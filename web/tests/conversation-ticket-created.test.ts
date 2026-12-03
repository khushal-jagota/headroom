/** Risk: the projected entry draws no line, the line does not link the recorded Ticket, or it
 * still links a Ticket that was deleted. SSR proves the body reaches the line; the Ticket
 * read is the one fact it adds. */
import { render } from "svelte/server";
import { describe, expect, it, vi } from "vitest";
import ConversationTranscript from "../src/components/conversation/ConversationTranscript.svelte";
import { PlannerFetchError } from "../src/lib/api";
import { rowForBody } from "../src/lib/conversation/view/presentation";

const read = vi.hoisted(() => ({ data: undefined as { title: string } | undefined, error: null as Error | null }));
vi.mock("@tanstack/svelte-query", async (actual) => ({ ...(await actual<object>()), createQuery: () => read }));

function draw(): string {
  const row = rowForBody(
    { key: "e4", source_sequence: 4, created_at: 4 },
    { kind: "ticket_created", ticket_id: "t_synthetic", title: "Title at creation" },
  );
  return render(ConversationTranscript, {
    props: {
      rows: [],
      visibleRows: [],
      lens: "focus",
      conversationId: "c",
      projectedItems: [{ kind: "row", key: row.key, row, behindTheFoldOf: null }],
    },
  }).body;
}

describe("a created Ticket", () => {
  it("draws a line in Focus that links the Ticket under its title now", () => {
    read.data = { title: "Renamed since" };
    const html = draw();
    expect(html).toContain('href="#/workspace/t_synthetic"');
    expect(html).toContain('data-link-name="Renamed since"');
    expect(html).toContain("Ticket created");
  });

  it("keeps the title from creation and no link once the Ticket is deleted", () => {
    read.error = new PlannerFetchError("ticket not found", "not_found", { status: 404 });
    const html = draw();
    expect(html).toContain("Title at creation");
    expect(html).toContain("Ticket deleted");
    expect(html).not.toContain("href=");
  });
});
