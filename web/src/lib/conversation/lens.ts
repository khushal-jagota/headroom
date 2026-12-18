/** The three ways to read one conversation record: Focus, Team and Full. */
import { threadItems, type ThreadItem } from "./threadLayout";
import type { TranscriptRow } from "./transcript";
import type { HeldPrompt } from "./wire";
import { CONVERSATION_VIEW_LENSES, type ConversationViewLens } from "./view/contracts";

export type ConversationLens = ConversationViewLens;
export const CONVERSATION_LENSES = CONVERSATION_VIEW_LENSES;

/** Each lens's name, left to right on the switch. */
export const CONVERSATION_LENS_NAMES: Record<ConversationLens, string> = {
  focus: "Focus",
  team: "Team",
  full: "Full"
};

/** The next lens to the right, and Focus after Full: what F and a press on the switch do. */
export function nextConversationLens(lens: ConversationLens): ConversationLens {
  return CONVERSATION_LENSES[(CONVERSATION_LENSES.indexOf(lens) + 1) % CONVERSATION_LENSES.length];
}

export function conversationLensStorageKey(conversationId: string): string {
  return `panels.conversation.lens.${conversationId}`;
}

export function conversationLensPreference(conversationId: string | null): ConversationLens {
  if (conversationId === null) return "focus";
  try {
    const stored = typeof window === "undefined"
      ? null
      : window.localStorage.getItem(conversationLensStorageKey(conversationId));
    return CONVERSATION_LENSES.find(lens => lens === stored) ?? "focus";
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

/** Held prompts are messages too. Focus shows the owner's, Team also another agent's, and Full
 *  also Panels' own. */
export function heldPromptIsInLens(
  prompt: Pick<HeldPrompt, "sender" | "recipient" | "sender_label">,
  lens: ConversationLens,
  ownerSenderLabel: string
): boolean {
  if (lens === "full") return true;
  if (lens === "team" && prompt.sender != null) return true;
  return prompt.sender?.kind === "owner"
    || (
      prompt.sender == null
      && prompt.recipient == null
      && prompt.sender_label === ownerSenderLabel
    );
}

/** The lenses that show a held prompt. */
export function heldPromptLenses(
  prompt: Pick<HeldPrompt, "sender" | "recipient" | "sender_label">,
  ownerSenderLabel: string
): ConversationLens[] {
  return CONVERSATION_LENSES.filter(lens => heldPromptIsInLens(prompt, lens, ownerSenderLabel));
}
