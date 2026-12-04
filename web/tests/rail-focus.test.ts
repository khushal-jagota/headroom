import { expect, it, vi } from "vitest";
import { focusVisibleGroups, keyTogglesRailFocus } from "../src/lib/railFocus.svelte";

const card = (id: string, message: boolean) => ({ id, conversation_signal: { message_for_owner: message } });
const groups = [
  { key: "agent", cards: [card("quiet", false), card("loud", true)] },
  { key: "status_awaiting_approval", cards: [card("only-quiet", false)] },
  { key: "assigned", cards: [card("kept", false)] },
];

it("filters sidebar groups for each Focus choice, including a Ticket with a message", () => {
  const shown = focusVisibleGroups(groups, 1);
  expect(shown.map(g => [g.key, g.cards.map(c => c.id)])).toEqual([["agent", ["loud"]], ["assigned", ["kept"]]]);
  expect(focusVisibleGroups(groups, 0)).toBe(groups);
  expect(focusVisibleGroups(groups, 2)).toEqual([]);
});

it("reads legacy and new preferences and persists each step of the loop", async () => {
  const storage = new Map([["panels.rail-focus", "0"]]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  for (const [current, next] of [[0, 1], [1, 2], [2, 0]]) {
    vi.resetModules();
    const { railFocus, cycleRailFocus } = await import("../src/lib/railFocus.svelte");
    expect(railFocus.setting).toBe(current);
    cycleRailFocus();
    expect(railFocus.setting).toBe(next);
    expect(storage.get("panels.rail-focus")).toBe(String(next));
  }
});

it("Shift+F cycles Focus, but plain F, other modifiers, repeats and typing do not", () => {
  class FakeElement { closest = (selector: string) => (selector.includes("textarea") && this.typing ? this : null); constructor(readonly typing = false) {} }
  vi.stubGlobal("Element", FakeElement);
  const press = (init: object, target?: FakeElement) =>
    keyTogglesRailFocus({ key: "F", shiftKey: true, target, ...init } as unknown as KeyboardEvent);
  expect(press({})).toBe(true);
  expect(press({ shiftKey: false, key: "f" })).toBe(false);
  expect(press({ ctrlKey: true })).toBe(false);
  expect(press({ repeat: true })).toBe(false);
  expect(press({}, new FakeElement(true))).toBe(false);
  vi.unstubAllGlobals();
});
