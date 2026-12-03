import { untrack } from 'svelte';
import { replyEndNote, type ReviewReplyComposer } from './replyComposer.svelte';

/** Return refused or uncertain replies to the field and keep the warning beside the draft. */
export class ReviewReplyRecovery {
  note = $state<string>();
  #recoveredText = '';

  constructor(composer: ReviewReplyComposer) {
    $effect(() => {
      const ended = composer.replies.find(reply => reply.fate.kind === 'refused' || reply.fate.kind === 'no_answer'
        || reply.fate.kind === 'uncertain');
      if (!ended || composer.submitting || composer.intakeBusy) return;
      untrack(async () => {
        const unsure = ended.fate.kind !== 'refused';
        const reason = replyEndNote(ended);
        if (!await composer.edit(ended)) return;
        this.#recoveredText = composer.text;
        this.note = unsure
          ? `May not have arrived: ${reason} Sending it again can deliver it twice.`
          : `Not sent: ${reason}`;
      });
    });
    $effect(() => {
      if (this.note && (composer.sending || composer.text !== this.#recoveredText)) {
        untrack(() => { this.note = undefined; });
      }
    });
  }
}
