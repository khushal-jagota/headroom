/* The Stage: the one frame every page stands in, in a browser and in the desktop app. It holds
 * the sidebar's two cards (the window's own controls at the top, the places outside the list
 * at the foot) and the page, one inset panel whose top line says where the page lives and
 * carries what is on screen's actions. The desktop app's preload marks the page root with
 * `data-desktop-window` (desktop/src/preload.ts) on a Mac, where the window has no title bar:
 * that changes only the room for the window buttons. */
import { untrack, type Snippet } from "svelte";
import { MediaQuery } from "svelte/reactivity";
import { artifactViewerWindow } from "../artifactViewer.svelte";
import { COMPACT_LAYOUT_MEDIA_QUERY } from "../compactLayout";

/** True only inside the desktop app's main frame on a Mac. Read when a component starts, never at import. */
export function isDesktopWindow(): boolean {
  return typeof document !== "undefined" && document.documentElement.hasAttribute("data-desktop-window");
}

/** The wide layout, where the Stage stands. A phone (720px or less) keeps its own bottom bar,
 *  and each page keeps its top line in place. */
const compactLayout = new MediaQuery(COMPACT_LAYOUT_MEDIA_QUERY, false);
export const wideLayout = { get current(): boolean { return !compactLayout.current; } };

/** Whether the sidebar is hidden while no artifact is open. Kept for this run of the app
 *  only (owner: not across a restart). */
const restingSidebar = $state({ hidden: false });

/** Whether the sidebar is hidden. An open artifact covers the whole window, so the sidebar
 *  steps aside for it unless the reader brought it back. */
export const stageSidebar = {
  get hidden(): boolean {
    return artifactViewerWindow.open > 0 ? !artifactViewerWindow.sidebarShown : restingSidebar.hidden;
  }
};

export function toggleStageSidebar(): void {
  if (artifactViewerWindow.open > 0) artifactViewerWindow.sidebarShown = !artifactViewerWindow.sidebarShown;
  else restingSidebar.hidden = !restingSidebar.hidden;
}

/** ⌃⌘S hides and shows the sidebar, the macOS standard. */
export function keyTogglesStageSidebar(event: KeyboardEvent): boolean {
  return event.ctrlKey && event.metaKey && !event.altKey && !event.shiftKey && !event.repeat
    && !event.defaultPrevented && event.key.toLowerCase() === "s";
}

/** What the open pages hand to the top line. The newest one shows: a page that arrives while
 *  the one before it is still leaving (a Review card) takes the line at once. */
type Lifted = { id: number; snippet: Snippet };
let nextLiftId = 0;
const topLines = $state<Lifted[]>([]);

/** Hand a page's line (its place on the left, its actions on the right) to the top line; the
 *  returned function takes it back. */
export function liftTopLine(line: Snippet): () => void {
  const id = nextLiftId++;
  // Untracked, so a page that lifts from an effect does not depend on the list.
  untrack(() => topLines.push({ id, snippet: line }));
  return () => untrack(() => {
    const index = topLines.findIndex(entry => entry.id === id);
    if (index >= 0) topLines.splice(index, 1);
  });
}

export function shownTopLine(): Snippet | null {
  return topLines.at(-1)?.snippet ?? null;
}

/** The page's name, as its large title says it, and whether that title has passed under the
 *  top line. StageTopLine keeps it; the page's line (PageLine) shows it after the place. */
export const stageTopLineName = $state({ text: "", titleGone: false });

/** Whether a conversation stands open over the page. ConversationPane keeps it. */
export const stageConversation = $state({ opened: false });

/** The name joins the place while the title is out of view, and while a conversation is open. */
export function stageTopLineNameShown(): boolean {
  return !!stageTopLineName.text && (stageTopLineName.titleGone || stageConversation.opened);
}

/** What opens in the sidebar's bottom card (StageBottomCard), one at a time. */
export type StageDrawer = "settled" | "usage" | "settings";
