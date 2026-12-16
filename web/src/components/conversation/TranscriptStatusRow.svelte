<script lang="ts">
  /** A status in the thread, drawn as the conversation's one system line (B3). No card,
   *  no box, whatever the tone:
   *
   *  - a failed turn: the red dot, "This turn failed · <reason>". The line itself opens onto
   *    the backend's own words, in a card on the well with a copy button, and Choose another
   *    model stands under it when that is the next step;
   *  - a turn that stopped or was interrupted: the stop icon, "Stopped after 8m 45s";
   *  - what became of a message (align "end"): its words under the bubble, and its actions.
   *
   *  A message that was not delivered says so inside its bubble (UserMessage), not here. */
  import { untrack, type Snippet } from "svelte";
  import type { TranscriptStatus } from "../../lib/conversation/transcript";
  import { statusReason } from "../../lib/conversation/transcript";
  import { openComposerModelPicker } from "../../lib/conversation/modelPicker";
  import SystemLine from "./SystemLine.svelte";
  import BackendWords from "./BackendWords.svelte";
  import DetailsChevron from "./DetailsChevron.svelte";
  import ItemIcon from "./items/ItemIcon.svelte";

  let { status, align = "start", actions: messageActions, ...attributes }: {
    status: TranscriptStatus;
    /** A line about a message stands under that message; a line about a turn starts where the thread does. */
    align?: "start" | "end";
    actions?: Snippet;
    [attribute: `data-${string}`]: string | undefined;
    role?: "status" | "alert";
  } = $props();

  // Open from the start when the backend's words are the only explanation there is.
  let detailsOpen = $state(untrack(() => status.detailOpen === true));
  let root = $state<HTMLElement | null>(null);
  const uid = $props.id();
  const detailsId = `c2-status-details-${uid}`;

  let turnFailed = $derived(align === "start" && status.tone === "error");
  let hasActions = $derived(messageActions !== undefined || status.action === "choose-model" || status.detail !== null);
  let mark = $derived(align === "end" ? null : status.tone === "error" ? "failure" as const : status.tone === "stopped" ? "stop" as const : null);
  // Drawn from the first open on, so closing has something to fold away.
  let detailsDrawn = $state(untrack(() => status.detailOpen === true));
  $effect.pre(() => { if (detailsOpen) detailsDrawn = true; });
  let copied = $state(false);
  async function copyDetails(): Promise<void> {
    try {
      await navigator.clipboard.writeText(status.detail ?? "");
      copied = true;
      setTimeout(() => (copied = false), 1_600);
    } catch {
      copied = false;
    }
  }
</script>

