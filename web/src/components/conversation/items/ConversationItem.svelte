<script lang="ts">
  /** One conversation item: a row that reads as one sentence, icon · label · preview, and,
   *  when it has more to say, the card it opens into.
   *
   *  The label is narration ink, the preview system ink, both at weight 400; the preview ends
   *  in an ellipsis at 420 px. While the thing runs or waits, the ring takes the icon's slot;
   *  when it is done, its icon comes back. An open row and its details are one card on the
   *  well, and the row does not move when it opens: the card's background arrives around it,
   *  and the details grow with a height animation. The copy button sits at the open row's end
   *  and is only there, for pointer and Tab alike, while the card is open.
   *
   *  The row's words and details are the caller's: an item knows its layout, not its meaning. */
  import { untrack, type Snippet } from "svelte";
  import ItemIcon, { type ItemIconName, type ToolGlyph } from "./ItemIcon.svelte";
  import ItemRing from "./ItemRing.svelte";

  let {
    icon = undefined,
    glyph = null,
    status = "done",
    turning = true,
    label,
    preview = null,
    previewLiteral = false,
    previewTitle = undefined,
    ended = null,
    open = false,
    onToggle = undefined,
    details = undefined,
    detailsWords = undefined,
    detailsOutput = undefined,
    copyText = undefined,
    href = undefined,
    onclick = undefined,
    element = $bindable(null),
    nested = false,
    eager = false,
    ...attributes
  }: {
    icon?: ItemIconName;
    /** A tool's own glyph, in place of a named icon. */
    glyph?: ToolGlyph | null;
    /** "running" and "waiting" put the ring in the icon's slot; "waiting" also lights the
     *  label in the accent, for the one thing that needs the person. */
    status?: "done" | "running" | "waiting";
    /** Whether the ring turns. A machine whose activity is unknown shows it still. */
    turning?: boolean;
    label: string;
    preview?: string | null;
    /** The preview is the exact thing acted on (a command, a path): set in mono. */
    previewLiteral?: boolean;
    previewTitle?: string;
    /** How it ended, after the preview ("2 matches", "Failed"), in system ink. */
    ended?: string | null;
    open?: boolean;
    onToggle?: () => void;
    /** What the row opens onto. Without it the row is a still line. */
    details?: Snippet;
    /** Shorthands for the two common details: words (a message, a reason) or output (a
     *  command's, in mono). Used when `details` is not given. Plain text is cheap, so it is
     *  in the page from the start; a `details` snippet is drawn from its first open on. */
    detailsWords?: string;
    detailsOutput?: string;
    /** What the copy button copies, read when it is pressed. */
    copyText?: () => string;
    /** A row that goes somewhere is a link (a Ticket the agent created). */
    href?: string;
    onclick?: (event: MouseEvent) => void;
    element?: HTMLElement | null;
    /** A row inside another item's card (a step in "Several steps"): 28 tall, flush. */
    nested?: boolean;
    /** Draw the `details` snippet from the start rather than from the first open: for a
     *  small record (an answer, a file it names) that the page must hold even while closed. */
    eager?: boolean;
    [attribute: `data-${string}`]: string | undefined;
  } = $props();

  const uid = $props.id();
  const detailsId = `cv-item-details-${uid}`;
  let copied = $state(false);
  let copyTimer: ReturnType<typeof setTimeout> | undefined;

  const opens = $derived(details !== undefined || detailsWords !== undefined || detailsOutput !== undefined);
  // Drawn from the first open on, so closing has something to fold away.
  let drawn = $state(untrack(() => open || eager));
  $effect.pre(() => {
    if (open) drawn = true;
  });

  async function copy(event: MouseEvent): Promise<void> {
    event.stopPropagation();
    try {
      await navigator.clipboard.writeText(copyText?.() ?? "");
      copied = true;
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => (copied = false), 1_600);
    } catch {
      copied = false;
    }
  }
</script>

