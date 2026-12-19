import { expect, it, vi } from "vitest";
import { focusVisibleGroups } from "../src/lib/railFocus.svelte";

const card = (id: string, group: string, message: boolean) => ({ id, group, conversation_signal: { message_for_owner: message } });
// The sidebar's groups are its mark groups. Focus reads each row's own server group.
const groups = [
  { key: "dot", cards: [card("loud", "agent", true), card("answer", "awaiting_answer", false)] },
  { key: "paired", cards: [card("kept", "assigned", false)] },
  { key: "working", cards: [card("quiet", "agent", false), card("parked-working", "status_awaiting_approval", false)] },
  { key: "agent_review", cards: [card("only-quiet", "status_awaiting_approval", false)] },
];

it("filters sidebar rows for each Focus choice, including a Ticket with a message", () => {
  const shown = focusVisibleGroups(groups, 1);
  expect(shown.map(g => [g.key, g.cards.map(c => c.id)])).toEqual([["dot", ["loud", "answer"]], ["paired", ["kept"]]]);
  expect(focusVisibleGroups(groups, 2)).toBe(groups);
  expect(focusVisibleGroups(groups, 0)).toEqual([]);
});

it("reads legacy and new preferences and persists each step of the loop", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  for (const [current, next] of [[2, 0], [0, 1], [1, 2]]) {
    vi.resetModules();
    const { railFocus, cycleRailFocus, RAIL_FOCUS_CHOICES } = await import("../src/lib/railFocus.svelte");
    expect(RAIL_FOCUS_CHOICES[railFocus.setting]).toBe(["Managers only", "Focus", "All"][current]);
    cycleRailFocus();
    expect(railFocus.setting).toBe(next);
    expect(storage.get("panels.rail-focus")).toBe(String(2 - next));
  }
});
