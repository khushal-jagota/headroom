import { untrack } from 'svelte';
import { AGENT_DID_NOT_CONFIRM } from '../conversation/sentMessages/fate';
import { NOT_SENT_UNREACHABLE } from '../connectionSign';
import type { ReviewReplyComposer } from './replyComposer.svelte';

/** Return refused or uncertain replies once, even if Review closed during the send. */
export function watchReplyRecovery(composer: ReviewReplyComposer): void {
  let returnedText = '';
  $effect(() => {
    const ended = composer.replies.find(reply => reply.fate.kind === 'refused' || reply.fate.kind === 'no_answer'
      || reply.fate.kind === 'uncertain');
    if (!ended || composer.submitting || composer.intakeBusy) return;
    untrack(async () => {
      const fate = ended.fate;
      if (!await composer.edit(ended)) return;
      returnedText = composer.text;
      const reason = fate.kind === 'uncertain' ? AGENT_DID_NOT_CONFIRM : 'Panels did not confirm the send.';
      composer.returnedNote = fate.kind === 'refused'
        ? `Not sent: ${fate.reason}`
        : `May not have arrived: ${reason} Sending it again can deliver it twice.`;
    });
  });
  $effect(() => {
    // The note for a reply that waits for Panels stays while the person edits. It goes when Panels is back.
    if (composer.returnedNote && composer.returnedNote !== NOT_SENT_UNREACHABLE && (composer.sending || composer.text !== returnedText)) {
      composer.returnedNote = undefined;
    }
  });
}
