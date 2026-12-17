import { readConversation, readEventsAfter } from '../conversation/wire';
import type { ReviewAskItem, ReviewMessageItem } from '../navigation/contracts';
import { askKey } from './queue';
import { unreadOwnerMessages } from './messages';

// Only the next card observes these reads. Mount takes its snapshot once, including
// an in-flight read. A new queue mark needs a different snapshot.
const snapshot = {
  gcTime: 0,
  staleTime: Infinity,
  retry: false,
  meta: { followsChangeStream: false },
};

export function reviewMessages(item: ReviewMessageItem) {
  const id = item.conversation_id;
  return {
    ...snapshot,
    queryKey: ['review-messages', id, item.owner_read_through_sequence, item.latest_sequence, item.waiting_since],
    queryFn: async () => {
      const view = await readConversation(id);
      const after = view.owner_read_through_sequence;
      return { after, messages: unreadOwnerMessages(await readEventsAfter(id, after), after) };
    },
  };
}

export function reviewQuestion(item: ReviewAskItem) {
  return {
    ...snapshot,
    queryKey: ['review-question', askKey(item)],
    queryFn: () => readConversation(item.conversation_id),
  };
}
