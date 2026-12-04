import { flushSync } from "svelte";

const KEY = "panels.rail-focus";

export const RAIL_FOCUS_CHOICES = ["All", "Focus", "Managers only"] as const;
export type RailFocusSetting = 0 | 1 | 2;

function stored(): RailFocusSetting {
  try {
    const value = localStorage.getItem(KEY);
    if (value === "1") return 1;
    if (value === "2") return 2;
  } catch { /* The saved choice is unavailable. */ }
  return 0;
}

export const railFocus = $state({ setting: stored() });
let changingSetting = false;

export function setRailFocus(setting: RailFocusSetting): void {
  if (setting === railFocus.setting) return;
  try {
    // Let pending data render first. Only the render caused by this choice gets a group slide.
    flushSync();
    changingSetting = true;
    railFocus.setting = setting;
    flushSync();
  } finally {
    changingSetting = false;
  }
  try { localStorage.setItem(KEY, String(setting)); } catch { /* The choice still works this visit. */ }
}

export function cycleRailFocus(): void {
  const next = { 0: 1, 1: 2, 2: 0 } as const;
  setRailFocus(next[railFocus.setting]);
}

/** Shift+F cycles the sidebar choices. Plain F belongs to the conversation lens. */
export function keyTogglesRailFocus(event: KeyboardEvent): boolean {
  if (
    event.defaultPrevented
    || event.repeat
    || event.altKey
    || event.ctrlKey
    || event.metaKey
    || !event.shiftKey
    || event.key.toLowerCase() !== "f"
  ) return false;
  const target = event.target;
  return !(target instanceof Element && target.closest(
    "input, textarea, select, [contenteditable]:not([contenteditable=\"false\"]), [role=\"textbox\"]"
  ));
}

/** The Ticket groups Focus takes out of the sidebar. */
export const FOCUS_HIDDEN_GROUPS: ReadonlySet<string> = new Set(["agent", "status_awaiting_approval"]);

/** Focus keeps messages for the owner. Managers only hides every group. */
export function focusVisibleGroups<T extends { key: string; cards: { conversation_signal?: { message_for_owner?: boolean } | null }[] }>(groups: T[], setting: RailFocusSetting): T[] {
  if (setting === 0) return groups;
  if (setting === 2) return [];
  return groups.flatMap(group => {
    if (!FOCUS_HIDDEN_GROUPS.has(group.key)) return [group];
    const cards = group.cards.filter(card => card.conversation_signal?.message_for_owner === true);
    return cards.length ? [{ ...group, cards }] : [];
  });
}

/** Data updates keep the rail's own motion. */
export function focusSlideMs(): number {
  return changingSetting && !matchMedia("(prefers-reduced-motion: reduce)").matches ? 240 : 0;
}
