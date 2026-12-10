import { expect, it, vi } from 'vitest';

const posted = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock('../src/lib/conversation/ownerSend', async (original) => ({
  ...(await original<typeof import('../src/lib/conversation/ownerSend')>()),
  postOwnerSend: vi.fn(async (_path: string, body: Record<string, unknown>) => { posted.push(body); throw new Error('stop after the post'); })
}));

import { ReviewReplyComposer } from '../src/lib/review/replyComposer.svelte';

// Review read Chief's conversation once, when it opened. After Chief started a new
// conversation, a send still named the old one, and home refused it until a reload.
it('sends a Chief message to the conversation Chief is in at send time', async () => {
  let chiefConversation = 'conversation-1';
  const composer = new ReviewReplyComposer({
    draftKey: 'review-chief-destination-test', attachmentDraftId: 'review-chief-destination-test', owner: { kind: 'chief', id: 'chief' },
    destination: () => chiefConversation, attemptKey: 'review-chief-destination-attempts', attemptMetadataKey: 'review-chief-destination-meta'
  });
  // Review opened while Chief was in its first conversation.
  composer.uploadDestination = { kind: 'chief', id: 'chief', expected_conversation_id: 'conversation-1' };
  composer.ready = true;
  chiefConversation = 'conversation-2';
  composer.text = 'Use Postgres, please.';
  await composer.send(0);
  await vi.waitFor(() => expect(posted).toHaveLength(1));
  expect(posted[0]).toMatchObject({ conversation_id: 'conversation-2' });
  expect(composer.uploadDestination.expected_conversation_id).toBe('conversation-2');
});
