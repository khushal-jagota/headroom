<script lang="ts">
  import { getContext, onMount, tick, untrack } from 'svelte';
  import type { CredentialRequestRowBody } from '../../lib/conversation/view/contracts';
  import { CREDENTIAL_REQUEST_READ_ONLY, CREDENTIAL_REQUEST_DRAFTS, CredentialRequestDraft, pastedKeyNote, type CredentialRequestDrafts } from '../../lib/conversation/credentialRequest.svelte';
  import { CredentialRequestWireError, mutateCredentialRequest } from '../../lib/conversation/wire';
  import ItemIcon from './items/ItemIcon.svelte';
  import ItemRing from './items/ItemRing.svelte';

  /** A key request in the thread, under the row that needed it. While it waits it is an open
   *  card on the well: a row with the ring and "Needs a key", then the form. Once settled it
   *  is one still row, "API key saved" + the provider, with the key's icon back in the slot. */
  let { request, requester }: {
    request: CredentialRequestRowBody;
    /** Who asked, at the row's end, where the card stands outside its conversation. */
    requester?: string;
  } = $props();
  const paneReadOnly = getContext<(() => boolean) | undefined>(CREDENTIAL_REQUEST_READ_ONLY);
  const readOnly = $derived(paneReadOnly?.() ?? false);
  const uid = $props.id();
  const paneDrafts = getContext<(() => CredentialRequestDrafts) | undefined>(CREDENTIAL_REQUEST_DRAFTS);
  const draft = $derived.by(() => {
    const cache = paneDrafts?.();
    let value = cache?.get(request.request_id);
    if (!value) { value = new CredentialRequestDraft(request.name); cache?.set(request.request_id, value); }
    return value;
  });
  const current = $derived(draft.local ?? request);
  let root = $state<HTMLElement>();
  let nameInput = $state<HTMLInputElement>();
  let secretInput = $state<HTMLInputElement>();
  let result = $state<HTMLDivElement>();
  let reviewButton = $state<HTMLButtonElement>();
  let previousRequest = untrack(() => request);
  onMount(() => {
    const closeHelp = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && draft.helpOpen) {
        event.preventDefault(); event.stopPropagation(); draft.helpOpen = false;
      }
    };
    window.addEventListener('keydown', closeHelp, true);
    return () => window.removeEventListener('keydown', closeHelp, true);
  });
  $effect(() => {
    if (request.state !== 'pending') {
      draft.clearSecret(); draft.helpOpen = false;
      if (draft.local?.state === 'pending') draft.local = null;
    }
    if (request === previousRequest) return;
    if (request.request_id !== previousRequest.request_id) {
      draft.name = request.name; draft.clearSecret(); draft.helpOpen = false;
      draft.error = ''; draft.invalid = null; draft.stale = false; draft.saveFailed = false; draft.reviewed = false;
    }
    previousRequest = request;
    draft.local = null;
    if (request.state !== 'pending') {
      draft.clearSecret(); draft.helpOpen = false;
    }
  });
  const replacement = $derived(current.replacement !== null);
  /** A fields request asks for several named values in place of one key. */
  const requestedFields = $derived(current.auth_kind === 'fields' ? current.fields ?? [] : null);
  const hasSecret = $derived(requestedFields
    ? requestedFields.every((field) => !!draft.fields[field.name]?.trim())
    : !!draft.secret.trim());
  /** "How to get a key" is offered only where the request says how. */
  const hasHelp = $derived(!!(current.help || current.help_url));
  /** Save goes once there is a key to save, as a question's Next goes once there is an answer. */
  const canSave = $derived(hasSecret && (replacement || !!draft.name.trim()));
  function enterField(name: string, value: string): void {
    draft.fields = { ...draft.fields, [name]: value };
    corrected('secret', value);
  }
  /** A file field reads the file here and keeps only its text in memory, never in storage. */
  async function chooseFile(name: string, input: HTMLInputElement): Promise<void> {
    const target = draft;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    // The server keeps at most 16384 characters per field; a larger file is not a key.
    const text = file.size > 65536 ? null : await file.text();
    // A save, decline or another request can settle while the file reads.
    if (target !== draft || target.busy || current.state !== 'pending') return;
    if (text === null || Array.from(text).length > 16384) {
      target.error = 'That file is too large for a key.'; target.invalid = 'secret'; return;
    }
    target.files = { ...target.files, [name]: file.name };
    enterField(name, text);
  }
  /** The one key input, or the first field that still needs a value. */
  function focusSecret(): void {
    if (!requestedFields) { secretInput?.focus(); return; }
    const empty = requestedFields.find((field) => !draft.fields[field.name]?.trim()) ?? requestedFields[0];
    if (empty) root?.querySelector<HTMLElement>(`[data-credential-field="${empty.name}"]`)?.focus();
  }
  /** The record says what the person did, in the button's word: Decline is "declined". */
  const settledLabel = $derived(
    current.state === 'rejected' ? 'API key declined'
      : current.state === 'replaced' ? 'API key replaced'
      : current.state === 'reused' ? 'API key reused'
      : 'API key saved'
  );
  /** The waiting card folds to its row and back from the row itself. */
  let cardOpen = $state(true);
  function ownsFocus(): boolean { return !!root?.contains(document.activeElement); }
  async function focusResult(): Promise<void> { await tick(); if (ownsFocus() || document.activeElement === document.body) result?.focus(); }
  function corrected(field: 'name' | 'secret', value: string): void {
    if (draft.invalid === field && value.trim()) { draft.invalid = null; draft.error = ''; }
    if (draft.saveFailed) { draft.saveFailed = false; draft.error = ''; }
  }
  async function invalidField(field: 'name' | 'secret', message: string): Promise<void> {
    draft.invalid = field; draft.error = message; draft.saveFailed = false;
    await tick();
    if (field === 'name') nameInput?.focus();
    else focusSecret();
  }
  function inputKey(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); void submit(); }
  }
  async function submit(): Promise<void> {
    const submittingDraft = draft;
    if (readOnly || submittingDraft.busy || submittingDraft.stale || current.state !== 'pending') return;
    if (!submittingDraft.name.trim()) return invalidField('name', 'Enter a key name.');
    if (!hasSecret) return invalidField('secret', requestedFields ? 'Enter every field.' : 'Paste the API key.');
    const fields = requestedFields;
    const value = fields
      ? Object.fromEntries(fields.map((field) => [field.name, submittingDraft.fields[field.name] ?? '']))
      : submittingDraft.secret;
    const ownedBefore = ownsFocus();
    submittingDraft.busy = true; submittingDraft.error = ''; submittingDraft.invalid = null; submittingDraft.saveFailed = false;
    try {
      const resolved = await mutateCredentialRequest(current.request_id, 'save', {
        name: replacement ? current.name : submittingDraft.name.trim(), value,
        expected_revision: current.replacement?.revision ?? null
      });
      const focus = ownsFocus() || ownedBefore && document.activeElement === document.body;
      submittingDraft.local = resolved; submittingDraft.clearSecret(); submittingDraft.helpOpen = false;
      if (focus) await focusResult();
    } catch (reason) {
      if (reason instanceof CredentialRequestWireError && reason.stale) {
        const focus = ownsFocus() || ownedBefore && document.activeElement === document.body;
        submittingDraft.clearSecret(); submittingDraft.stale = true; submittingDraft.busy = false;
        submittingDraft.error = 'This key changed. Review it before you replace it. Your replacement was not saved.';
        await tick(); if (focus) reviewButton?.focus();
      } else { submittingDraft.error = reason instanceof Error ? reason.message : 'Could not save. Try again.'; submittingDraft.saveFailed = true; }
    } finally { submittingDraft.busy = false; }
  }
  async function action(kind: 'reject' | 'review' | 'retry-delivery'): Promise<void> {
    const submittingDraft = draft;
    if (readOnly || submittingDraft.busy) return;
    const ownedBefore = ownsFocus();
    submittingDraft.busy = true; submittingDraft.error = ''; submittingDraft.invalid = null;
    try {
      const response = await mutateCredentialRequest(current.request_id, kind);
      const focus = ownsFocus() || ownedBefore && document.activeElement === document.body;
      submittingDraft.local = response; submittingDraft.busy = false;
      if (kind === 'review') {
        submittingDraft.clearSecret(); submittingDraft.stale = false; submittingDraft.saveFailed = false; submittingDraft.reviewed = true;
        await tick(); if (focus) focusSecret();
      } else {
        submittingDraft.clearSecret(); submittingDraft.helpOpen = false;
        if (focus) await focusResult();
      }
    } catch (reason) { submittingDraft.error = reason instanceof Error ? reason.message : 'The request could not be completed.'; }
    finally { submittingDraft.busy = false; }
  }
