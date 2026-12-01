import type { ReviewMessageItem } from '../types';
import { workspaceAddress } from '../workspaceAddress';
import type { ConversationEvent } from '../conversation/wire';
import { readDraftPieces, saveDraftPieces } from '../conversation/sentMessages/store';
import type { SentMessagePiece } from '../conversation/wire';

export type OwnerMessage = Extract<ConversationEvent, {kind: 'message_to_owner'}>;
export function unreadOwnerMessages(events: readonly ConversationEvent[], after: number): OwnerMessage[] {
  return events.filter((event): event is OwnerMessage => event.kind === 'message_to_owner' && event.sequence > after);
}
export function reviewMessageHref(item: ReviewMessageItem): string {
  const owner = item.owner_kind === 'chief' ? {kind:'chief' as const} : {kind:item.owner_kind,id:item.owner_id};
  return workspaceAddress(owner,undefined,undefined,item.conversation_id);
}
// Review drafts keep their files in the sent-message store, under their own keys. They never
// become sends; they survive a card unmount, Skip, and a page reload.
export const draftStorageKey = (id:string) => `review-draft:${id}`;
export const attemptStorageKey = (id:string) => `review-reply:${id}`;
export async function readReviewDraft(id:string) { return readDraftPieces(draftStorageKey(id)); }
export async function saveReviewDraft(id:string, content:SentMessagePiece[]):Promise<boolean> {
  return saveDraftPieces(draftStorageKey(id), content);
}
