import { createRawSnippet } from "svelte";
import { render } from "svelte/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import StageTopCard from "../src/components/stage/StageTopCard.svelte";
import { foldedActionCount } from "../src/lib/stage/topLineFold";
import { keyTogglesStageSidebar, liftTopLine, shownTopLine } from "../src/lib/stage/frame.svelte";

function insideTheDesktopWindow(): void {
  vi.stubGlobal("document", { documentElement: { hasAttribute: (name: string) => name === "data-desktop-window" } });
}

describe("the Stage's top card", () => {
  afterEach(() => vi.unstubAllGlobals());

  // Distinct risk: the card is the same in a browser and in the app. Only the app gets the
  // window's drag region, which in a browser would be a dead strip over the page.
  it("draws the sidebar button everywhere, and the window's drag region only in the desktop window", () => {
    const browser = render(StageTopCard, { props: { reviewCount: 2 } }).body;
    expect(browser).toContain(`aria-label="Hide sidebar"`);
    expect(browser).not.toContain("window-drag-region");
    insideTheDesktopWindow();
    expect(render(StageTopCard, { props: { reviewCount: 2 } }).body).toContain("window-drag-region");
  });
});

describe("the top line", () => {
  it("shows the newest page's line, and gives the line back when that page leaves", () => {
    const first = createRawSnippet(() => ({ render: () => "<div>first</div>" }));
    const second = createRawSnippet(() => ({ render: () => "<div>second</div>" }));
    const releaseFirst = liftTopLine(first);
    const releaseSecond = liftTopLine(second);
    expect(shownTopLine()).toBe(second);
    releaseSecond();
    expect(shownTopLine()).toBe(first);
    releaseFirst();
    expect(shownTopLine()).toBeNull();
  });

  it("hides and shows the sidebar on ⌃⌘S only", () => {
    const key = (init: Partial<KeyboardEvent>) => keyTogglesStageSidebar({ key: "s", ctrlKey: true, metaKey: true, altKey: false, shiftKey: false, repeat: false, defaultPrevented: false, ...init } as KeyboardEvent);
    expect(key({})).toBe(true);
    expect(key({ key: "S" })).toBe(true);
    expect(key({ ctrlKey: false })).toBe(false);
    expect(key({ metaKey: false })).toBe(false);
    expect(key({ shiftKey: true })).toBe(false);
    expect(key({ repeat: true })).toBe(false);
    expect(key({ key: "\\" })).toBe(false);
  });
});

describe("a narrow top line", () => {
  // A place 300 wide, three actions 100 wide, the "•••" button 30 wide, 12 between parts.
  const line = (rowWidth: number) => foldedActionCount({
    rowWidth, contextWidth: 300, contextMinWidth: 140, actionWidths: [100, 100, 100], actionGap: 0, rowGap: 12, moreWidth: 30
  });

  it("shortens the place to 140 before any action folds", () => {
    expect(line(140 + 12 + 300)).toBe(0);
  });

  it("then folds the actions, last first, making room for the menu button", () => {
    expect(line(140 + 12 + 300 - 1)).toBe(1);
    expect(line(140 + 12 + 200 + 30)).toBe(1);
    expect(line(140 + 12 + 200 + 30 - 1)).toBe(2);
    expect(line(100)).toBe(3);
  });

  it("keeps a place shorter than the floor at its own width", () => {
    expect(foldedActionCount({ rowWidth: 80 + 12 + 300, contextWidth: 80, contextMinWidth: 140, actionWidths: [100, 100, 100], actionGap: 0, rowGap: 12, moreWidth: 30 })).toBe(0);
  });
});
