import { expect, it, vi } from 'vitest';

vi.mock('../src/lib/conversation/ownerSend', async (original) => ({
  ...(await original<typeof import('../src/lib/conversation/ownerSend')>()),
  postOwnerSend: vi.fn(async () => ({ fate: 'queued', queue_position: 1, conversation_id: 'conversation-1' }))
}));

import { messageDraftKey, textDraft } from '../src/lib/conversation/composerDraft';
import { ReviewReplyComposer } from '../src/lib/review/replyComposer.svelte';
import { sentMessageLedgerFor } from '../src/lib/conversation/sentMessages/ledger.svelte';

// A reply that home holds for a busy agent is done at acceptance: the composer counts it as
// sent, and the ledger keeps it as held for the conversation, not as a reply still going.
it('ends a queued reply at acceptance and keeps it as held in the ledger', async () => {
  const composer = new ReviewReplyComposer({
    draftKey: 'review-accepted-test', attachmentDraftId: 'review-accepted-test', owner: { kind: 'chief', id: 'chief' },
    destination: () => 'conversation-1', attemptKey: 'review-accepted-attempts', attemptMetadataKey: 'review-accepted-meta'
  });
  composer.ready = true;
  const page = textDraft(messageDraftKey({ kind: 'chief', id: 'chief' }));
  page.text = 'Use Postgres, please.';
  expect(composer.text).toBe(page.text);
  await composer.send(3);
  await vi.waitFor(() => expect(composer.accepted).toEqual({ through: 3 }));
  expect(page.text).toBe('');
  expect(composer.replies).toEqual([]);
  expect(composer.sending).toBe(false);
  expect(sentMessageLedgerFor({ kind: 'chief', id: 'chief' }).messages.map(message => [message.sentFrom, message.fate.kind]))
    .toEqual([['review-accepted-test', 'held']]);
});
