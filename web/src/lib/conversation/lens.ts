/** The two ways to read one conversation record. */
import { threadItems, type ThreadItem } from "./threadLayout";
import type { TranscriptRow } from "./transcript";
import type { HeldPrompt } from "./wire";

export type ConversationLens = "focus" | "full";

export function conversationLensStorageKey(conversationId: string): string {
  return `panels.conversation.lens.${conversationId}`;
}

export function conversationLensPreference(conversationId: string | null): ConversationLens {
  if (conversationId === null) return "focus";
  try {
    const stored = typeof window === "undefined"
      ? null
      : window.localStorage.getItem(conversationLensStorageKey(conversationId));
    return stored === "full" || stored === "focus" ? stored : "focus";
  } catch {
    return "focus";
  }
}

export function rememberConversationLensPreference(conversationId: string | null, lens: ConversationLens): void {
  if (conversationId === null) return;
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(conversationLensStorageKey(conversationId), lens);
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
