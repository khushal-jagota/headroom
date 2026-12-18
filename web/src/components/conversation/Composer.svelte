<script lang="ts">
  import { hold, isMoving, move } from "../../lib/motion/engine";
  import { springMotion } from "../../lib/motion/mode";
  /** The composer: the one box a person writes in, everywhere in Panels.
   *
   * A conversation, a Review reply, the Chief box on the empty Review page, a proposal note
   * and an ask's own answer are all this box. It looks and behaves the same in each: one line
   * at rest (+, the words, the microphone and send), two rows once the words wrap or hold a
   * line break, and attachments on a strip above the words. A file reaches it by the picker,
   * by paste, or by a drop anywhere on it. Enter sends, Shift+Enter adds a line. A voice take
   * stands where the words go, with its level and its clock.
   *
   * What a place adds, it adds as parts, never as another look: the conversation brings its
   * model picker and delivery mode (`submit`), its command catalog (`catalog`, `onCommand`)
   * and its asks (`ask`). The caller owns the draft, its attachments and what a send does.
   */
  import { onMount, tick, untrack, type Snippet } from "svelte";
  import { attachmentSurface } from "./composer/attachmentSurface";
  import ComposerAttachments from "./composer/ComposerAttachments.svelte";
  import ComposerAddMenu from "./composer/ComposerAddMenu.svelte";
  import ComposerSend from "./composer/ComposerSend.svelte";
  import type { ComposerAttachment } from "./composer/attachments";
  import { createComposerTextareaMeasurement } from "./composer/textareaMeasurement";
  import type { PendingVideo } from "../../lib/conversation/videoUploads/contracts";
  import { formatVoiceTime, type VoiceCaptureState } from "../../lib/conversation/voiceCapture";
  import { isDesktopWindow } from "../../lib/stage/frame.svelte";

  type Attributes = Record<string, string | boolean | undefined>;
  type Send = {
    label: string;
    title?: string;
    ready: boolean;
    sending?: boolean;
    disabled?: boolean;
    attributes?: Attributes;
    onclick: () => void;
  };

  let {
    text = $bindable(""),
    input = $bindable(null),
    box = $bindable(null),
    placeholder,
    label,
    inputAttributes = {},
    boxAttributes = {},
    disabled = false,
    sentText = null,
    sentAttachmentNames = [],
    attachments,
    attachmentProgress,
    attachmentsDisabled = false,
    addHidden = false,
    onFiles,
    onRemoveAttachment,
    onRetryAttachment,
    voice,
    send,
    submit,
    onCommand,
    onsubmit,
    submitBlocked = false,
    onkeydown,
    onFieldInput,
    onFieldKeyup,
    onFieldClick,
    onFieldFocus,
    onFieldBlur,
    onFieldChosen,
    held = null,
    asking = false,
    askKey = null,
    animateAsk = false,
    askPanel,
    catalog,
    boxClass = ""
  }: {
    /** The draft. */
    text?: string;
    /** The writing area, for a caller that moves the cursor into it. */
    input?: HTMLTextAreaElement | null;
    box?: HTMLDivElement | null;
    placeholder: string;
    /** The writing area's accessible name, where the placeholder is not enough. */
    label?: string;
    inputAttributes?: Attributes;
    boxAttributes?: Attributes;
    /** The words and the controls take no input. */
    disabled?: boolean;
    /** The words on their way, greyed in a box that takes no keys until the send answers. */
    sentText?: string | null;
    sentAttachmentNames?: readonly string[];
    attachments: readonly ComposerAttachment[];
    attachmentProgress: (video: PendingVideo) => string;
    /** Files are refused for now, while the words stay usable. */
    attachmentsDisabled?: boolean;
    /** This place takes no files at all, so the + is not drawn. */
    addHidden?: boolean;
    onFiles: (files: File[]) => void;
    onRemoveAttachment: (attachment: ComposerAttachment) => void;
    onRetryAttachment: (video: PendingVideo) => void;
    /** Voice: the microphone, and while a take runs, its line, Cancel and Stop. */
    voice?: {
      state: VoiceCaptureState;
      available: boolean;
      start: () => void;
      cancel: () => void;
      stop: () => void;
      retry: () => void;
    };
    /** The send round at the row's end. */
    send?: Send;
    /** Replaces the right of the row (the conversation's run controls); it is handed the
     *  microphone to place. */
    submit?: Snippet<[Snippet]>;
    /** Where commands exist, the + offers "Write a command" too. */
    onCommand?: () => void;
    /** Enter, and Cmd/Ctrl+Enter. Shift+Enter or Alt+Enter adds a line; Enter that confirms
     *  an input method's text, or Enter held down, does nothing. */
    onsubmit?: () => void;
    /** Enter does nothing (files still being read). */
    submitBlocked?: boolean;
    /** Runs first; a handled key (defaultPrevented) is not a send. */
    onkeydown?: (event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) => void;
    onFieldInput?: () => void;
    onFieldKeyup?: () => void;
    onFieldClick?: () => void;
    onFieldFocus?: () => void;
    onFieldBlur?: () => void;
    /** The person put the cursor in the field from the box around it. */
    onFieldChosen?: () => void;
    /** A box that keeps its size after a send: never shorter than `box`, and its writing
     *  area never shorter than `input` (px). */
    held?: { box: number; input: number } | null;
    /** An ask is the composer while it waits: it grows into it. */
    asking?: boolean;
    /** Which ask it is, so one ask replacing another is drawn as a change of shape too. */
    askKey?: string | null;
    /** Only an ask that arrives live earns an entrance. */
    animateAsk?: boolean;
    askPanel?: Snippet;
    catalog?: Snippet;
    boxClass?: string;
  } = $props();

  let fileInput = $state<HTMLInputElement | null>(null);
  let dragging = $state(false);
  let addMenuOpen = $state(false);
  let addMenuElement = $state<HTMLDivElement | null>(null);
  let voicePhase = $derived(voice?.state.phase ?? "idle");
  let displayedText = $derived(sentText ?? text);

  function fieldEdited(event: Event & { currentTarget: HTMLTextAreaElement }): void {
    text = event.currentTarget.value;
    onFieldInput?.();
  }

  // --- keys ---------------------------------------------------------------------------------
  function keydown(event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }): void {
    onkeydown?.(event);
    if (onsubmit === undefined || event.defaultPrevented || event.key !== "Enter") return;
    if (event.shiftKey || event.altKey) return;
    // Enter that confirms an input method's text (keyCode 229) is not a send.
    if (event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (submitBlocked || event.repeat) return;
    onsubmit();
  }

  // --- the + menu ---------------------------------------------------------------------------
  $effect(() => {
    if (disabled) addMenuOpen = false;
  });
  /** Escape shuts the menu before it means anything else. The conversation pane reads the
   *  same key from the window, as the older listener, so this one listens in the capture phase. */
  $effect(() => {
    if (!addMenuOpen) return;
    const shutTheMenu = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      addMenuOpen = false;
    };
    window.addEventListener("keydown", shutTheMenu, true);
    return () => window.removeEventListener("keydown", shutTheMenu, true);
  });

  // --- popovers --------------------------------------------------------------------------------
  /** Every popover the composer opens (add, model, delivery) floats over whatever stands near
   *  it. A press outside an open one only closes it: its click would otherwise land on what the
   *  menu was floating over, so that one click is held back. The press is noted before the
   *  menu's own outside-press handler closes it (window capture runs first), and every press or
   *  key starts the note again. The catalog is left out: it follows the draft as it is typed. */
  const DISMISSIBLE_POPOVERS = ".listbox-picker-panel, .chat-add-menu";
  let swallowNextClick = false;
  function notePressOutsideAPopover(event: PointerEvent): void {
    swallowNextClick = false;
    if (box === null || !(event.target instanceof Node)) return;
    const open = box.querySelector<HTMLElement>(DISMISSIBLE_POPOVERS);
    const owner = open?.parentElement;
    if (!open || !owner || owner.contains(event.target)) return;
    swallowNextClick = true;
  }
  function holdBackTheDismissingClick(event: MouseEvent): void {
    if (!swallowNextClick) return;
    swallowNextClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  // --- keyboard focus -------------------------------------------------------------------------
  /** A field reached with the keyboard draws the lighter edge; one pressed into keeps the
   *  quiet edge, since the caret already shows where the pointer went. */
  let lastInputWasKeyboard = false;
  let keyboardFocus = $state(false);
  function inputModality(event: KeyboardEvent | PointerEvent): void {
    lastInputWasKeyboard = event.type === "keydown";
  }
  function fieldFocused(): void {
    keyboardFocus = lastInputWasKeyboard;
    onFieldFocus?.();
  }
  function fieldBlurred(): void {
    keyboardFocus = false;
    onFieldBlur?.();
  }
  $effect(() => { if (sentText !== null) keyboardFocus = false; });

  /** The box's own surface, its padding and the gaps between its controls, belongs to the
   *  field: a press beside the words should still write. Controls, attachments and panels in
   *  the box keep their own presses. */
  function pressOnTheBoxSurface(event: MouseEvent): boolean {
    const target = event.target;
    return target === box
      || (target instanceof HTMLElement && target.matches(".chat-foot, .chat-submit") && box?.contains(target) === true);
  }
  function keepTheFieldFocused(event: MouseEvent): void {
    if (pressOnTheBoxSurface(event) && document.activeElement === input) event.preventDefault();
  }
  function focusTheFieldFromTheBox(event: MouseEvent): void {
    if (!pressOnTheBoxSurface(event) || input === null || input.hidden || input.disabled) return;
    input.focus();
    onFieldChosen?.();
  }

  // --- the box's shapes ----------------------------------------------------------------------
  /** One line until there is more to hold than one line: the +, the words and the controls
   *  share a single row. Words that wrap, a line break, an attachment or a voice take grow it
   *  into two rows; it goes back to one line only once the displayed text is empty, so it never
   *  flickers while typing. */
  let textWraps = $state(false);
  let compact = $derived(!textWraps && attachments.length === 0 && voicePhase === "idle");
  let textareaMeasurement: ReturnType<typeof createComposerTextareaMeasurement> | null = null;

  function measurement(field: HTMLTextAreaElement) {
    if (textareaMeasurement?.input !== field) {
      textareaMeasurement?.dispose();
      textareaMeasurement = createComposerTextareaMeasurement(field);
    }
    return textareaMeasurement;
  }

  function resizeWritingArea(): void {
    const field = input;
    if (field === null || field.hidden || field.getClientRects().length === 0) return;
    const style = getComputedStyle(field);
    const lineHeight = Number.parseFloat(style.lineHeight);
    if (!Number.isFinite(lineHeight) || lineHeight <= 0) return;
    const size = measurement(field).measure(style);
    if (!textWraps && (size.growth > 0 || field.value.includes("\n"))) textWraps = true;
    const height = `${Math.max(size.height, held?.input ?? 0)}px`;
    if (field.style.height !== height) field.style.height = height;
    if (field.style.overflowY !== size.overflowY) field.style.overflowY = size.overflowY;
  }

  /** The shape is decided before Svelte writes the new text to the page, so the old positions
   *  can still be read when the move is drawn. */
  $effect.pre(() => {
    const words = displayedText;
    untrack(() => {
      if (words === "") { textWraps = false; return; }
      const field = input;
      if (textWraps || field === null || field.hidden || field.getClientRects().length === 0) return;
      const style = getComputedStyle(field);
      if (!Number.isFinite(Number.parseFloat(style.lineHeight))) return;
      if (words.includes("\n") || measurement(field).measure(style, words).growth > 0) textWraps = true;
    });
  });

  /** The box morphs between its shapes (one line, two rows, an ask) rather than jumping: its
   *  height, the words and every control are read before the change and eased from there to
   *  where they land, over one duration. */
  let springShape = "";
  const MORPH_MS = 220;
  const MORPH_EASING = "cubic-bezier(.2,.7,.3,1)";
  let morphFrom: number | null = null;
  let moversFrom = new Map<Element, DOMRect>();
  let morphAnimations: Animation[] = [];
  function movers(frame: HTMLElement): HTMLElement[] {
    const foot = frame.querySelector<HTMLElement>(":scope > .chat-foot");
    return [input, ...Array.from(foot?.children ?? [])].filter(
      (element): element is HTMLElement => element instanceof HTMLElement && element.getClientRects().length > 0
    );
  }
  /** Whether an ask stood in the box at the last change of shape: its panel fades in only
   *  when it arrives, not each time the box changes shape under it. */
  let askedBefore = false;
  $effect.pre(() => {
    compact; asking; askKey;
    untrack(() => {
      const frame = box?.isConnected ? box : null;
      morphFrom = frame?.getBoundingClientRect().height ?? null;
      moversFrom = new Map(frame === null ? [] : movers(frame).map((element) => [element, element.getBoundingClientRect()]));
    });
  });
  $effect(() => {
    compact; asking; askKey;
    untrack(() => {
      const askArrived = asking && !askedBefore;
      askedBefore = asking;
      const frame = box;
      const from = morphFrom;
      const rects = moversFrom;
      morphFrom = null;
      moversFrom = new Map();
      for (const animation of morphAnimations) animation.cancel();
      morphAnimations = [];
      resizeWritingArea();
      if (frame === null || from === null || !frame.isConnected) return;
      if (asking && !animateAsk) return;
      if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
      if (springMotion()) {
        // The proposed engine: the box and everything in it move on the move spring, from
        // where each one is now and at its current speed, so a change halfway turns around.
        frame.style.overflow = "clip";
        for (const element of [frame, ...movers(frame)]) hold(element);
        const to = frame.getBoundingClientRect().height;
        const plays = [move(frame, { height: to }, "move", { from: { height: from } }).finished];
        for (const element of movers(frame)) {
          const before = rects.get(element);
          if (before === undefined) continue;
          const after = element.getBoundingClientRect();
          const x = before.left - after.left;
          const y = before.top - after.top;
          if (Math.abs(x) >= 0.5 || Math.abs(y) >= 0.5 || isMoving(element)) plays.push(move(element, { x: 0, y: 0 }, "move", { from: { x, y } }).finished);
        }
        const shape = askKey + String(compact) + String(asking);
        springShape = shape;
        void Promise.all(plays).then(() => { if (springShape === shape) frame.style.removeProperty("overflow"); });
        if (askArrived && animateAsk) { const ask = frame.querySelector<HTMLElement>(".chat-ask"); if (ask) move(ask, { opacity: 1 }, "state", { from: { opacity: 0 } }); }
        return;
      }
      const to = frame.getBoundingClientRect().height;
      // The box's own animation starts first, so each landing place is read with the box at
      // its starting height.
      frame.style.overflow = "clip";
      const grow = Math.abs(to - from) < 1 ? null
        : frame.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: MORPH_MS, easing: MORPH_EASING });
      const slides = movers(frame).flatMap((element) => {
        const before = rects.get(element);
        if (before === undefined) return [];
        const after = element.getBoundingClientRect();
        const dx = before.left - after.left;
        const dy = before.top - after.top;
        return Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 ? [] : [element.animate(
          [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }],
          { duration: MORPH_MS, easing: MORPH_EASING }
        )];
      });
      const running = grow === null ? slides : [grow, ...slides];
      morphAnimations = running;
      const release = (): void => {
        if (morphAnimations !== running) return;
        frame.style.removeProperty("overflow");
        morphAnimations = [];
      };
      if (running.length === 0) release();
      else void Promise.all(running.map((animation) => animation.finished)).then(release, release);
      if (askArrived && animateAsk) frame.querySelector<HTMLElement>(".chat-ask")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: "ease-out" });
    });
  });

  // Effects run after Svelte has written values and hidden-state changes into the DOM.
  $effect(() => {
    displayedText;
    asking;
    askKey;
    voicePhase;
    attachments.length;
    held;
    resizeWritingArea();
  });

  $effect(() => {
    const field = input;
    if (field === null) return;
    let measuredWidth = -1;
    let resizeFrame = 0;
    const observer = new ResizeObserver(() => {
      const width = field.clientWidth;
      // The textarea's own height is an output, never another reason to resize it.
      if (width === measuredWidth) return;
      measuredWidth = width;
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(resizeWritingArea);
    });
    observer.observe(field);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(resizeFrame);
      if (textareaMeasurement?.input === field) {
        textareaMeasurement.dispose();
        textareaMeasurement = null;
      }
    };
  });

  onMount(() => () => {
    for (const animation of morphAnimations) animation.cancel();
    textareaMeasurement?.dispose();
    textareaMeasurement = null;
  });

  /** The recording's level bars, newest at the right. */
  const VOICE_BAR_COUNT = 24;
  function voiceBars(levels: readonly number[] | undefined): number[] {
    const recent = (levels ?? []).slice(-VOICE_BAR_COUNT);
    return [...Array<number>(VOICE_BAR_COUNT - recent.length).fill(0), ...recent];
  }

  export function chooseFiles(): void {
    fileInput?.click();
  }
  export async function focus(): Promise<void> {
    await tick();
    input?.focus();
  }
