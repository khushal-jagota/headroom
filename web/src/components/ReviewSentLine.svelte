<script lang="ts">
  import { uploadPresentation } from '../lib/conversation/sentMessages/display';
  import type { SentMessage } from '../lib/conversation/sentMessages/fate';
  import type { ReviewReplyComposer } from '../lib/review/replyComposer.svelte';

  /** The destination's one line, as another screen left it: messages waiting their turn, and
   *  messages that stepped out of it with Try Again, Edit and Remove. Review's own replies are
   *  not here: the box shows them. */
  let { composer }: { composer: ReviewReplyComposer } = $props();
  let busy = $state(false);
  const messages = $derived([...composer.lineFromElsewhere].sort((one, other) => one.sentAtUnixMilliseconds - other.sentAtUnixMilliseconds));

  function wordsOf(message: SentMessage): string {
    const words = message.content.flatMap(piece => piece.piece === 'text' ? [piece.text] : []).join(' ').trim();
    if (words) return words;
    return [...new Set([...(message.attachmentNames ?? []), ...(message.uploads ?? []).map(upload => upload.fileName)])].join(', ');
  }
  async function act(action: () => Promise<unknown>): Promise<void> {
    if (busy) return;
    busy = true;
    try { await action(); } finally { busy = false; }
  }
</script>

{#if messages.length}
  <ul class="review-sent-line" aria-label="Messages still on their way">
    {#each messages as message (message.messageId)}
      {@const shown = uploadPresentation(message)}
      {@const failed = shown?.failed ?? message.fate.kind === 'refused'}
      <li class="review-sent-line-message" class:review-sent-line-message--failed={failed}
        data-review-sent-line={message.messageId} data-review-sent-line-state={failed ? 'failed' : 'waiting'}>
        <span class="review-sent-line-words">{wordsOf(message) || 'Attachment'}</span>
        <span class="review-sent-line-note">{shown?.note ?? (message.fate.kind === 'refused' ? message.fate.reason : 'Waiting…')}</span>
        {#if failed}
          <span class="review-sent-line-actions">
            <button type="button" data-review-sent-line-retry disabled={busy} onclick={() => void act(() => composer.retryInLine(message))}>Try Again</button>
            <button type="button" data-review-sent-line-edit disabled={busy} onclick={() => void act(() => composer.edit(message))}>Edit</button>
            <button type="button" data-review-sent-line-remove disabled={busy} onclick={() => void act(() => composer.removeFromLine(message))}>Remove</button>
          </span>
        {/if}
      </li>
    {/each}
  </ul>
{/if}

<style>
  .review-sent-line{list-style:none;margin:0 0 var(--space-2);padding:0;display:flex;flex-direction:column;gap:var(--space-1)}
  .review-sent-line-message{display:flex;flex-wrap:wrap;align-items:baseline;gap:var(--space-1) var(--space-2);font-size:var(--type-sm);line-height:1.5;color:var(--text-muted)}
  .review-sent-line-words{flex:1 1 12rem;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-default)}
  .review-sent-line-note{color:var(--text-faint)}
  .review-sent-line-message--failed .review-sent-line-note{color:var(--accent-error)}
  .review-sent-line-actions{display:inline-flex;gap:var(--space-2)}
  .review-sent-line-actions button{border:0;background:none;padding:0;font:inherit;color:var(--text-default);cursor:pointer;text-decoration:underline;text-underline-offset:2px}
  .review-sent-line-actions button:disabled{opacity:.5;cursor:default}
</style>
