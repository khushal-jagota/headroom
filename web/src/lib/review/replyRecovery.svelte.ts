import { untrack } from 'svelte';
import { replyEndNote, type ReviewReplyComposer } from './replyComposer.svelte';

/** The warning beside a returned draft. It belongs to the reply, not to one copy of its card:
 *  the card and the bar under an artifact share one composer, and whichever of them is on
 *  screen shows it. */
type ReturnedReply = { note: string | undefined; text: string };
const returnedReplies = new WeakMap<ReviewReplyComposer, ReturnedReply>();

function returnedReplyOf(composer: ReviewReplyComposer): ReturnedReply {
  const known = returnedReplies.get(composer);
  if (known) return known;
  const returned = $state<ReturnedReply>({ note: undefined, text: '' });
  returnedReplies.set(composer, returned);
  return returned;
}

/** Return refused or uncertain replies to the field and keep the warning beside the draft. */
export class ReviewReplyRecovery {
  #returned: ReturnedReply;

  get note(): string | undefined {
    return this.#returned.note;
  }

  constructor(composer: ReviewReplyComposer) {
    const returned = returnedReplyOf(composer);
    this.#returned = returned;
    $effect(() => {
      const ended = composer.replies.find(reply => reply.fate.kind === 'refused' || reply.fate.kind === 'no_answer'
        || reply.fate.kind === 'uncertain');
      if (!ended || composer.submitting || composer.intakeBusy) return;
      untrack(async () => {
        const unsure = ended.fate.kind !== 'refused';
        const reason = replyEndNote(ended);
        // Each copy of the card hears the same ending. The first one returns the draft.
        if (!await composer.edit(ended)) return;
        returned.text = composer.text;
        returned.note = unsure
          ? `May not have arrived: ${reason} Sending it again can deliver it twice.`
          : `Not sent: ${reason}`;
      });
    });
    $effect(() => {
      if (returned.note && (composer.sending || composer.text !== returned.text)) {
        untrack(() => { returned.note = undefined; });
      }
    });
  }
}