{#snippet lineActions()}
  {#if messageActions}{@render messageActions()}{/if}
  {#if status.action === "choose-model"}
    <button type="button" data-conversation-status-choose-model onclick={() => openComposerModelPicker(root)}>Choose another model</button>
  {/if}
  {#if status.detail}
    <button type="button" aria-expanded={detailsOpen} aria-controls={detailsId} data-conversation-status-details onclick={() => (detailsOpen = !detailsOpen)}>
      Details<DetailsChevron open={detailsOpen} />
    </button>
  {/if}
{/snippet}

{#snippet backendWords()}
  {#if status.detail}<BackendWords id={detailsId} detail={status.detail} open={detailsOpen} />{/if}
{/snippet}

{#snippet failedWords()}This turn failed<span aria-hidden="true">{" · "}</span><span data-conversation-status-next>{statusReason(status)}</span>{/snippet}

{#if turnFailed}
<div class="c2-status" bind:this={root} data-conversation-status-tone={status.tone} {...attributes}>
  {#if status.detail}
    <div class="c2-failed" class:is-open={detailsOpen}>
      <button type="button" class="c2-failed-line" aria-expanded={detailsOpen} aria-controls={detailsId} data-conversation-status-details onclick={() => (detailsOpen = !detailsOpen)}>
        <span class="c2-failed-mark" aria-hidden="true"><span class="c2-failed-dot"></span></span><span class="c2-failed-words">{@render failedWords()}</span>
      </button>
      <div id={detailsId} class="c2-failed-details" role="region" aria-label="What the backend said" inert={!detailsOpen}>
        <div class="c2-failed-details-inner">{#if detailsDrawn}<pre data-conversation-status-detail>{status.detail}</pre>{/if}</div>
      </div>
      <button type="button" class="c2-failed-copy" data-conversation-status-copy aria-label={copied ? "Copied" : "Copy details"} tabindex={detailsOpen ? 0 : -1} onclick={() => void copyDetails()}>
        <ItemIcon name={copied ? "check" : "copy"} size={14} />
      </button>
    </div>
  {:else}
    <SystemLine mark="failure">{@render failedWords()}</SystemLine>
  {/if}
  {#if status.action === "choose-model"}
    <div class="c2-failed-next"><button type="button" data-conversation-status-choose-model onclick={() => openComposerModelPicker(root)}>Choose another model</button></div>
  {/if}
</div>
{:else}
<div class="c2-status" class:c2-status--end={align === "end"} bind:this={root}>
  <SystemLine {mark} {align} actions={hasActions ? lineActions : undefined} below={status.detail ? backendWords : undefined}
    data-conversation-status-tone={status.tone} {...attributes}>
    {status.title}{#if status.next}<span aria-hidden="true">{" · "}</span><span data-conversation-status-next>{status.next}</span>{/if}
  </SystemLine>
</div>
{/if}

<style>
  .c2-status { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; max-width: 100%; }
  .c2-status--end { align-self: flex-end; align-items: flex-end; }
  .c2-status:has(.c2-failed) { align-self: stretch; align-items: stretch; }

  /* A failed turn's line opens, as every item does, into one card on the well. */
  .c2-failed {
    position: relative;
    margin: -6px calc(var(--cv-s2) * -1) 0;
    padding: 0 var(--cv-s2);
    border-radius: var(--cv-r-lg);
    transition: background-color var(--cv-dur-expand) var(--cv-ease-out);
  }
  .c2-failed.is-open { background: var(--cv-well); margin-bottom: var(--cv-s1); }
  .c2-failed-line {
    display: flex;
    align-items: center;
    gap: var(--cv-s2);
    box-sizing: border-box;
    width: calc(100% + var(--cv-s4));
    min-width: 0;
    height: 32px;
    margin: 0 calc(var(--cv-s2) * -1);
    padding: 0 var(--cv-s2);
    border: 0;
    border-radius: var(--cv-r-md);
    background: none;
    color: var(--cv-system-ink);
    font-family: var(--cv-font);
    font-size: var(--cv-type-meta);
    line-height: var(--cv-leading-meta);
    text-align: start;
    cursor: pointer;
    transition: background-color var(--cv-dur-fast) var(--cv-ease-out);
  }
  .c2-failed-line:hover { background: var(--cv-control); color: var(--cv-t2); }
  .c2-failed-line:focus-visible { outline: var(--cv-focus-width) solid var(--cv-accent); outline-offset: calc(var(--cv-focus-width) * -1); }
  .c2-failed.is-open > .c2-failed-line { border-radius: var(--cv-r-lg) var(--cv-r-lg) var(--cv-r-md) var(--cv-r-md); padding-right: 40px; }
  .c2-failed.is-open > .c2-failed-line:not(:hover) { background: transparent; }
  .c2-failed-words { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .c2-failed-mark { flex: none; display: grid; place-items: center; width: var(--cv-mark-slot); height: var(--cv-mark-slot); }
  .c2-failed-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--cv-failure-ink); }
  .c2-failed-details {
    display: grid;
    grid-template-rows: 0fr;
    opacity: 0;
    visibility: hidden;
    transition: grid-template-rows var(--cv-dur-expand) var(--cv-ease-out), opacity var(--cv-dur-expand) var(--cv-ease-out), visibility 0s linear var(--cv-dur-expand);
  }
  .c2-failed.is-open > .c2-failed-details {
    grid-template-rows: 1fr;
    opacity: 1;
    visibility: visible;
    transition: grid-template-rows var(--cv-dur-expand) var(--cv-ease-out), opacity var(--cv-dur-expand) var(--cv-ease-out);
  }
  .c2-failed-details-inner { min-height: 0; overflow: hidden; }
  .c2-failed-details-inner > pre {
    margin: var(--cv-s2) var(--cv-s4) var(--cv-s2) var(--cv-s5);
    max-height: 216px;
    overflow: auto;
    color: var(--cv-t3);
    font-family: var(--cv-mono);
    font-size: var(--cv-type-output);
    line-height: var(--cv-leading-output);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .c2-failed-copy {
    position: absolute;
    top: var(--cv-s1);
    right: var(--cv-s1);
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: 0;
    border-radius: var(--cv-r-md);
    background: transparent;
    color: var(--cv-t3);
    cursor: pointer;
    opacity: 0;
    visibility: hidden;
    transition: opacity var(--cv-dur-fast) var(--cv-ease-out);
  }
  .c2-failed-copy:hover { background: var(--cv-control); color: var(--cv-t1); }
  .c2-failed-copy:focus-visible { outline: var(--cv-focus-width) solid var(--cv-accent); outline-offset: calc(var(--cv-focus-width) * -1); }
  .c2-failed.is-open > .c2-failed-copy { opacity: 1; visibility: visible; }
  @media (pointer: coarse) { .c2-failed-copy { width: 32px; height: 32px; top: 0; right: 0; } }
  /* The next step stands under the line, in the mark's column. */
  .c2-failed-next { display: flex; padding-inline-start: var(--cv-mark-slot); margin-top: var(--cv-s2); }
  .c2-failed-next button {
    height: 24px;
    padding: 0 var(--cv-s2);
    border: 0;
    border-radius: var(--cv-r-md);
    background: none;
    color: var(--cv-system-action-ink);
    font-family: var(--cv-font);
    font-size: var(--cv-type-meta);
    font-weight: var(--cv-weight-label);
    cursor: pointer;
  }
  .c2-failed-next button:hover { background: rgb(255 255 255 / 8%); color: var(--cv-hover-ink); }
  .c2-failed-next button:focus-visible { outline: var(--cv-focus-width) solid var(--cv-accent); outline-offset: 2px; }
  @media (prefers-reduced-motion: reduce) {
    .c2-failed, .c2-failed-line, .c2-failed-details, .c2-failed.is-open > .c2-failed-details, .c2-failed-copy { transition: none; }
  }
</style>
