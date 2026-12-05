import { describe, expect, it } from "vitest";
import { ariaKeyShortcuts, isChord, keyCap, shortcutFor } from "../src/lib/keyboard/shortcuts";
import { registerShortcut, shortcutAction } from "../src/lib/keyboard/layer.svelte";

const press = (key: string, extra: Partial<KeyboardEvent> = {}) =>
  ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...extra });

// Distinct risk: one table serves a Mac and Windows or Linux. A wrong modifier there gives
// Windows the Mac's keys (or none), and a plain key that matches a chord fires while typing.
// It replaces the separate Shift+F and ⌃⌘S matchers' tests.
describe("the shortcut table", () => {
  it("reads ⌘ on a Mac and Ctrl elsewhere, and nothing with the other one", () => {
    expect(shortcutFor(press("k", { metaKey: true }), true)).toBe("commands");
    expect(shortcutFor(press("k", { ctrlKey: true }), false)).toBe("commands");
    expect(shortcutFor(press("k", { ctrlKey: true }), true)).toBeNull();
    expect(shortcutFor(press("k", { metaKey: true }), false)).toBeNull();
    expect(shortcutFor(press("I", { metaKey: true }), true)).toBe("review");
    expect(shortcutFor(press(",", { ctrlKey: true }), false)).toBe("settings");
    expect(shortcutFor(press("k", { metaKey: true, altKey: true }), true)).toBeNull();
  });

  it("tells Approve from Send it back, and ⌃⌘S from Ctrl+Shift+S", () => {
    expect(shortcutFor(press("Enter", { metaKey: true }), true)).toBe("approve");
    expect(shortcutFor(press("Enter", { metaKey: true, shiftKey: true }), true)).toBe("sendBack");
    expect(shortcutFor(press("Enter", { ctrlKey: true, shiftKey: true }), false)).toBe("sendBack");
    expect(shortcutFor(press("s", { ctrlKey: true, metaKey: true }), true)).toBe("sidebar");
    expect(shortcutFor(press("S", { ctrlKey: true, shiftKey: true }), false)).toBe("sidebar");
    expect(shortcutFor(press("s", { ctrlKey: true }), false)).toBeNull();
  });

  it("keeps plain keys apart: F, ⇧F, N, S and ⇧S, and ? or ⌘/ for the sheet", () => {
    expect(shortcutFor(press("f"), true)).toBe("lens");
    expect(shortcutFor(press("F", { shiftKey: true }), true)).toBe("focus");
    expect(shortcutFor(press("s"), true)).toBe("skip");
    expect(shortcutFor(press("n"), true)).toBe("reviewNew");
    expect(shortcutFor(press("S", { shiftKey: true }), true)).toBe("reviewSkipped");
    expect(shortcutFor(press("?", { shiftKey: true }), true)).toBe("sheet");
    expect(shortcutFor(press("/", { metaKey: true }), true)).toBe("sheet");
    expect(shortcutFor(press("/", { ctrlKey: true, shiftKey: true }), false)).toBe("sheet");
    expect(shortcutFor(press("/"), true)).toBe("box");
  });

  it("lets only chords through while typing", () => {
    expect(isChord(press("Enter", { metaKey: true }), true)).toBe(true);
    expect(isChord(press("/", { ctrlKey: true }), false)).toBe(true);
    expect(isChord(press("?", { shiftKey: true }), true)).toBe(false);
    expect(isChord(press("s"), true)).toBe(false);
    expect(isChord(press("Enter"), true)).toBe(false);
  });

  it("names keys for the platform", () => {
    expect(keyCap("⇧⌘↩", true)).toBe("⇧⌘↩");
    expect(keyCap("⇧⌘↩", false)).toBe("Ctrl+Shift+Enter");
    expect(keyCap("⌃⌘S", false)).toBe("Ctrl+Shift+S");
    expect(keyCap("⇧F", false)).toBe("Shift+F");
    expect(ariaKeyShortcuts("sidebar", true)).toBe("Control+Meta+S");
    expect(ariaKeyShortcuts("approve", false)).toBe("Control+Enter");
  });
});

// Distinct risk: a page's keys must leave with the page. A registration that outlives it keeps
// firing elsewhere (Review's S skipping a card from a Ticket page), and the review of this
// change found exactly that when the list held proxies of the owners' objects.
describe("the keys a page registers", () => {
  it("answer only while registered and available, the newest first", () => {
    const older = { id: "skip" as const, run: () => undefined };
    const newer = { id: "skip" as const, run: () => undefined, available: (from: Element | null) => from === null };
    const stopOlder = registerShortcut(older);
    const stopNewer = registerShortcut(newer);
    expect(shortcutAction("skip")).toBe(newer);
    expect(shortcutAction("skip", {} as Element)).toBe(older);
    stopNewer();
    expect(shortcutAction("skip")).toBe(older);
    stopOlder();
    expect(shortcutAction("skip")).toBeUndefined();
  });
});