{#snippet sentence()}
  {#if status === "done"}
    <span class="cv-item-icon-slot"><ItemIcon name={icon} {glyph} /></span>
  {:else}
    <ItemRing {turning} />
  {/if}
  <span class="cv-item-label">{label}</span>
  {#if preview}<span class="cv-item-preview" class:is-literal={previewLiteral} title={previewTitle ?? preview} data-conversation-item-preview>{preview}</span>{/if}
  {#if ended}<span class="cv-item-ended" data-conversation-item-ended>{ended}</span>{/if}
{/snippet}

<div class="cv-item" class:is-nested={nested} class:is-open={opens && open} class:is-waiting={status === "waiting"} data-conversation-item {...attributes}>
  {#if href !== undefined}
    <a class="cv-item-row" {href} {onclick} bind:this={element}>{@render sentence()}</a>
  {:else if opens}
    <button type="button" class="cv-item-row disclosure-row" aria-expanded={open} aria-controls={detailsId} onclick={() => onToggle?.()} bind:this={element}>{@render sentence()}</button>
  {:else}
    <div class="cv-item-row is-still" bind:this={element}>{@render sentence()}</div>
  {/if}
  {#if opens}
    <div id={detailsId} class="cv-item-details" role="region" aria-label={label} inert={!open}>
      <div class="cv-item-details-inner">{#if details}{#if drawn}{@render details()}{/if}{:else if detailsOutput !== undefined}<pre>{detailsOutput}</pre>{:else}<div class="cv-item-words">{detailsWords}</div>{/if}</div>
    </div>
    {#if copyText}
      <button type="button" class="cv-item-copy" aria-label={copied ? "Copied" : "Copy"} tabindex={open ? 0 : -1} onclick={copy} data-conversation-item-copy>
        <ItemIcon name={copied ? "check" : "copy"} size={14} />
      </button>
    {/if}
  {/if}
</div>

<style>
  /* The card: the row and its details, on the well while open. The row keeps its place. */
  .cv-item {
    position: relative;
    min-width: 0;
    margin: 0 calc(var(--cv-s2) * -1);
    padding: 0 var(--cv-s2);
    border-radius: var(--cv-r-lg);
    transition: background-color var(--cv-dur-expand) var(--cv-ease-out), margin-bottom var(--cv-dur-expand) var(--cv-ease-out);
  }
  .cv-item.is-open { background: var(--cv-well); margin-bottom: var(--cv-s1); }
  .cv-item.is-nested { margin: 0; padding: 0; }
  .cv-item.is-nested > .cv-item-row { width: 100%; height: 28px; margin: 0; }
  .cv-item.is-nested.is-open { background: var(--cv-control); }

  /* The row: 32 tall, one sentence. */
  .cv-item-row {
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
    background: transparent;
    color: var(--cv-t3);
    font-family: var(--cv-font);
    font-size: var(--cv-type-control);
    line-height: var(--cv-leading-control);
    font-weight: var(--cv-weight-body);
    letter-spacing: normal;
    text-align: start;
    text-decoration: none;
    cursor: pointer;
    transition: background-color var(--cv-dur-fast) var(--cv-ease-out);
  }
  .cv-item-row.is-still { cursor: default; }
  /* A touch leaves no hover behind: the fill is for a pointer that hovers. A row that opens its
     details is a disclosure row, and app.css gives it the fill; a link row takes the same fill here. */
  @media (hover: hover) {
    a.cv-item-row:hover { background: var(--cv-control); }
    :is(button.cv-item-row, a.cv-item-row):hover .cv-item-label { color: var(--cv-ink); }
    :is(button.cv-item-row, a.cv-item-row):hover .cv-item-preview { color: var(--cv-t3); }
  }
  button.cv-item-row:focus-visible .cv-item-label { color: var(--cv-ink); }
  button.cv-item-row:focus-visible .cv-item-preview { color: var(--cv-t3); }
  .cv-item-row:focus-visible {
    outline: var(--cv-focus-width) solid var(--cv-accent);
    outline-offset: calc(var(--cv-focus-width) * -1);
  }
  .cv-item.is-open > .cv-item-row {
    border-radius: var(--cv-r-lg) var(--cv-r-lg) var(--cv-r-md) var(--cv-r-md);
    padding-right: 40px;
  }

  .cv-item-icon-slot { flex: none; display: flex; width: var(--cv-mark-slot); height: var(--cv-mark-slot); color: var(--cv-t3); }
  .cv-item-label {
    flex: none;
    white-space: nowrap;
    color: var(--cv-narration-ink);
  }
  .cv-item-label:last-child { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .cv-item.is-waiting .cv-item-row .cv-item-label { color: var(--cv-accent); }
  .cv-item-preview {
    flex: 0 1 auto;
    min-width: 0;
    max-width: 420px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--cv-system-ink);
  }
  .cv-item-preview.is-literal { font-family: var(--cv-mono); font-size: var(--cv-type-caption); }
  .cv-item-ended {
    flex: none;
    white-space: nowrap;
    color: var(--cv-system-ink);
    font-size: var(--cv-type-caption);
    line-height: var(--cv-leading-caption);
    font-variant-numeric: tabular-nums;
  }

  /* The details: they grow from nothing, and are out of reach while closed. */
  .cv-item-details {
    display: grid;
    grid-template-rows: 0fr;
    opacity: 0;
    visibility: hidden;
    transition:
      grid-template-rows var(--cv-dur-expand) var(--cv-ease-out),
      opacity var(--cv-dur-expand) var(--cv-ease-out),
      visibility 0s linear var(--cv-dur-expand);
  }
  .cv-item.is-open > .cv-item-details {
    grid-template-rows: 1fr;
    opacity: 1;
    visibility: visible;
    transition:
      grid-template-rows var(--cv-dur-expand) var(--cv-ease-out),
      opacity var(--cv-dur-expand) var(--cv-ease-out);
  }
  .cv-item-details-inner { min-height: 0; overflow: hidden; }
  /* Balance: each part of the card has the same space above its content as below it. */
  .cv-item-details-inner > :global(pre) {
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
  .cv-item-details-inner > :global(.cv-item-words) {
    margin: 6px var(--cv-s4) 9px var(--cv-s5);
    max-width: 600px;
    color: var(--cv-t3);
    font-size: var(--cv-type-meta);
    line-height: var(--cv-leading-meta);
    overflow-wrap: anywhere;
  }

  .cv-item-copy {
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
    transition: opacity var(--cv-dur-fast) var(--cv-ease-out), background-color var(--cv-dur-fast) var(--cv-ease-out);
  }
  .cv-item-copy:hover { background: var(--cv-control); color: var(--cv-t1); }
  .cv-item-copy:focus-visible { outline: var(--cv-focus-width) solid var(--cv-accent); outline-offset: calc(var(--cv-focus-width) * -1); }
  .cv-item.is-open > .cv-item-copy { opacity: 1; visibility: visible; }
  @media (pointer: coarse) {
    .cv-item-copy { width: 32px; height: 32px; top: 0; right: 0; }
    .cv-item-copy :global(svg) { width: 16px; height: 16px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .cv-item, .cv-item-row, .cv-item-details, .cv-item.is-open > .cv-item-details, .cv-item-copy { transition: none; }
  }
</style>
