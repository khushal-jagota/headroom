import { expect, it, vi } from 'vitest';

const stored = vi.hoisted(() => [] as unknown[][]);
vi.mock('../src/lib/conversation/ownerSend', async (original) => ({
  ...(await original<typeof import('../src/lib/conversation/ownerSend')>()),
  postOwnerSend: vi.fn(async () => ({ fate: 'queued', queue_position: 1, conversation_id: 'conversation-1' }))
}));
vi.mock('../src/lib/review/sendAttempts', async (original) => ({
  ...(await original<typeof import('../src/lib/review/sendAttempts')>()),
  rememberReviewAttempts: vi.fn(async (_key: string, _metadata: string, attempts: unknown[]) => { stored.push(attempts); return true; })
}));

import { ReviewReplyComposer } from '../src/lib/review/replyComposer.svelte';

// A reply that home holds for a busy agent is done at acceptance: the composer records it,
// and nothing about it stays stored for a reload to check again.
it('ends a queued reply at acceptance and stores nothing of it', async () => {
  const composer = new ReviewReplyComposer({
    draftKey: 'review-accepted-test', attachmentDraftId: 'review-accepted-test', owner: { kind: 'chief', id: 'chief' },
    destination: () => 'conversation-1', attemptKey: 'review-accepted-attempts', attemptMetadataKey: 'review-accepted-meta'
  });
  composer.ready = true;
  composer.text = 'Use Postgres, please.';
  await composer.send(3);
  expect(composer.accepted).toEqual({ through: 3 });
  expect(composer.attempts).toEqual([]);
  expect(stored.at(-1)).toEqual([]);
});