</script>

<svelte:window
  onkeydowncapture={(event) => { swallowNextClick = false; inputModality(event); }}
  onpointerdowncapture={(event) => {
    inputModality(event);
    notePressOutsideAPopover(event);
    if (!addMenuOpen) return;
    const pressed = event.target;
    if (pressed instanceof Node && addMenuElement?.contains(pressed)) return;
    addMenuOpen = false;
  }}
  onclickcapture={holdBackTheDismissingClick}
/>

<!-- The field takes the keyboard on its own; the box only widens where a press reaches it. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<div
  class={["chat-box", boxClass]}
  bind:this={box}
  class:drag={dragging}
  class:has-attachments={attachments.length > 0}
  class:keyboard-focus={keyboardFocus}
  class:is-voice={voicePhase !== "idle"}
  class:is-compact={compact}
  class:has-ask={asking}
  data-composer
  data-composer-shape={compact ? "line" : "grown"}
  data-composer-held={held !== null ? "" : undefined}
  style:min-height={held !== null ? `${held.box}px` : undefined}
  role="group"
  aria-label={label ?? "Composer"}
  use:attachmentSurface={{ disabled: disabled || attachmentsDisabled || addHidden, onFiles, onDragChange: (active) => dragging = active }}
  onmousedown={keepTheFieldFocused}
  onclick={focusTheFieldFromTheBox}
  {...boxAttributes}
