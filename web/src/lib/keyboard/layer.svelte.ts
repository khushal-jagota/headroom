/* The one keyboard layer for the whole app. It reads the table in shortcuts.ts and decides, for
 * each press, in this order:
 *
 *   an open layer (the command menu, the shortcut sheet, a picker) takes keys first
 *   → ⌘ chords, which work while typing
 *   → esc, which closes what is open, or else leaves the text box
 *   → plain keys, which never fire inside a text box
 *
 * Chords are taken before anything on the page sees them, so a text box cannot swallow ⌘↩.
 * Esc and plain keys wait until everything on the page has had the press: a picker, a menu or
 * a box that answers a key keeps it by calling preventDefault.
 *
 * What a key does lives with whoever owns the thing it acts on. The app registers the keys
 * that work everywhere, and a page registers its own while it is on screen (Review's Approve,
 * a conversation's ⌘J). The newest available registration wins. */
import { untrack } from "svelte";
import { isChord, isTextBox, shortcutFor, type ShortcutId } from "./shortcuts";

export type ShortcutAction = {
  id: ShortcutId;
  /** What it does. `from` is where focus stood when the key was pressed. */
  run: (from: Element | null) => void;
  /** Whether it can run now, with focus where it stands. Unavailable, the key passes to the
   *  page as if no one took it. */
  available?: (from: Element | null) => boolean;
  /** Its name in the command menu, when the action's state changes it ("Close conversation"). */
  label?: () => string;
  /** The faint words after the name in the command menu. */
  detail?: () => string;
};

// Raw: the entries are the owners' own objects, so an unregister finds the one it added.
const registry = $state.raw<{ actions: readonly ShortcutAction[] }>({ actions: [] });

/** Register what a key does while its owner is on screen. Returns the unregister. Untracked,
 *  so an owner that registers from an effect does not depend on the list. */
export function registerShortcut(action: ShortcutAction): () => void {
  untrack(() => { registry.actions = [...registry.actions, action]; });
  return () => untrack(() => { registry.actions = registry.actions.filter((entry) => entry !== action); });
}

/** The action a key runs now, or undefined. */
export function shortcutAction(id: ShortcutId, from: Element | null = null): ShortcutAction | undefined {
  const actions = registry.actions;
  for (let index = actions.length - 1; index >= 0; index -= 1) {
    const action = actions[index];
    if (action.id === id && (action.available?.(from) ?? true)) return action;
  }
  return undefined;
}

/** Run a key's action as if it was pressed. */
export function runShortcut(id: ShortcutId, from: Element | null = null): boolean {
  const action = shortcutAction(id, from);
  if (!action) return false;
  action.run(from);
  return true;
}

/** Esc closes what is open: a drawer, say. Each closer returns whether it closed something. */
const closers: Array<() => boolean> = [];
export function registerEscapeCloser(close: () => boolean): () => void {
  closers.push(close);
  return () => {
    const index = closers.indexOf(close);
    if (index >= 0) closers.splice(index, 1);
  };
}

/** The layers the keyboard layer draws itself. While one is open it takes every key, except
 *  the one that opened it, which closes it. */
export const keyboardOverlay = $state<{ open: "commands" | "sheet" | null }>({ open: null });

function activeElement(): Element | null {
  const element = document.activeElement;
  return element && element !== document.body ? element : null;
}

/** A layer the page draws for itself (a picker's list, a menu, a modal) has every key while
 *  focus is in it. The layer's own overlays are not among them: `keyboardOverlay` rules those. */
function inPageLayer(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[role="listbox"], [role="menu"], [aria-modal="true"], dialog[open]') !== null;
}

/** Start listening. Install after any capture listener that must see keys first (the update
 *  cover's block). Returns the stop. */
export function installKeyboardLayer(): () => void {
  function late(event: KeyboardEvent): void {
    if (event.defaultPrevented) return;
    const target = event.target;
    if (inPageLayer(target)) return;
    if (event.key === "Escape") {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      for (let index = closers.length - 1; index >= 0; index -= 1) {
        if (closers[index]()) { event.preventDefault(); return; }
      }
      if (isTextBox(target) && target instanceof HTMLElement) {
        event.preventDefault();
        target.blur();
      }
      return;
    }
    if (event.repeat || isTextBox(target)) return;
    const id = shortcutFor(event);
    if (id === null || isChord(event)) return;
    const from = activeElement();
    const action = shortcutAction(id, from);
    if (!action) return;
    event.preventDefault();
    action.run(from);
  }

  function early(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return;
    if (isChord(event)) {
      const id = shortcutFor(event)!;
      // An open layer keeps its keys. Its own chord closes it.
      if (keyboardOverlay.open && !(id === "commands" || (id === "sheet" && keyboardOverlay.open === "sheet"))) return;
      if (!keyboardOverlay.open && inPageLayer(event.target)) return;
      const from = activeElement();
      const action = shortcutAction(id, from);
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) action.run(from);
      return;
    }
    if (keyboardOverlay.open) return;
    // Esc and plain keys go last: this listener, added now, runs after every other listener
    // the window has for this press. A press stopped on its way never reaches it, so it
    // removes itself on the next press it sees.
    const after = (seen: Event): void => {
      window.removeEventListener("keydown", after);
      if (seen === event) late(event);
    };
    window.addEventListener("keydown", after);
  }

  window.addEventListener("keydown", early, true);
  return () => window.removeEventListener("keydown", early, true);
}
