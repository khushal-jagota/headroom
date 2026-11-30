/** The two ways to read one conversation record. */
import { threadItems, type ThreadItem } from "./threadLayout";
import type { TranscriptRow } from "./transcript";
import type { HeldPrompt } from "./wire";

export type ConversationLens = "focus" | "full";

const CONVERSATION_LENS_STORAGE_KEY = "panels.conversation.lens";

/** Read the browser-wide reading preference. Missing, malformed, and unavailable storage
 * all use Focus, which is the safe first-use view. */
export function conversationLensPreference(): ConversationLens {
  try {
    const stored = typeof window === "undefined"
      ? null
      : window.localStorage.getItem(CONVERSATION_LENS_STORAGE_KEY);
    return stored === "full" || stored === "focus" ? stored : "focus";
  } catch {
    return "focus";
  }
}

/** Keep one lens preference for this browser, independent of conversation identity. */
export function rememberConversationLensPreference(lens: ConversationLens): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(CONVERSATION_LENS_STORAGE_KEY, lens);
    }
  } catch {
    // A private or restricted browser can still use the lens for this mounted pane.
  }
}

/** Build every turn from the complete record, then hide rows outside the selected lens. */
export function conversationThreadItemsForLens(
  rows: readonly TranscriptRow[],
  visibleRows: readonly TranscriptRow[],
  lens: ConversationLens
): ThreadItem[] {
  if (lens === "full") return threadItems(rows);
  const visibleKeys = new Set(visibleRows.map((row) => row.key));
  return threadItems(rows, (row) => visibleKeys.has(row.key));
}

/** Held prompts are messages too, but only owner-authored ones belong in Focus. */
export function heldPromptIsInLens(
  prompt: Pick<HeldPrompt, "sender" | "recipient" | "sender_label">,
  lens: ConversationLens,
  ownerSenderLabel: string
): boolean {
  if (lens === "full") return true;
  return prompt.sender?.kind === "owner"
    || (
      prompt.sender == null
      && prompt.recipient == null
      && prompt.sender_label === ownerSenderLabel
    );
}

/** An unmodified F press toggles a lens unless an editable control owns the key. */
export function keyTogglesConversationLens(event: KeyboardEvent): boolean {
  if (
    event.defaultPrevented
    || event.repeat
    || event.altKey
    || event.ctrlKey
    || event.metaKey
    || event.shiftKey
    || event.key.toLowerCase() !== "f"
  ) return false;
  const target = event.target;
  return !(target instanceof Element && target.closest(
    "input, textarea, select, [contenteditable]:not([contenteditable=\"false\"]), [role=\"textbox\"]"
  ));
}
