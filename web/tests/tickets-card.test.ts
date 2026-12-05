// The Tickets card on Manager and Chief pages has its own rules for which groups it draws, which
// start open and which heading shows a count. A regression here shows the wrong groups or counts
// on every Manager page, and no other test reads these rules.
import { expect, it } from "vitest";
import { ticketsCardGroupOpen, ticketsCardGroups, ticketsCardHeadingCount } from "../src/lib/ticketsCard";
import type { WorkItemTicketFacts } from "../src/lib/workItemPresentation";

const ticket = (id: string, facts: { owner?: boolean; message?: boolean } = {}) =>
  ({ id, title: id, awaiting_approval: facts.owner === true, conversation_signal: { message_for_owner: facts.message === true } }) as unknown as WorkItemTicketFacts;
const group = (key: string, tickets: WorkItemTicketFacts[]) => ({ key, tickets, total: tickets.length });
const none = { tickets: [], total: 0 };

it("draws the sidebar's groups in its order, then Backlogged and Done, and hides empty groups", () => {
  const groups = ticketsCardGroups(
    [group("agent", [ticket("a")]), group("empty", [ticket("e")]), group("awaiting_approval", [ticket("p")]), group("errored", [])],
    { tickets: [], total: 2 }, none);
  expect(groups.map((g) => [g.key, g.label])).toEqual([
    ["awaiting_approval", "Needs your approval"], ["agent", "Agent owned"], ["empty", "Other"], ["backlog", "Backlogged"]]);
  expect(ticketsCardGroups([group("agent", [])], none, none)).toEqual([]);
});

it("starts with Needs your approval and Yours open, and the reader's choice wins", () => {
  for (const key of ["awaiting_approval", "awaiting_answer", "assigned", "agent", "backlog", "done"])
    expect([key, ticketsCardGroupOpen(key, {})]).toEqual([key, key === "awaiting_approval" || key === "assigned"]);
  expect(ticketsCardGroupOpen("awaiting_approval", { awaiting_approval: false })).toBe(false);
  expect(ticketsCardGroupOpen("assigned", { assigned: false })).toBe(false);
  expect(ticketsCardGroupOpen("done", { done: true })).toBe(true);
});

it("counts the blue rows on a closed group only, and never on Backlogged or Done", () => {
  const rows = [ticket("approve", { owner: true }), ticket("message", { message: true }), ticket("both", { owner: true, message: true }), ticket("quiet")];
  expect(ticketsCardHeadingCount({ key: "agent", tickets: rows }, false)).toBe(3);
  expect(ticketsCardHeadingCount({ key: "agent", tickets: rows }, true)).toBeNull();
  expect(ticketsCardHeadingCount({ key: "agent", tickets: [ticket("quiet")] }, false)).toBeNull();
  expect(ticketsCardHeadingCount({ key: "backlog", tickets: rows }, false)).toBeNull();
  expect(ticketsCardHeadingCount({ key: "done", tickets: rows }, false)).toBeNull();
});
