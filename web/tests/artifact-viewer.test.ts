/** The artifact viewer as a small browser: which presses and keys inside the artifact are the
 *  viewer's, what its bar names, and how an open viewer moves the sidebar aside.
 *
 * The frame wiring needs a real browser. These are the decisions it makes, each of which can
 * send a reader to the wrong place: an outside page into the frame, a screenshot into Chrome,
 * or a Back key into a text field. */
import { describe, expect, it } from "vitest";
import {
  artifactViewerOpened,
  EMPTY_FRAME_STATE,
  frameLinkAction,
  nextFrameState,
  framePageLabel,
  viewerKeyAction
} from "../src/lib/artifactViewer.svelte";
import { toggleStageSidebar, stageSidebar } from "../src/lib/stage/frame.svelte";

const web = { protocol: "https:", host: "panels.test" };
const app = { protocol: "panels:", host: "screens" };
const link = (href: string, target = "", isDownload = false) => ({ url: new URL(href), target, isDownload });
const plain = {} as const;

describe("a press on a link inside the artifact", () => {
  it("leaves a Panels file to load in the frame, where Back returns from it", () => {
    expect(frameLinkAction(link("https://panels.test/files/tickets/t_1/shot.png"), plain, web, false)).toBeNull();
    expect(frameLinkAction(link("panels://screens/files/tickets/t_1/shot.png"), plain, app, true)).toBeNull();
  });

  it("keeps a Panels file that asks for the whole window inside the frame", () => {
    expect(frameLinkAction(link("https://panels.test/files/tickets/t_1/shot.png", "_top"), plain, web, false)).toBe("inside");
  });

  it("keeps a Panels file that asks for a new window in the viewer on desktop, and in a tab on the web", () => {
    const file = "panels://screens/files/tickets/t_1/other.html";
    expect(frameLinkAction(link(file, "_blank"), plain, app, true)).toBe("inside");
    expect(frameLinkAction(link(file), { metaKey: true }, app, true)).toBe("inside");
    expect(frameLinkAction(link("https://panels.test/files/tickets/t_1/other.html", "_blank"), plain, web, false)).toBeNull();
  });

  it("sends an outside page that would replace the artifact outside", () => {
    expect(frameLinkAction(link("https://github.com/org/repo/pull/1"), plain, web, false)).toBe("outside");
    expect(frameLinkAction(link("https://github.com/org/repo/pull/1", "_top"), plain, app, true)).toBe("outside");
  });

  it("leaves an outside page that already asks for a new tab to the browser", () => {
    expect(frameLinkAction(link("https://github.com/org/repo", "_blank"), plain, web, false)).toBeNull();
    expect(frameLinkAction(link("https://github.com/org/repo"), { metaKey: true }, app, true)).toBeNull();
  });

  it("hands an app link to the desktop app, and leaves it to the browser on the web", () => {
    expect(frameLinkAction(link("slack://channel?id=1"), plain, app, true)).toBe("outside");
    expect(frameLinkAction(link("slack://channel?id=1"), plain, web, false)).toBeNull();
  });

  it("leaves downloads, other buttons, and scripts alone", () => {
    expect(frameLinkAction(link("https://github.com/a.zip", "", true), plain, web, false)).toBeNull();
    expect(frameLinkAction(link("https://github.com/a"), { button: 1 }, web, false)).toBeNull();
    expect(frameLinkAction(link("javascript:void(0)"), plain, app, true)).toBeNull();
    expect(frameLinkAction(link("https://panels.test/not-found", "_top"), plain, web, false)).toBe("inside");
    expect(frameLinkAction(link("https://panels.test/#/workspace", "_parent"), plain, web, false)).toBe("inside");
  });
});

