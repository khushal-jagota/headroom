/* The one table of keyboard shortcuts. Every key Panels answers on the web and in the desktop
 * app is here, with its name: the keyboard layer (layer.svelte.ts) matches presses against it,
 * and the command menu, the shortcut sheet, the tooltips and the key caps all read their keys
 * from it, so a key and its label cannot disagree.
 *
 * Keys are written in Mac glyphs. On Windows and Linux, ⌘ is Ctrl, ⇧ is Shift, ↩ is Enter, and
 * ⌃⌘S is Ctrl+Shift+S. */

export type ShortcutId =
  | "commands" | "review" | "usage" | "settings" | "sidebar" | "focus" | "box" | "sheet"
  | "conversation" | "lens" | "approve" | "sendBack" | "skip" | "openTicket" | "reviewNew" | "reviewSkipped";

/** A chord holds ⌘ (Ctrl), so it works while typing. A plain key never fires in a text box. */
type Shortcut = { keys: readonly string[]; chord: boolean; aria: string };

export const SHORTCUTS: Readonly<Record<ShortcutId, Shortcut>> = {
  commands: { keys: ["⌘K"], chord: true, aria: "Mod+K" },
  review: { keys: ["⌘I"], chord: true, aria: "Mod+I" },
  usage: { keys: ["⌘U"], chord: true, aria: "Mod+U" },
  settings: { keys: ["⌘,"], chord: true, aria: "Mod+Comma" },
  sidebar: { keys: ["⌃⌘S"], chord: true, aria: "Sidebar" },
  focus: { keys: ["⇧F"], chord: false, aria: "Shift+F" },
  box: { keys: ["/"], chord: false, aria: "/" },
  sheet: { keys: ["?"], chord: false, aria: "?" },
  conversation: { keys: ["⌘J"], chord: true, aria: "Mod+J" },
  lens: { keys: ["F"], chord: false, aria: "F" },
  approve: { keys: ["⌘↩"], chord: true, aria: "Mod+Enter" },
  sendBack: { keys: ["⇧⌘↩"], chord: true, aria: "Shift+Mod+Enter" },
  skip: { keys: ["S"], chord: false, aria: "S" },
  openTicket: { keys: ["O"], chord: false, aria: "O" },
  reviewNew: { keys: ["N"], chord: false, aria: "N" },
  reviewSkipped: { keys: ["⇧S"], chord: false, aria: "Shift+S" },
};

/** Whether keys read as a Mac's. An iPad with a keyboard is a Mac here too. */
export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return true;
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || "";
  return /Mac|iPhone|iPad|iPod/i.test(platform) || !/Win|Linux|CrOS|Android/i.test(platform);
}

/** One key press, as the person's platform names it: "⌘K" on a Mac, "Ctrl+K" elsewhere. */
export function keyCap(glyphs: string, mac = isMacPlatform()): string {
  if (mac) return glyphs;
  return glyphs
    .replace("⌃⌘S", "Ctrl+Shift+S")
    .replace("⇧⌘", "Ctrl+Shift+")
    .replace(/⌘/g, "Ctrl+")
    .replace(/⇧/g, "Shift+")
    .replace(/↩/g, "Enter");
}

/** The caps for a shortcut, one per press. */
export function shortcutCaps(id: ShortcutId, mac = isMacPlatform()): string[] {
  return SHORTCUTS[id].keys.map((glyphs) => keyCap(glyphs, mac));
}

/** The `aria-keyshortcuts` value for a shortcut. */
export function ariaKeyShortcuts(id: ShortcutId, mac = isMacPlatform()): string {
  const aria = SHORTCUTS[id].aria;
  if (aria === "Sidebar") return mac ? "Control+Meta+S" : "Control+Shift+S";
  return aria.replace("Mod", mac ? "Meta" : "Control");
}

/** The attributes a control with a key wears: its shortcut for the shared tooltip and for
 *  assistive technology, and the name the tooltip shows when the control's own is not it. */
export function shortcutAttributes(id: ShortcutId, label?: string): Record<string, string> {
  return { "data-shortcut": id, "aria-keyshortcuts": ariaKeyShortcuts(id), ...(label ? { "data-shortcut-label": label } : {}) };
}

type Press = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

/** Which shortcut a press is, or null. Whether it may fire where focus stands is the layer's
 *  decision, not this one's. */
export function shortcutFor(press: Press, mac = isMacPlatform()): ShortcutId | null {
  if (press.altKey) return null;
  const key = press.key;
  const lower = key.length === 1 ? key.toLowerCase() : key;
  const sidebar = mac ? press.ctrlKey && press.metaKey && !press.shiftKey : press.ctrlKey && !press.metaKey && press.shiftKey;
  if (sidebar && lower === "s") return "sidebar";
  // ⌘ alone on a Mac, Ctrl alone elsewhere.
  const mod = mac ? press.metaKey && !press.ctrlKey : press.ctrlKey && !press.metaKey;
  if (mod) {
    if (key === "Enter") return press.shiftKey ? "sendBack" : "approve";
    // Some layouts need Shift for "/".
    if (key === "/") return "sheet";
    if (press.shiftKey) return null;
    if (lower === "k") return "commands";
    if (lower === "i") return "review";
    if (lower === "u") return "usage";
    if (key === ",") return "settings";
    if (lower === "j") return "conversation";
    return null;
  }
  if (press.metaKey || press.ctrlKey) return null;
  if (key === "?") return "sheet";
  if (key === "/") return "box";
  if (press.shiftKey) {
    if (lower === "s") return "reviewSkipped";
    return lower === "f" ? "focus" : null;
  }
  if (lower === "n") return "reviewNew";
  if (lower === "f") return "lens";
  if (lower === "s") return "skip";
  if (lower === "o") return "openTicket";
  return null;
}

/** Whether a press is a chord, which works while typing and from inside an open artifact. */
export function isChord(press: Press, mac = isMacPlatform()): boolean {
  const id = shortcutFor(press, mac);
  if (id === null) return false;
  // ? and / are plain keys, ⌘/ is the chord for the same sheet.
  if (id === "sheet") return press.metaKey || press.ctrlKey;
  return SHORTCUTS[id].chord;
}

/** Whether focus is in a place where typed letters are text. */
export function isTextBox(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element || typeof element.closest !== "function") return false;
  return element.isContentEditable || element.closest(
    "input, textarea, select, [contenteditable]:not([contenteditable=\"false\"]), [role=\"textbox\"]"
  ) !== null;
}