</script>

{#snippet keyNote(note: { text: string; removes: boolean } | null)}
  {#if note}<p class="k-note" class:is-caution={note.removes} data-credential-key-note>{note.text}</p>{/if}
{/snippet}

{#snippet sentence(waiting: boolean, label: string, preview: string)}
  {#if waiting}<ItemRing />{:else}<span class="k-icon-slot"><ItemIcon name="key" /></span>{/if}
  <span class="k-row-label" id={`${uid}-label`}>{label}</span>
  <span class="k-row-preview" title={preview}>{preview}</span>
  {#if requester}<span class="k-row-ended" data-credential-requester>{requester}</span>{/if}
{/snippet}

<section bind:this={root} class="key-request" class:is-open={current.state === 'pending' && !readOnly && cardOpen}
  class:is-waiting={current.state === 'pending'} aria-label={`${current.provider} API key request`}
  data-conversation-row="credential_request" data-credential-request={current.request_id} data-credential-state={current.state}>
  {#if current.state !== 'pending'}
    <div bind:this={result} class="k-row is-still" role="status" tabindex="-1" data-credential-record="">
      {@render sentence(false, settledLabel, current.provider)}
    </div>
    {#if current.delivery?.status === 'queued'}<p class="k-note k-after">Result queued for the agent.</p>
    {:else if current.delivery?.status === 'refused'}
      <div class="k-after k-delivery"><p class="k-note">Result did not reach the agent.</p>
        {#if !readOnly}<button class="k-btn second" type="button" disabled={draft.busy} onclick={() => void action('retry-delivery')}>{draft.busy ? 'Sending…' : 'Retry delivery'}</button>{/if}
      </div>
    {:else if current.delivery?.status === 'uncertain'}<p class="k-note k-after is-caution">Delivery is uncertain. Check the conversation before another attempt.</p>
    {:else if current.delivery?.status === 'canceled'}<p class="k-note k-after">Result delivery canceled.</p>{/if}
    {#if draft.error}<p class="k-error k-after" role="alert">{draft.error}</p>{/if}
  {:else if readOnly}
    <div class="k-row is-still" data-credential-record="">{@render sentence(true, 'Needs a key', `${current.provider} API key`)}</div>
  {:else}
    <button type="button" class="k-row" aria-expanded={cardOpen} aria-controls={`${uid}-card`} onclick={() => cardOpen = !cardOpen}>
      {@render sentence(true, 'Needs a key', replacement ? `Replace the ${current.provider} API key` : `${current.provider} API key`)}
    </button>
    <div id={`${uid}-card`} class="k-details" inert={!cardOpen}><div class="k-details-inner">
    <form class="k-body" autocomplete="off" aria-labelledby={`${uid}-label`} aria-describedby={draft.error && !draft.invalid ? `${uid}-error` : undefined}
      onsubmit={(event) => { event.preventDefault(); void submit(); }}>
      {#if current.use}<p class="k-words">{current.use}</p>{/if}
      <!-- Each field says what it is: the name the key is saved under (in the mono of a
           variable, editable unless it replaces one) and the secret itself. -->
      <div class="k-field">
        <span class="k-label" aria-hidden={replacement ? undefined : 'true'}>Key name</span>
        {#if replacement}<span class="k-fixed-name">{current.name}</span>
        {:else}<label class="k-input"><input bind:this={nameInput} bind:value={draft.name} aria-label="Key name" placeholder="KEY_NAME" autocomplete="off" spellcheck="false" disabled={draft.busy} aria-invalid={draft.invalid === 'name' ? 'true' : undefined} aria-describedby={draft.invalid === 'name' ? `${uid}-error` : undefined} onkeydown={inputKey} oninput={(event) => corrected('name', event.currentTarget.value)} /></label>{/if}
      </div>
      {#if !draft.stale && requestedFields}
        <!-- A fields request: one private input per named value; a file field takes a file. -->
        {#each requestedFields as field (field.name)}
          <div class="k-field">
            <span class="k-label" aria-hidden="true">{field.name}</span>
            {#if field.file}
              <div class="k-file">
                <input type="file" hidden data-credential-field-file={field.name} disabled={draft.busy} onchange={(event) => void chooseFile(field.name, event.currentTarget)} />
                <button type="button" class="k-btn second" data-credential-field={field.name} aria-label={`Choose a file for ${field.name}`} aria-describedby={draft.invalid === 'secret' ? `${uid}-error` : undefined} disabled={draft.busy} onclick={(event) => (event.currentTarget.previousElementSibling as HTMLInputElement | null)?.click()}>{draft.files[field.name] ? 'Choose another file' : 'Choose file'}</button>
                <span class="k-file-name">{draft.files[field.name] ?? 'No file chosen'}</span>
              </div>
            {:else}
              <label class="k-input"><input type="password" value={draft.fields[field.name] ?? ''} data-credential-field={field.name} aria-label={field.name} autocomplete="off" spellcheck="false" disabled={draft.busy} aria-invalid={draft.invalid === 'secret' && !draft.fields[field.name]?.trim() ? 'true' : undefined} aria-describedby={draft.invalid === 'secret' ? `${uid}-error` : undefined} onkeydown={inputKey} oninput={(event) => enterField(field.name, event.currentTarget.value)} /></label>
              {@render keyNote(pastedKeyNote(draft.fields[field.name] ?? '', false))}
            {/if}
          </div>
        {/each}
      {:else if !draft.stale}
        <div class="k-field">
          <span class="k-label" aria-hidden="true">{replacement ? 'New API key' : 'API key'}</span>
          <label class="k-input"><input bind:this={secretInput} bind:value={draft.secret} type={draft.revealed ? 'text' : 'password'} aria-label={replacement ? 'New API key' : 'API key'} placeholder={replacement ? 'Paste the new key' : 'Paste the key'} autocomplete="off" spellcheck="false" disabled={draft.busy} aria-invalid={draft.invalid === 'secret' ? 'true' : undefined} aria-describedby={draft.invalid === 'secret' ? `${uid}-error` : undefined} onkeydown={inputKey} oninput={(event) => corrected('secret', event.currentTarget.value)} />
            <button type="button" class="k-reveal" aria-label={draft.revealed ? 'Hide API key' : 'Show API key'} aria-pressed={draft.revealed} disabled={draft.busy} onclick={() => draft.revealed = !draft.revealed}><ItemIcon name="eye" /></button>
          </label>
          {@render keyNote(pastedKeyNote(draft.secret, current.auth_kind === 'bearer'))}
        </div>
      {/if}
      {#if replacement}<p class="k-note">Replaces this key everywhere it is used.</p>{/if}
      {#if hasHelp && draft.helpOpen}<p class="k-help-text" id={`${uid}-help`}>{current.help ?? ''} {#if current.help_url}<a href={current.help_url} target="_blank" rel="noreferrer">{current.provider} guide ↗</a>{/if}</p>{/if}
      {#if draft.error}<p id={`${uid}-error`} class="k-error" role="alert">{draft.error}</p>{/if}
      {#if draft.stale}<button bind:this={reviewButton} type="button" class="k-btn second k-review" disabled={draft.busy} onclick={() => void action('review')}>Review current key</button>{/if}
      {#if draft.reviewed}<p class="k-note">Current key · updated just now</p>{/if}
      <div class="k-acts">
        {#if hasHelp}<button type="button" class="k-help" aria-expanded={draft.helpOpen} aria-controls={`${uid}-help`} onclick={() => draft.helpOpen = !draft.helpOpen}>How to get a key<ItemIcon name="chevron" size={14} /></button>{/if}
        <button type="button" class="k-btn second" data-credential-decline disabled={draft.busy} onclick={() => void action('reject')}>Decline</button>
        {#if !draft.stale}<button type="submit" class="k-btn prim" data-credential-save disabled={draft.busy || !canSave}>{draft.busy ? 'Saving…' : draft.saveFailed ? 'Retry' : replacement ? 'Replace key' : 'Save key'}</button>{/if}
      </div>
    </form>
    </div></div>
  {/if}
</section>

<style>
  /* The card: the row and, while it waits open, the form, on the well. The geometry is the
     conversation item's (items/ConversationItem.svelte), so the row never moves. */
  .key-request{position:relative;min-width:0;margin:0 calc(var(--cv-s2) * -1);padding:0 var(--cv-s2);border-radius:var(--cv-r-lg);overflow-wrap:anywhere;font-family:var(--cv-font);transition:background-color var(--cv-dur-expand) var(--cv-ease-out),margin-bottom var(--cv-dur-expand) var(--cv-ease-out)}
  .key-request.is-open{background:var(--cv-well);margin-bottom:var(--cv-s1)}

  /* The row: 32 tall, one sentence. */
  .k-row{display:flex;align-items:center;gap:var(--cv-s2);box-sizing:border-box;width:calc(100% + var(--cv-s4));min-width:0;height:32px;margin:0 calc(var(--cv-s2) * -1);padding:0 var(--cv-s2);border:0;border-radius:var(--cv-r-md);background:transparent;color:var(--cv-t3);font:var(--cv-weight-body) var(--cv-type-control)/var(--cv-leading-control) var(--cv-font);text-align:start;cursor:pointer;transition:background-color var(--cv-dur-fast) var(--cv-ease-out)}
  .k-row.is-still{cursor:default}
  button.k-row:hover{background:var(--cv-control)}
  .k-row:focus-visible{outline:var(--cv-focus-width) solid var(--cv-accent);outline-offset:calc(var(--cv-focus-width) * -1)}
  .k-row:focus:not(:focus-visible){outline:none}
  .key-request.is-open>.k-row{border-radius:var(--cv-r-lg) var(--cv-r-lg) var(--cv-r-md) var(--cv-r-md);padding-right:40px}
  .key-request.is-open>.k-row:not(:hover){background:transparent}
  .k-icon-slot{flex:none;display:flex;width:var(--cv-mark-slot);height:var(--cv-mark-slot);color:var(--cv-t3)}
  .k-row-label{flex:none;white-space:nowrap;color:var(--cv-narration-ink)}
  /* What needs the person stays in the accent, hovered or not. */
  .key-request.is-waiting .k-row-label{color:var(--cv-accent)}
  .k-row-preview{flex:0 1 auto;min-width:0;max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--cv-system-ink)}
  .k-row-ended{flex:none;white-space:nowrap;color:var(--cv-system-ink);font-size:var(--cv-type-caption);line-height:var(--cv-leading-caption)}

  /* The form grows from the row and folds back into it; out of reach while folded. */
  .k-details{display:grid;grid-template-rows:0fr;opacity:0;visibility:hidden;transition:grid-template-rows var(--cv-dur-expand) var(--cv-ease-out),opacity var(--cv-dur-expand) var(--cv-ease-out),visibility 0s linear var(--cv-dur-expand)}
  .key-request.is-open>.k-details{grid-template-rows:1fr;opacity:1;visibility:visible;transition:grid-template-rows var(--cv-dur-expand) var(--cv-ease-out),opacity var(--cv-dur-expand) var(--cv-ease-out)}
  .k-details-inner{min-height:0;overflow:hidden}

  .k-body{display:flex;flex-direction:column;gap:var(--cv-s3);margin:0;padding:var(--cv-s4) var(--cv-s4) var(--cv-s4) var(--cv-s5);min-width:0}
  .k-body p{margin:0}
  .k-body>.k-words:first-child{margin-top:-5px}
  .k-words{color:var(--cv-t3);font:var(--cv-weight-body) var(--cv-type-meta)/var(--cv-leading-meta) var(--cv-font)}
  .k-field{display:flex;flex-direction:column;gap:6px;min-width:0}
  .k-label{color:var(--cv-t2);font:var(--cv-weight-label) var(--cv-type-code)/var(--cv-leading-meta) var(--cv-font)}
  .k-input{display:flex;align-items:center;box-sizing:border-box;height:36px;min-width:0;padding:0 var(--cv-s1) 0 var(--cv-s3);border-radius:var(--cv-r-md);background:var(--cv-canvas);box-shadow:inset 0 0 0 1px transparent;transition:box-shadow var(--cv-dur-fast) var(--cv-ease-out)}
  .k-input:focus-within{box-shadow:inset 0 0 0 1px var(--cv-accent-line)}
  .k-input input{all:unset;flex:1;min-width:0;height:100%;color:var(--cv-t1);font:var(--cv-weight-body) var(--cv-type-code)/var(--cv-leading-code) var(--cv-mono)}
  /* The design's placeholder grey: the pane's placeholder token is lighter than drawn. */
  .k-input input::placeholder{color:#6a6a6a;font-family:var(--cv-font)}
  .k-input input:disabled{opacity:.6}
  .k-fixed-name{align-self:flex-start;padding:2px var(--cv-s2);border-radius:var(--cv-r-sm);background:var(--cv-control);color:var(--cv-t1);font:var(--cv-weight-body) var(--cv-type-code)/var(--cv-leading-code) var(--cv-mono)}
  .k-reveal{flex:none;display:grid;place-items:center;width:28px;height:28px;padding:0;border:0;border-radius:var(--cv-r-sm);background:transparent;color:var(--cv-t3);cursor:pointer;transition:background-color var(--cv-dur-fast) var(--cv-ease-out)}
  .k-reveal:hover,.k-reveal[aria-pressed="true"]{color:var(--cv-t1)}
  .k-reveal:hover{background:var(--cv-control)}
  .k-file{display:flex;flex-wrap:wrap;align-items:center;gap:var(--cv-s2);min-width:0}
  .k-file-name{min-width:0;color:var(--cv-t2);font:var(--cv-weight-body) var(--cv-type-code)/var(--cv-leading-code) var(--cv-mono)}
  .k-help{display:inline-flex;align-items:center;gap:2px;margin-right:auto;padding:0;border:0;background:transparent;color:var(--cv-t3);font:var(--cv-weight-body) var(--cv-type-code)/var(--cv-leading-meta) var(--cv-font);cursor:pointer;transition:color var(--cv-dur-fast) var(--cv-ease-out)}
  .k-help:hover{color:var(--cv-t1)}
  .k-help :global(svg){transition:transform var(--cv-dur-expand) var(--cv-ease-out)}
  .k-help[aria-expanded="true"] :global(svg){transform:rotate(90deg)}
  .k-help-text{color:var(--cv-t3);font:var(--cv-weight-body) var(--cv-type-code)/var(--cv-leading-meta) var(--cv-font)}
  .k-help-text a{color:var(--cv-t2)}
  .k-acts{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:var(--cv-s2);margin-top:var(--cv-s1)}
  .k-btn{box-sizing:border-box;height:32px;padding:0 14px;border:0;border-radius:var(--cv-r-md);font:var(--cv-weight-label) var(--cv-type-meta)/32px var(--cv-font);cursor:pointer;transition:background-color var(--cv-dur-fast) var(--cv-ease-out),opacity var(--cv-dur-fast) var(--cv-ease-out)}
  .k-btn.prim{background:var(--cv-primary-fill);color:var(--cv-primary-ink)}
  .k-btn.prim:disabled{opacity:.35;cursor:default}
  .k-btn.second{background:var(--cv-control);color:var(--cv-t2)}
  .k-btn.second:hover:not(:disabled){background:var(--cv-control-hover)}
  .k-btn.second:disabled{opacity:.6;cursor:default}
  .k-review{align-self:flex-start}
  .k-btn:focus-visible,.k-reveal:focus-visible,.k-help:focus-visible,.k-help-text a:focus-visible{outline:var(--cv-focus-width) solid var(--cv-accent);outline-offset:var(--cv-focus-offset)}

  /* Quiet notes: what a save keeps, a replacement, and where a settled result stands. */
  .k-note,.k-error{margin:0;color:var(--cv-t3);font:var(--cv-weight-body) var(--cv-type-code)/var(--cv-leading-meta) var(--cv-font)}
  .k-note.is-caution{color:var(--cv-caution)}
  .k-error{color:var(--cv-danger)}
  /* Under a settled row, in line with its label. */
  .k-after{margin:0 0 var(--cv-s1) var(--cv-s5)}
  .k-delivery{display:flex;flex-wrap:wrap;align-items:center;gap:var(--cv-s2)}
  .k-row[role="status"]:focus{outline:none}
  @media (max-width:560px){.k-input input{font-size:16px}}
  @media (prefers-reduced-motion:reduce){.key-request,.k-row,.k-details,.key-request.is-open>.k-details,.k-help :global(svg),.k-input,.k-btn{transition:none}}
</style>
