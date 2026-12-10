// The Tickets card on Manager and Chief pages has its own rules for which groups it draws, which
// start open and which rows a closed group keeps. A regression here shows the wrong groups or
// hides a Ticket that needs the owner on every Manager page, and no other test reads these rules.
import { expect, it } from "vitest";
import { ticketsCardGroupOpen, ticketsCardGroups, ticketsCardRows } from "../src/lib/ticketsCard";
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

it("keeps the blue rows of a closed active group in order, and none of a closed Backlogged or Done", () => {
  const rows = [ticket("approve", { owner: true }), ticket("quiet"), ticket("message", { message: true }), ticket("both", { owner: true, message: true })];
  expect(ticketsCardRows({ key: "agent", tickets: rows }, false).map((row) => row.id)).toEqual(["approve", "message", "both"]);
  expect(ticketsCardRows({ key: "agent", tickets: rows }, true)).toEqual(rows);
  expect(ticketsCardRows({ key: "backlog", tickets: rows }, false)).toEqual([]);
  expect(ticketsCardRows({ key: "done", tickets: rows }, false)).toEqual([]);
  expect(ticketsCardRows({ key: "done", tickets: rows }, true)).toEqual(rows);
});
