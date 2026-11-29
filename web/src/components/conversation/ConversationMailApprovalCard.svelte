<script lang="ts">
  /** A mail an agent proposed. The owner sends or declines it here; the home does the send. */
  import { getContext } from 'svelte';
  import type { MailApprovalRowBody } from '../../lib/conversation/view/contracts';
  import { CREDENTIAL_REQUEST_READ_ONLY } from '../../lib/conversation/credentialRequest.svelte';
  import { decideMailApproval } from '../../lib/conversation/wire';
  import AskShell from './AskShell.svelte';
  import SystemLine from './SystemLine.svelte';

  let { approval, framed = true }: { approval: MailApprovalRowBody; framed?: boolean } = $props();
  const paneReadOnly = getContext<(() => boolean) | undefined>(CREDENTIAL_REQUEST_READ_ONLY);
  const readOnly = $derived(paneReadOnly?.() ?? false);
  const uid = $props.id();
  let local = $state<MailApprovalRowBody | null>(null);
  let busy = $state(false);
  let error = $state('');
  const current = $derived(local && local.approval_id === approval.approval_id && approval.state === 'pending' ? local : approval);
  const outcome = $derived(({
    pending: 'Waiting for you',
    sending: 'Sending',
    sent: 'Sent',
    declined: 'Declined',
    failed: 'Not sent',
    uncertain: 'Send outcome unknown',
  } as const)[current.state]);

  async function decide(approve: boolean): Promise<void> {
    if (busy) return;
    busy = true; error = '';
    try { local = await decideMailApproval(current.approval_id, approve); }
    catch (cause) { error = cause instanceof Error ? cause.message : 'The decision could not be saved.'; }
    finally { busy = false; }
  }
</script>

{#snippet answers()}
  <button type="button" class="cv-button cv-button--outline" data-mail-decline disabled={busy} onclick={() => void decide(false)}>Decline</button>
  <button type="button" class="cv-button cv-button--primary" data-mail-send disabled={busy} onclick={() => void decide(true)}>{busy ? 'Sending…' : 'Send mail'}</button>
{/snippet}

<section class="mail-approval" aria-label="Mail for approval" data-conversation-row="mail_approval" data-mail-approval={current.approval_id} data-mail-state={current.state}>
  {#if current.state !== 'pending' || readOnly}
    <div role="status">
      <SystemLine mark="dot">Mail · {current.subject || '(no subject)'} · to {current.to.join(', ')} · {outcome}</SystemLine>
      {#if (current.state === 'failed' || current.state === 'uncertain') && current.detail}<p class="note is-caution">{current.detail}</p>{/if}
      {#if error}<p class="note is-danger" role="alert">{error}</p>{/if}
    </div>
  {:else}
    <AskShell kind="proposal" eyebrow="Needs your approval" title="Send this mail?" titleId={`${uid}-title`} description={current.reason} {framed} footerEnd={answers}>
      <dl class="headers" aria-labelledby={`${uid}-title`}>
        <dt>From</dt><dd>{current.account}</dd>
        <dt>To</dt><dd>{current.to.join(', ')}</dd>
        <dt>Subject</dt><dd>{current.subject || '(no subject)'}</dd>
      </dl>
      <pre class="body">{current.body}</pre>
      {#if error}<p class="note is-danger" role="alert">{error}</p>{/if}
    </AskShell>
  {/if}
</section>

<style>
  .mail-approval{width:100%;min-width:0;box-sizing:border-box;overflow-wrap:anywhere;font-family:var(--cv-font)}
  .headers{display:grid;grid-template-columns:auto 1fr;gap:4px var(--cv-s3);margin:0;font:var(--cv-weight-body) var(--cv-type-meta)/var(--cv-leading-meta) var(--cv-font)}
  .headers dt{color:var(--cv-t3)}
  .headers dd{margin:0;color:var(--cv-t1);min-width:0}
  .body{margin:var(--cv-s3) 0 0;max-height:240px;overflow:auto;padding:var(--cv-s3);border:1px solid var(--cv-line-strong);border-radius:var(--cv-r-md);background:var(--cv-canvas);color:var(--cv-t1);white-space:pre-wrap;font:var(--cv-weight-body) var(--cv-type-ui)/var(--cv-leading-ui) var(--cv-font)}
  .note{margin:var(--cv-s2) 0 0;font:var(--cv-weight-body) var(--cv-type-meta)/var(--cv-leading-meta) var(--cv-font);color:var(--cv-t3)}
  .note.is-caution{color:var(--cv-caution)}
  .note.is-danger{color:var(--cv-danger)}
</style>