describe("a key pressed while the viewer is open", () => {
  const key = (value: string, extra: Partial<KeyboardEvent> = {}) =>
    ({ key: value, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, defaultPrevented: false, ...extra });

  it("hands Escape to the page under the viewer, unless the artifact or a text field takes it", () => {
    expect(viewerKeyAction(key("Escape"), false, false)).toBe("page");
    expect(viewerKeyAction(key("Escape"), true, true)).toBeNull();
    expect(viewerKeyAction(key("Escape", { defaultPrevented: true }), false, true)).toBeNull();
  });

  it("goes back and forward with Command on desktop, but not while typing", () => {
    expect(viewerKeyAction(key("[", { metaKey: true }), false, true)).toBe("back");
    expect(viewerKeyAction(key("ArrowLeft", { metaKey: true }), false, true)).toBe("back");
    expect(viewerKeyAction(key("]", { metaKey: true }), false, true)).toBe("forward");
    expect(viewerKeyAction(key("ArrowLeft", { metaKey: true }), true, true)).toBeNull();
    expect(viewerKeyAction(key("ArrowLeft", { metaKey: true, shiftKey: true }), false, true)).toBeNull();
  });

  // Distinct risk: a key pressed inside the frame never reaches the page, so without this
  // ⌘↩ in an artifact's own field, or ⌘K anywhere in it, does nothing.
  it("hands the app's ⌘ keys to the page, also from a text field, in the browser and the app", () => {
    expect(viewerKeyAction(key("s", { metaKey: true, ctrlKey: true }), false, true, true)).toBe("page");
    expect(viewerKeyAction(key("s", { metaKey: true, ctrlKey: true }), false, false, true)).toBe("page");
    expect(viewerKeyAction(key("Enter", { metaKey: true }), true, false, true)).toBe("page");
    expect(viewerKeyAction(key("k", { ctrlKey: true }), false, false, false)).toBe("page");
    expect(viewerKeyAction(key("k", { metaKey: true, defaultPrevented: true }), false, false, true)).toBeNull();
    expect(viewerKeyAction(key("s"), false, false, true)).toBeNull();
  });

  it("leaves the history keys to the browser on the web", () => {
    expect(viewerKeyAction(key("[", { metaKey: true }), false, false)).toBeNull();
  });
});

describe("the page the bar names", () => {
  const opened = new URL("https://panels.test/files/tickets/t_1/artifacts/design.html");

  it("names nothing while the frame is on the artifact that was opened", () => {
    expect(framePageLabel(opened, null)).toBeNull();
    expect(framePageLabel(opened, new URL("https://panels.test/files/tickets/t_1/artifacts/design.html#part"))).toBeNull();
  });

  it("names the file the artifact moved to, and the site of an outside page", () => {
    expect(framePageLabel(opened, new URL("https://panels.test/files/tickets/t_1/artifacts/first%20shot.png"))).toBe("first shot.png");
    expect(framePageLabel(opened, new URL("https://example.test/page"))).toBe("example.test");
  });
});

describe("the frame's history after it reaches a page of another site", () => {
  const design = new URL("https://panels.test/files/tickets/t_1/artifacts/design.html");
  const opened = nextFrameState(EMPTY_FRAME_STATE, { readable: true, url: design, canGoBack: false, canGoForward: false });

  it("keeps Back live and remembers the last page it could read", () => {
    const outside = nextFrameState(opened, { readable: false });
    expect(outside).toEqual({ url: null, canGoBack: true, canGoForward: false, outside: true, lastKnownUrl: design });
    expect(nextFrameState(outside, { readable: false }).lastKnownUrl).toEqual(design);
  });

  it("reads the frame again once Back returns it to a Panels page", () => {
    const outside = nextFrameState(opened, { readable: false });
    expect(nextFrameState(outside, { readable: true, url: design, canGoBack: false, canGoForward: true }))
      .toEqual({ url: design, canGoBack: false, canGoForward: true, outside: false, lastKnownUrl: design });
  });

  it("offers no Back for an unreadable page when it knew no page before", () => {
    expect(nextFrameState(EMPTY_FRAME_STATE, { readable: false }).canGoBack).toBe(false);
  });
});

describe("the sidebar while an artifact is open", () => {
  it("steps aside for the viewer, comes back on the reader's toggle, and returns to rest on close", () => {
    expect(stageSidebar.hidden).toBe(false);
    const close = artifactViewerOpened();
    expect(stageSidebar.hidden).toBe(true);
    toggleStageSidebar();
    expect(stageSidebar.hidden).toBe(false);
    close();
    expect(stageSidebar.hidden).toBe(false);
    const again = artifactViewerOpened();
    expect(stageSidebar.hidden).toBe(true);
    again();
  });
});
