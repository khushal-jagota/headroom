// The Tickets card on Manager and Chief pages has its own rules for which groups it draws, which
// start open and which rows a closed group keeps. A regression here shows the wrong groups or
// hides a Ticket that needs the owner on every Manager page, and no other test reads these rules.
import { expect, it } from "vitest";
import { ticketsCardGroupOpen, ticketsCardGroups, ticketsCardRows } from "../src/lib/ticketsCard";
import type { WorkItemTicketFacts } from "../src/lib/workItemPresentation";

const ticket = (id: string, facts: { owner?: boolean; message?: boolean; activity?: number; group?: string } = {}) =>
  ({ id, title: id, group: facts.group ?? "agent", activity_at: facts.activity ?? 0, awaiting_approval: facts.owner === true,
    conversation_signal: { message_for_owner: facts.message === true } }) as unknown as WorkItemTicketFacts;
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

it("starts with Needs your approval and Paired open, and the reader's choice wins", () => {
  for (const key of ["awaiting_approval", "awaiting_answer", "assigned", "agent", "backlog", "done"])
    expect([key, ticketsCardGroupOpen(key, {})]).toEqual([key, key === "awaiting_approval" || key === "assigned"]);
  expect(ticketsCardGroupOpen("awaiting_approval", { awaiting_approval: false })).toBe(false);
  expect(ticketsCardGroupOpen("assigned", { assigned: false })).toBe(false);
  expect(ticketsCardGroupOpen("done", { done: true })).toBe(true);
});

it("keeps the blue rows of a closed active group in order, and none of a closed Backlogged or Done", () => {
  const rows = [ticket("approve", { owner: true, activity: 4 }), ticket("quiet", { activity: 3 }), ticket("message", { message: true, activity: 2 }), ticket("both", { owner: true, message: true, activity: 1 })];
  const rowsOf = (key: string) => ({ key, tickets: rows, unread: [] });
  expect(ticketsCardRows(rowsOf("agent"), false).map((row) => row.id)).toEqual(["approve", "message", "both"]);
  expect(ticketsCardRows(rowsOf("agent"), true)).toEqual(rows);
  expect(ticketsCardRows(rowsOf("backlog"), false)).toEqual([]);
  expect(ticketsCardRows(rowsOf("done"), false)).toEqual([]);
  expect(ticketsCardRows(rowsOf("done"), true)).toEqual(rows);
});

// The fault: a closed group with 62 Tickets loads its first 60, so an unread Ticket at 62 vanished.
it("keeps an unread Ticket that sits past a closed group's loaded rows, in the group's order", () => {
  const loaded = Array.from({ length: 60 }, (_, index) => ticket(`t${index + 1}`, { activity: 100 - index, message: index === 1 }));
  const later = ticket("t62", { activity: 1, message: true });
  const elsewhere = ticket("waiting", { group: "assigned", activity: 50, message: true });
  const [agent] = ticketsCardGroups([{ key: "agent", tickets: loaded, total: 62 }], none, none, [loaded[1], later, elsewhere]);
  expect(ticketsCardRows(agent, false).map((row) => row.id)).toEqual(["t2", "t62"]);
  expect(ticketsCardRows(agent, true)).toEqual(loaded);
});
