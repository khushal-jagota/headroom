import { fateSentence } from '../conversation/composer';
import type { DeliveredMessage } from '../conversation/wire';

/** ``sent`` is a reply home accepted. Its later delivery shows in the recipient's conversation. */
export type ReplyStatus = 'preparing' | 'uploading' | 'upload-failed' | 'waiting' | 'checking' | 'sending'
  | 'connection-failed' | 'failed' | 'uncertain' | 'sent';

/** What a send answer, or a later outcome read as one, makes of a Review reply.
 *
 * A send is done when home accepts it, whether the agent takes it now or holds it for
 * later. Every success answer is ``sent``, which is what the send button's tick says and
 * what lets the card finish. A failure after acceptance shows in the recipient's
 * conversation, not here. Null takes away a reply that home accepted and then dropped on purpose.
 */
export function reviewReplyOutcome(delivery: DeliveredMessage, current: ReplyStatus):
  { status: ReplyStatus; note: string } | null {
  switch (delivery.fate) {
    case 'accepted': return { status: 'sent', note: 'Accepted for delivery' };
    case 'queued': return { status: 'sent', note: 'Queued' };
    case 'started': return { status: 'sent', note: 'Sent' };
    case 'injected': return { status: 'sent', note: 'Sent to the running turn' };
    case 'uncertain': return { status: 'uncertain', note: 'The agent did not confirm receipt.' };
    // A suppression the send itself answered is a failure. One read later, live or after
    // a reload, is a message home accepted and then dropped, which takes the reply away.
    case 'suppressed': if (current !== 'sending') return null;
  }
  return { status: 'failed', note: fateSentence(delivery) ?? 'The reply was not sent.' };
}
