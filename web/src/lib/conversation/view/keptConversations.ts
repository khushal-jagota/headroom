import type { ConversationViewItem, ConversationViewLens, ConversationViewStatus } from './contracts';
import type { HeldPage } from './reader.svelte';

/** What a closed transcript reader held at the newest line, so the next reader of the same
 *  conversation and lens can draw it at once and ask only for the rows after it.
 *
 *  It is the same state a reader keeps across its own reconnect, moved to the next reader.
 *  The live tail then resumes from `coverage`, exactly as a reconnect does, and a reset or
 *  a gap reads the whole newest page again. */
export type KeptConversation = {
    timeline: HeldPage;
    status: ConversationViewStatus;
    coverage: number;
    safeReadThroughSequence: number;
    newestReadWitness: ConversationViewItem | null | undefined;
};

/** The screen keeps the last few conversations it read. Each reader is already bounded to
 *  300 items and 512 KiB of inline text, so eight of them stay within a few MiB. */
export const KEPT_CONVERSATIONS = 8;
const kept = new Map<string, KeptConversation>();
const keyFor = (conversationId: string, lens: ConversationViewLens): string => `${lens}:${conversationId}`;

export function keepConversation(conversationId: string, lens: ConversationViewLens, value: KeptConversation): void {
    const key = keyFor(conversationId, lens);
    kept.delete(key);
    kept.set(key, value);
    while (kept.size > KEPT_CONVERSATIONS) kept.delete(kept.keys().next().value!);
}

export function keptConversation(conversationId: string, lens: ConversationViewLens): KeptConversation | null {
    const key = keyFor(conversationId, lens);
    const value = kept.get(key);
    if (value === undefined) return null;
    // A read is a use: it moves to the newest end.
    kept.delete(key);
    kept.set(key, value);
    return value;
}

export function forgetKeptConversation(conversationId: string, lens: ConversationViewLens): void { kept.delete(keyFor(conversationId, lens)); }

export function forgetKeptConversations(): void { kept.clear(); }