>
  {#if asking && askPanel}
    <div class="chat-ask" class:animate-ask={animateAsk} data-conversation-ask-dock data-conversation-taken-over="true">
      {@render askPanel()}
    </div>
  {/if}
  {#if sentText !== null && sentAttachmentNames.length}<div class="sending-attachments" aria-label="Attachments being sent">{#each sentAttachmentNames as name}<span>{name}</span>{/each}</div>{/if}
  <ComposerAttachments {attachments} inputDisabled={disabled || attachmentsDisabled} videoProgress={attachmentProgress}
    onChooseAgain={() => fileInput?.click()}
    onRetry={onRetryAttachment}
    onRemove={onRemoveAttachment}
  />

  <!-- A voice take stands where the words go: its level and its clock, on the words' row,
       at their height, so the composer keeps its size. -->
  {#if voice && voicePhase !== "idle"}
    <div class="chat-voice-line" data-conversation-voice={voicePhase}>
      {#if voice.state.phase === "recording"}
        <span class="chat-voice-word cv-visually-hidden" role="status">Recording</span>
        <span class="chat-voice-bars" aria-hidden="true">
          {#each voiceBars(voice.state.levels) as level, index (index)}
            <span class="chat-voice-bar" style:--voice-level={level}></span>
          {/each}
        </span>
        <span class="chat-voice-clock">{formatVoiceTime(voice.state.elapsedMs)}</span>
      {:else if voice.state.phase === "transcribing"}
        <span class="chat-voice-word chat-voice-shimmer" role="status">Transcribing…</span>
        <span class="chat-voice-clock">{formatVoiceTime(voice.state.keptMs)}</span>
      {:else if voice.state.phase === "failed"}
        <span class="chat-voice-word chat-voice-failed" role="status">Transcription failed. The recording is kept.</span>
        <span class="chat-voice-clock">{formatVoiceTime(voice.state.keptMs)}</span>
      {/if}
    </div>
  {/if}

  <textarea
    class="chat-ta"
    rows="1"
    {placeholder}
    aria-label={label}
    bind:this={input}
    value={displayedText}
    disabled={disabled || sentText !== null}
    hidden={voicePhase !== "idle"}
    onkeydown={keydown}
    oninput={fieldEdited}
    onkeyup={() => onFieldKeyup?.()}
    onclick={() => onFieldClick?.()}
    onfocus={fieldFocused}
    onblur={fieldBlurred}
    {...inputAttributes}
  ></textarea>

  <div class="chat-foot">
    <!-- The catalog floats over the box from inside its foot, so opening it never changes
         what the box holds. -->
    {@render catalog?.()}
    {#if voice && voicePhase !== "idle"}
      <!-- A voice take keeps the controls' row: Cancel where the + is, and its one
           going-forward action where send is. Cancelling is not a danger, so it is a ghost. -->
      <button
        type="button"
        class="cv-btn cv-btn--ghost chat-voice-x"
        data-voice-cancel
        aria-label={voicePhase === "recording"
          ? "Cancel recording"
          : voicePhase === "transcribing"
            ? "Cancel transcription"
            : "Discard recording"}
        title={voicePhase === "recording" ? "Cancel recording" : voicePhase === "transcribing" ? "Cancel transcription" : "Discard recording"}
        onclick={voice.cancel}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" /></svg>
        <span>{voicePhase === "failed" ? "Discard" : "Cancel"}</span>
      </button>
      <span class="chat-voice-go">
        {#if voicePhase === "recording"}
          <button
            type="button"
            class="chat-send on"
            data-voice-stop
            aria-label="Stop recording and transcribe"
            title="Stop recording and transcribe"
            onclick={voice.stop}
          ><span class="chat-send-fill" aria-hidden="true"></span></button>
        {:else if voicePhase === "failed"}
          <button
            type="button"
            class="cv-btn cv-btn--primary chat-voice-again"
            data-voice-retry
            onclick={voice.retry}
          >Retry</button>
        {/if}
      </span>
    {:else}
      {#if !addHidden}
        <ComposerAddMenu bind:open={addMenuOpen} bind:root={addMenuElement}
          disabled={disabled || attachmentsDisabled} fileCount={attachments.length}
          onFile={() => fileInput?.click()} {onCommand}
        />
      {/if}
      <input bind:this={fileInput} class="chat-image-input" data-conversation-file-input type="file" multiple
        onchange={() => { onFiles(Array.from(fileInput?.files ?? [])); if (fileInput) fileInput.value = ""; }} />

      {#snippet microphone()}
        {#if voice?.available}
          <!-- Recording from a composer with words already in it appends to them. -->
          <button
            type="button"
            class="chat-image chat-voice-mic"
            data-voice-record
            aria-label="Record a voice message"
            title="Record a voice message"
            disabled={disabled}
            onclick={voice.start}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="9" y="3.5" width="6" height="11" rx="3" />
              <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5" />
            </svg>
          </button>
        {/if}
      {/snippet}
      {#if submit}
        {@render submit(microphone)}
      {:else}
        <span class="chat-submit">
          {@render microphone()}
          {#if send}<ComposerSend {...send} />{/if}
        </span>
      {/if}
    {/if}
  </div>
  <!-- While something is dragged over it, the whole box becomes the place to drop: one
       opaque face over everything in it, so the box keeps its size. -->
  <div class="chat-drop-label" data-conversation-drop-label aria-hidden="true">
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8 12.5l6.8-6.8a3 3 0 0 1 4.2 4.2l-8.2 8.2a5 5 0 0 1-7.1-7.1l8-8" />
    </svg>
    <span>Drop to attach</span>
  </div>
</div>
{#if voice?.state.phase === "idle" && voice.state.startError}
  <div class="chat-receipt" role="alert">
    {#if voice.state.startError === "denied" && isDesktopWindow()}
      Microphone access is off. Enable Panels in System Settings → Privacy &amp; Security → Microphone.
    {:else}
      The microphone could not start. Check your audio input and try again.
    {/if}
  </div>
{/if}

<style>
  .chat-receipt { margin-top: var(--cv-s2); }
  .chat-ta:disabled { opacity: .6; }
  .sending-attachments { opacity: .6; display: flex; gap: var(--space-2); flex-wrap: wrap; }

  /* --- the few buttons the composer draws itself -------------------------------------------- */
  :global(:is(.c2-composer, .chat-box) .cv-btn) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 32px;
    padding: 0 var(--cv-s3);
    border: 0;
    border-radius: var(--cv-r-md);
    font-family: var(--cv-font);
    font-size: var(--cv-type-meta);
    line-height: var(--cv-leading-meta);
    font-weight: var(--cv-weight-label);
    white-space: nowrap;
    cursor: pointer;
    transition: background-color var(--cv-dur-fast) var(--cv-ease-out), color var(--cv-dur-fast) var(--cv-ease-out);
  }
  :global(:is(.c2-composer, .chat-box) .cv-btn--small) { height: 28px; padding: 0 10px; }
  /* The conversation's one primary style (app.css, .cv-button--primary). */
  :global(:is(.c2-composer, .chat-box) .cv-btn--primary) { border-radius: 18px; background: #f2f2f2; color: #121212; }
  :global(:is(.c2-composer, .chat-box) .cv-btn--primary:hover) { background: #ffffff; }
  :global(:is(.c2-composer, .chat-box) .cv-btn--secondary) { background: var(--cv-control); color: var(--cv-t1); }
  :global(:is(.c2-composer, .chat-box) .cv-btn--secondary:hover) { background: var(--cv-control-hover); }
  :global(:is(.c2-composer, .chat-box) .cv-btn--ghost) { background: transparent; color: var(--cv-t2); }
  :global(:is(.c2-composer, .chat-box) .cv-btn--ghost:hover) { background: var(--cv-control); color: var(--cv-t1); }
  :global(:is(.c2-composer, .chat-box) .cv-btn svg) { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
  :global(:is(.c2-composer, .chat-box) .cv-btn:focus-visible),
  :global(:is(.c2-composer, .chat-box) .chat-att-x:focus-visible) {
    outline: var(--cv-focus-width) solid var(--cv-accent);
    outline-offset: var(--cv-focus-offset);
  }
  .cv-visually-hidden {
    position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
    overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
  }

  /* --- drag over: the whole shell becomes the place to drop ---------------------------------- */
  /* The shell takes the accent wash and the words "Drop to attach" stand alone in its middle;
     what it holds is covered, at the same size, so nothing moves and no edge changes colour. */
  .chat-box.drag { border-color: transparent; }
  .chat-drop-label {
    inset: -1px;
    gap: var(--cv-s2);
    border-radius: inherit;
    background: linear-gradient(var(--cv-accent-wash), var(--cv-accent-wash)), var(--cv-raised);
    color: var(--cv-t1);
    font-family: var(--cv-font);
    font-size: var(--cv-type-ui);
    line-height: var(--cv-leading-ui);
    font-weight: var(--cv-weight-label);
    z-index: 45;
  }
  .chat-drop-label svg {
    width: 18px;
    height: 18px;
    flex: none;
    fill: none;
    stroke: var(--cv-accent);
    stroke-width: 1.6;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  /* --- a voice take: level and clock on the draft's row, Cancel and Stop on the controls' ---- */
  .chat-voice-line {
    display: flex;
    align-items: center;
    gap: var(--cv-s3);
    min-width: 0;
    height: 24px;
    padding: 0 var(--cv-s2);
    font-family: var(--cv-font);
    font-size: var(--cv-type-meta);
    line-height: var(--cv-leading-meta);
    color: var(--cv-t2);
  }
  .chat-voice-word { flex: none; white-space: nowrap; }
  .chat-voice-failed { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--cv-danger); }
  /* Transcribing is the one moving word: a slow light passing along it. */
  .chat-voice-shimmer {
    background: linear-gradient(90deg, var(--cv-t2) 0%, var(--cv-t2) 35%, #fafafa 50%, var(--cv-t2) 65%, var(--cv-t2) 100%);
    background-size: 200% 100%;
    -webkit-background-clip: text;
            background-clip: text;
    color: transparent;
    animation: chat-voice-shimmer var(--cv-shimmer) linear infinite;
  }
  @keyframes chat-voice-shimmer { from { background-position: 100% 0; } to { background-position: -100% 0; } }
  .chat-voice-bars {
    flex: 1;
    min-width: 0;
    height: 24px;
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 3px;
    overflow: hidden;
  }
  .chat-voice-bar {
    flex: none;
    width: 2px;
    height: max(2px, calc(var(--voice-level, 0) * 22px));
    border-radius: 1px;
    background: var(--cv-t2);
    transition: height var(--cv-dur-fast) linear;
  }
  .chat-voice-clock {
    flex: none;
    margin-inline-start: auto;
    font-variant-numeric: tabular-nums;
    color: var(--cv-t3);
  }
  .chat-voice-x { margin-inline-start: calc(var(--cv-s1) * -1); padding-inline: var(--cv-s2) var(--cv-s3); }
  .chat-voice-go { flex: none; margin-inline-start: auto; display: flex; align-items: center; }
  @media (prefers-reduced-motion: reduce) {
    .chat-voice-bar { transition: none; }
    .chat-voice-shimmer { animation: none; color: var(--cv-t2); background: none; }
  }

  /* --- one line, two rows, an ask: the box's three shapes ------------------------------------ */
  /* At rest the composer is one line, 42 tall (4 + 32 + 4 inside its 1px edge): add, the
     draft, the run chips, the microphone and send/stop on a single row inside the one frame.
     Its foot gives its controls to that row (display: contents), so nothing is drawn twice and
     nothing is re-made between shapes. Grown to two rows, or wearing the keyboard's focus, the
     box has the lighter edge and no outer ring. */
  .chat-box.is-compact {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    column-gap: var(--cv-s1);
    min-height: var(--cv-composer-rest-height);
    box-sizing: border-box;
    padding: var(--cv-s1);
  }
  .chat-box.keyboard-focus, .chat-box:not(.is-compact) { border-color: var(--cv-control-edge); outline: none; }
  .chat-box.is-compact > .chat-ta { flex: 1 1 0; order: 1; min-width: 0; padding-inline: var(--cv-s1) var(--cv-s2); }
  .chat-box.is-compact > .chat-foot { display: contents; }
  .chat-box.is-compact > .chat-foot > :global(*) { order: 2; }
  .chat-box.is-compact > .chat-foot > :global(.chat-add) { order: 0; }
  .chat-box.is-compact > .chat-foot > :global([data-conversation-model-picker]) { margin-inline-start: 0; }
  /* 8px between each control on the right (model, delivery, microphone, send/stop), on the
     line and grown alike: the model chip adds 4 to the row's 4px gap. */
  .chat-box:not(.has-ask) > .chat-foot > :global(.chat-submit) { gap: var(--cv-s2); }
  .chat-box:not(.has-ask) > .chat-foot > :global([data-conversation-model-picker]) { margin-inline-end: var(--cv-s1); }
  .chat-box.is-compact .chat-ta::placeholder { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  /* An ask is the composer while it waits: the same object, grown upward. The ask's header,
     question and tiles stand in the frame on a 16px inset, and the composer's own line is its
     last row: the draft, microphone and the ask's send. Add follows the same attachment
     capability as drop and paste. Model and mode controls stay hidden under asks. */
  .chat-box.has-ask, .chat-box.has-ask.is-compact { padding: var(--cv-s1) var(--cv-s2) var(--cv-s2); }
  .chat-box.has-ask > .chat-foot { margin-top: var(--cv-s2); }
  .chat-ask:not(.animate-ask) :global(.cv-ask) { animation: none; }
  /* The ask fills a row only in the compact, wrapping layout. In the grown column its
     natural height leaves room for attachments, the measured draft and the send row. */
  .chat-box > .chat-ask { flex: none; order: -1; min-width: 0; margin-block-end: var(--cv-s4); }
  .chat-box.is-compact > .chat-ask { flex: 1 0 100%; }
  /* The enclosing composer owns overflow. Its column must not squeeze measured controls
     or attachment tiles to fit beside a tall question. */
  .chat-box:not(.is-compact) > :is(.chat-ta, .chat-foot),
  .chat-box:not(.is-compact) > :global(.chat-attachments) { flex-shrink: 0; }
  /* Grown, the attachment tiles stand on the draft's 17px start edge (1 + 4 + 12). */
  .chat-box:not(.is-compact, .has-ask) > :global(.chat-attachments) { padding-inline-start: var(--cv-s3); }
  .chat-box > .chat-ask :global(.cv-ask-body) { padding: var(--cv-s4) var(--cv-s2) 0; }
  .chat-box > .chat-ask :global(.cv-ask-footer) { padding: var(--cv-s3) var(--cv-s2) 0; }
  .chat-box.has-ask > .chat-foot :global([data-conversation-model-picker]) { display: none; }
  /* The ask's own-answer line is one well (#141414, radius 20, at least 40 high) that reads as
     an input: the draft, the microphone and the round send share its fill, joined edge to
     edge, each drawing its share of the well's 1px edge and the last piece closing it. The send
     slot gives its pieces to the line (display: contents) so they sit inside the well; the
     send is its last piece (40 wide, the 32 round drawn 4px in from the well's edges). The line
     stands on the tiles' edges (8px further in than the box's own padding) and as far off the
     box's foot as the tiles are off its sides. */
  .chat-box.has-ask.is-compact { column-gap: 0; padding-block-end: var(--cv-s4); }
  .chat-box.has-ask.is-compact > .chat-foot > :global(.chat-submit) { display: contents; }
  .chat-box.has-ask.is-compact > .chat-foot :global(.chat-submit > *) { order: 2; }
  .chat-box.has-ask.is-compact > .chat-foot :global(.chat-submit > .chat-ask-send) { order: 3; }
  .chat-box.has-ask.is-compact > .chat-ta {
    align-self: stretch;
    padding-block: var(--cv-s2);
    margin-inline-start: var(--cv-s2);
    padding-inline: var(--cv-s3) var(--cv-s2);
    border-radius: 20px 0 0 20px;
    background: #141414;
    box-shadow: inset 1px 0 0 #333, inset 0 1px 0 #333, inset 0 -1px 0 #333;
  }
  .chat-box.has-ask.is-compact:not(:has(.chat-voice-mic, .chat-ask-send)) > .chat-ta { border-radius: 0 20px 20px 0; box-shadow: inset -1px 0 0 #333, inset 0 1px 0 #333, inset 0 -1px 0 #333; }
  .chat-box.has-ask.is-compact > .chat-foot :global(.chat-submit > .chat-voice-mic) {
    align-self: stretch;
    width: 32px;
    height: auto;
    min-height: 40px;
    border-radius: 0;
    background: #141414;
    box-shadow: inset 0 1px 0 #333, inset 0 -1px 0 #333;
  }
  .chat-box.has-ask.is-compact:not(:has(.chat-ask-send)) > .chat-foot :global(.chat-submit > .chat-voice-mic) { width: 40px; padding-inline-end: var(--cv-s1); border-radius: 0 20px 20px 0; box-shadow: inset -1px 0 0 #333, inset 0 1px 0 #333, inset 0 -1px 0 #333; }
  .chat-box.has-ask.is-compact > .chat-foot :global(.chat-submit > .chat-voice-mic:hover:not(:disabled)) { background: #141414; color: var(--cv-t1); }
  .chat-box.has-ask.is-compact > .chat-foot :global(.chat-submit > .chat-ask-send),
  .chat-box.has-ask.is-compact > .chat-foot :global(.chat-submit > .chat-ask-send:hover:not(:disabled)) {
    align-self: stretch;
    width: 40px;
    height: auto;
    min-height: 40px;
    margin: 0 var(--cv-s2) 0 0;
    padding: 0 var(--cv-s1) 0 0;
    border-radius: 0 20px 20px 0;
    background: #141414;
    box-shadow: inset -1px 0 0 #333, inset 0 1px 0 #333, inset 0 -1px 0 #333;
  }
  /* Grown to two rows, the draft itself is the well and the send stands on its own. */
  .chat-box.has-ask:not(.is-compact) > .chat-ta { padding: 10px var(--cv-s3); border-radius: 20px; background: #141414; box-shadow: inset 0 0 0 1px #333; }
  .chat-box.has-ask:not(.is-compact) :global(.chat-ask-send) { background: none; }
  /* The ask's send round: the composer's send, with nothing to send a quiet control fill. */
  :global(.chat-ask-send-round) {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    background: var(--cv-control);
    color: #9a9a9a;
    transition: background-color var(--cv-dur-fast) var(--cv-ease-out), color var(--cv-dur-fast) var(--cv-ease-out);
  }
  :global(.chat-ask-send.on .chat-ask-send-round) { background: #f2f2f2; color: #121212; }
  :global(.chat-ask-send.on:hover:not(:disabled) .chat-ask-send-round) { background: var(--control-send-fill-hover); color: var(--control-lit-ink); }
  :global(.chat-ask-send-round svg) { display: block; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }

  /* --- popovers -------------------------------------------------------------------------------- */
  /* The add menu and the model and delivery pickers float in the top layer from their own
     buttons (lib/floatingPanel). The command catalog stays over the box. */
  .chat-box :global(.chat-menu) { z-index: 40; }
</style>
