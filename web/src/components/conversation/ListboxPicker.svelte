<script lang="ts">
  import { tick, type Snippet } from "svelte";
  import { floatingPanel, type FloatingPanelPlacement } from "../../lib/floatingPanel";

  export type ListboxPickerItem = {
    value: string;
    name: string;
  };

  export type ListboxPageWindow = {
    offset: number; total: number; rowHeight: number; activeIndex?: number;
    onWindow: (index: number) => void;
    onTypeahead: (prefix: string, after: number) => void;
  };

  export type ListboxPickerController = {
    /** `returnFocus` is where focus goes when the panel closes: an element, or null for the
     *  page. Without it, focus goes back to the trigger. */
    open: (options?: { returnFocus?: HTMLElement | null }) => void;
    readonly expanded: boolean;
    readonly controls: string | undefined;
    close: (returnFocus?: boolean) => void;
    focusList: () => void;
    setActiveValue: (value: string | null) => void;
  };

  let {
    items,
    pageWindow,
    selectedValue,
    disabled = false,
    selectionDisabled = disabled,
    keepOpenWhenDisabled = false,
    label,
    listLabel = label,
    kind = "compact",
    chevron = "typed",
    drawnTick = false,
    hideTrigger = false,
    below = false,
    align = "left",
    anchor = null,
    attributes = {},
    triggerAttributes = {},
    panelAttributes = {},
    optionAttributes,
    panelBusy = false,
    controller = $bindable(),
    onOpen,
    onClose,
    onChoose,
    onActiveChange,
    triggerContent,
    beforeList,
    optionContent,
    afterList
  }: {
    items: readonly ListboxPickerItem[];
    pageWindow?: ListboxPageWindow;
    selectedValue: string | null;
    disabled?: boolean;
    selectionDisabled?: boolean;
    keepOpenWhenDisabled?: boolean;
    label: string;
    listLabel?: string;
    kind?: "rail" | "compact";
    /** How the trigger's chevron is drawn. A typed caret is sized by the font rather
     *  than by its box, so it reads small beside stroked icons. The conversation's
     *  composer asks for the drawn one; every other caller keeps what it had. */
    chevron?: "typed" | "drawn" | "none";
    /** The composer's own menus (Steer) draw their check; every other picker keeps its ✓. */
    drawnTick?: boolean;
    hideTrigger?: boolean;
    /** Open below the trigger when it fits. Otherwise the panel prefers above. Either way it
     *  takes the other side when its own does not fit (lib/floatingPanel). */
    below?: boolean;
    /** Which trigger edge the panel lines up with. */
    align?: "left" | "right";
    /** Optional second entry point for the same picker; keeps one panel and draft. */
    anchor?: HTMLElement | null;
    attributes?: Record<string, string | undefined>;
    triggerAttributes?: Record<string, string | undefined>;
    panelAttributes?: Record<string, string | undefined>;
    optionAttributes?: (
      item: ListboxPickerItem,
      active: boolean,
      selected: boolean
    ) => Record<string, string | undefined>;
    panelBusy?: boolean;
    controller?: ListboxPickerController;
    onOpen?: () => void;
    /** Every close, dismissal or not. A picker with a draft discards it here. */
    onClose?: () => void;
    onChoose: (value: string) => void;
    /** Optional explanatory preview only; activation still belongs to onChoose. */
    onActiveChange?: (value: string | null) => void;
    triggerContent: Snippet<[boolean]>;
    beforeList?: Snippet;
    optionContent: Snippet<[ListboxPickerItem, boolean]>;
    afterList?: Snippet;
  } = $props();

  const listId = $props.id();
  let open = $state(false);
  let activeIndex = $state(0);
  let root = $state<HTMLDivElement | null>(null);
  let trigger = $state<HTMLButtonElement | null>(null);
  let list = $state<HTMLDivElement | null>(null);
  let typeahead = "";
  let typeaheadTimer: ReturnType<typeof setTimeout> | undefined;
  let returnFocusWhenEnabled = false;
  // Hover bookkeeping. Plain locals: this must never re-render the list.
  let pointerSpot: { x: number; y: number } | null = null;
  let pointerReallyMoved = false;

  let placement = $derived<FloatingPanelPlacement>(`${below ? "bottom" : "top"}-${align === "right" ? "end" : "start"}`);
  let itemOffset = $derived(pageWindow?.offset ?? 0);
  let totalItems = $derived(pageWindow?.total ?? items.length);
  let active = $derived(totalItems === 0 ? 0 : Math.min(activeIndex, totalItems - 1));
  let localActive = $derived(active-itemOffset);
  $effect(() => { const index=pageWindow?.activeIndex; if(index!==undefined) activeIndex=index; });
  function activate(index:number):void {
    activeIndex=index;
    if(pageWindow && (index<itemOffset || index>=itemOffset+items.length)) pageWindow.onWindow(index);
  }
  function scrollWindow():void {
    if(!pageWindow || !list) return;
    const index=Math.max(0,Math.floor(list.scrollTop/pageWindow.rowHeight));
    if(index<itemOffset || (index+8>=itemOffset+items.length && itemOffset+items.length<totalItems)) pageWindow.onWindow(index);
  }

  $effect(() => {
    onActiveChange?.(open ? items[localActive]?.value ?? null : null);
  });

  function focusList(): void {
    void tick().then(() => list?.focus({ preventScroll: true }));
  }

  function setActiveValue(value: string | null): void {
    const index = value === null ? -1 : items.findIndex((item) => item.value === value);
    activate(itemOffset+Math.max(0, index));
    // A rail switch puts different words in the list. Letters typed at the old one must
    // not join letters typed at the new one, or the match silently finds nothing.
    forgetTypeahead();
    focusList();
  }

  function forgetTypeahead(): void {
    typeahead = "";
    if (typeaheadTimer !== undefined) clearTimeout(typeaheadTimer);
  }

  let returnFocusTo: HTMLElement | null | undefined;
  function close(returnFocus = true): void {
    if (returnFocus) {
      if (returnFocusTo === undefined) (anchor ?? trigger)?.focus();
      else if (returnFocusTo?.isConnected) returnFocusTo.focus({ preventScroll: true });
      else if (document.activeElement instanceof HTMLElement && root?.contains(document.activeElement)) document.activeElement.blur();
    }
    returnFocusTo = undefined;
    if (open) onClose?.();
    open = false;
    forgetTypeahead();
  }

  controller = { open: (options) => { returnFocusTo = options?.returnFocus; void openPanel(); }, close, focusList, setActiveValue, get expanded() { return open; }, get controls() { return open ? listId : undefined; } };

  // Hold focus on the picker until its disabled trigger can receive it again.
  $effect.pre(() => {
    if (disabled && open && !keepOpenWhenDisabled) {
      open = false;
      returnFocusWhenEnabled = true;
      root?.focus();
    }
  });

  $effect(() => {
    if (disabled || !returnFocusWhenEnabled) return;
    const focusRemainsInside = root?.contains(document.activeElement) ?? false;
    returnFocusWhenEnabled = false;
    if (focusRemainsInside) trigger?.focus();
  });

  /* A panel that mounts or reflows under a still pointer receives a mouse move at the
   * pointer's resting place. The browser is reporting geometry there, not a person
   * choosing a row, and acting on it takes the active option away from the keyboard.
   * This capture listener runs on the same event, just before the option's own handler,
   * so the handler can tell the two apart by whether the pointer changed place. */
  $effect(() => {
    function trackPointer(event: MouseEvent): void {
      pointerReallyMoved =
        pointerSpot !== null && (event.clientX !== pointerSpot.x || event.clientY !== pointerSpot.y);
      pointerSpot = { x: event.clientX, y: event.clientY };
    }
    document.addEventListener("mousemove", trackPointer, { capture: true, passive: true });
    return () => document.removeEventListener("mousemove", trackPointer, true);
  });

  $effect(() => {
    if (!open) return;
    function closeOutside(event: PointerEvent): void {
      if (event.target instanceof Node && root !== null && !root.contains(event.target)) close(false);
    }
    document.addEventListener("pointerdown", closeOutside, true);
    return () => document.removeEventListener("pointerdown", closeOutside, true);
  });

  function revealActive(): void {
    list?.querySelector<HTMLElement>("[data-listbox-picker-active]")?.scrollIntoView({ block: "nearest" });
  }
  $effect(() => {
    active; itemOffset; items.length;
    revealActive();
  });

  // A small variation on the checkmark, fixed for the life of this open menu.
  const inks = ["green", "blue", "grape", "berry", "ochre"];
  let tickColor = $state("");
  async function openPanel(): Promise<void> {
    if (disabled) return;
    tickColor = "var(--action-" + inks[Math.floor(Math.random() * inks.length)] + ")";
    onOpen?.();
    await tick();
    activate(itemOffset+Math.max(0, items.findIndex((item) => item.value === selectedValue)));
    open = true;
    await tick();
    list?.focus({ preventScroll: true });
  }

  function choose(value: string): void {
    if (disabled || selectionDisabled) return;
    onChoose(value);
  }

  function onTriggerKeydown(event: KeyboardEvent): void {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    void openPanel();
  }

  function actionButtons(): HTMLButtonElement[] {
    return root === null
      ? []
      : [...root.querySelectorAll<HTMLButtonElement>("[data-listbox-picker-action]:not(:disabled)")];
  }

  function focusAction(index: number): void {
    const actions = actionButtons();
    if (actions.length === 0) return;
    actions[(index + actions.length) % actions.length]?.focus();
  }

  function moveToMatch(key: string): void {
    typeahead += key.toLocaleLowerCase();
    if (typeaheadTimer !== undefined) clearTimeout(typeaheadTimer);
    typeaheadTimer = setTimeout(() => (typeahead = ""), 500);
    if(pageWindow) { pageWindow.onTypeahead(typeahead,active); return; }
    const start = items.length === 0 ? 0 : (active + 1) % items.length;
    for (let offset = 0; offset < items.length; offset += 1) {
      const index = (start + offset) % items.length;
      if (items[index]?.name.toLocaleLowerCase().startsWith(typeahead)) {
        activeIndex = index;
        return;
      }
    }
  }

  function onListKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (totalItems === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : totalItems - 1;
      activate((active + step) % totalItems);
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      const actions = actionButtons();
      const selectedAction = actions.findIndex((action) => action.getAttribute("aria-pressed") === "true");
      focusAction(selectedAction < 0 ? 0 : selectedAction);
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      activate(event.key === "Home" ? 0 : totalItems - 1);
      return;
    }
    if (event.key === " " && pageWindow && typeahead) {
      event.preventDefault(); moveToMatch(" "); return;
    }
    if ((event.key === "Enter" || event.key === " ") && items[localActive] !== undefined) {
      event.preventDefault();
      choose(items[localActive].value);
      return;
    }
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      moveToMatch(event.key);
    }
  }

  function onPanelKeydown(event: KeyboardEvent): void {
    const target = event.target;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (!(target instanceof HTMLButtonElement) || !target.hasAttribute("data-listbox-picker-action")) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      // A rail action can remove its own button (Models does). Keep focus inside
      // the surviving list before that removal, so focusout cannot close the picker.
      list?.focus();
      target.click();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      list?.focus();
      return;
    }
    const actions = actionButtons();
    const index = actions.indexOf(target);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      focusAction(index + (event.key === "ArrowDown" ? 1 : -1));
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      focusAction(event.key === "Home" ? 0 : actions.length - 1);
    }
  }
</script>

<div class="listbox-picker" bind:this={root} tabindex="-1" {...attributes}>
  {#if !hideTrigger}
  <button
    type="button"
    class="listbox-picker-trigger"
    class:is-open={open}
    bind:this={trigger}
    aria-haspopup="listbox"
    aria-expanded={open}
    aria-controls={open ? listId : undefined}
    aria-label={label}
    {disabled}
    onkeydown={onTriggerKeydown}
    onclick={() => (open ? close() : void openPanel())}
    {...triggerAttributes}
  >
    {@render triggerContent(open)}
    {#if chevron === "drawn"}
      <svg class="listbox-picker-chevron-drawn" viewBox="0 0 24 24" aria-hidden="true">
        {#if open}<path d="M6 15l6-6 6 6" />{:else}<path d="M6 9l6 6 6-6" />{/if}
      </svg>
    {:else if chevron === "typed"}
      <span class="listbox-picker-chevron" aria-hidden="true">{open ? "⌃" : "⌄"}</span>
    {/if}
  </button>
  {/if}

  {#if open}
    <div
      class="listbox-picker-panel"
      style:--tick-color={tickColor}
      class:rail={kind === "rail"}
      class:compact={kind === "compact"}
      popover="manual"
      {@attach floatingPanel(anchor ?? trigger, placement, revealActive)}
      aria-busy={panelBusy}
      role="presentation"
      onkeydown={onPanelKeydown}
      onfocusout={(event) => {
        if (!(event.relatedTarget instanceof Node) || !root?.contains(event.relatedTarget)) close(false);
      }}
      {...panelAttributes}
    >
      {#if beforeList}{@render beforeList()}{/if}
      <div
        class="listbox-picker-list"
        bind:this={list}
        id={listId}
        role="listbox"
        aria-label={listLabel}
        aria-activedescendant={items[localActive] === undefined ? undefined : `${listId}-${active}`}
        tabindex="-1"
        onkeydown={onListKeydown}
        onscroll={scrollWindow}
        style:max-height={pageWindow ? '288px' : undefined}
        style:overflow-y={pageWindow ? 'auto' : undefined}
      >
        {#if pageWindow}<div aria-hidden="true" style:height={`${itemOffset*pageWindow.rowHeight}px`}></div>{/if}
        {#each items as item, index (item.value)}
          <button
            type="button"
            class="listbox-picker-option"
            class:cursor={index+itemOffset === active}
            class:on={item.value === selectedValue}
            id={`${listId}-${index+itemOffset}`}
            role="option"
            aria-posinset={pageWindow ? index+itemOffset+1 : undefined}
            aria-setsize={pageWindow ? totalItems : undefined}
            style:height={pageWindow ? `${pageWindow.rowHeight}px` : undefined}
            tabindex="-1"
            aria-selected={item.value === selectedValue}
            disabled={selectionDisabled}
            data-listbox-picker-value={item.value}
            data-listbox-picker-active={index+itemOffset === active ? "true" : undefined}
            onmousemove={() => { if (pointerReallyMoved) activeIndex = index+itemOffset; }}
            onmousedown={(event) => event.preventDefault()}
            onclick={() => choose(item.value)}
            {...optionAttributes?.(item, index+itemOffset === active, item.value === selectedValue)}
          >
            {@render optionContent(item, item.value === selectedValue)}
            <span class="listbox-picker-tick" aria-hidden="true">{#if drawnTick}{#if item.value === selectedValue}<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>{/if}{:else}{item.value === selectedValue ? "✓" : ""}{/if}</span>
          </button>
        {/each}
        {#if pageWindow}<div aria-hidden="true" style:height={`${Math.max(0,totalItems-itemOffset-items.length)*pageWindow.rowHeight}px`}></div>{/if}
      </div>
      {#if afterList}{@render afterList()}{/if}
    </div>
  {/if}
</div>

<style>
  .listbox-picker { display: inline-flex; min-width: 0; }
  .listbox-picker-trigger {
    display: inline-flex; align-items: center; gap: var(--space-2); min-width: 0; max-width: 100%;
    background: transparent; border: var(--border-hairline) solid transparent;
    border-radius: var(--radius-pill); color: var(--text-muted); cursor: pointer;
    font-family: var(--font-mono); font-size: var(--type-xs); line-height: 1.2;
    padding: var(--space-1) var(--space-2);
  }
  .listbox-picker-trigger:hover { border-color: var(--border-color); color: var(--text-strong); }
  .listbox-picker-trigger.is-open { background: var(--surface-2); border-color: var(--border-color); color: var(--text-strong); }
  .listbox-picker-trigger:disabled { cursor: default; opacity: .5; }
  .listbox-picker-chevron { color: var(--text-faintest); flex: none; }
  .listbox-picker-chevron-drawn {
    flex: none;
    width: 16px;
    height: 16px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  /* A popover in the top layer, placed by lib/floatingPanel. When the window is short, the
     panel is capped to the room on its side and its list scrolls inside it. */
  .listbox-picker-panel {
    background: var(--surface-raised); border:0; box-shadow:var(--shadow-float);
    border-radius: var(--radius-lg); overflow: hidden;
  }
  .listbox-picker-panel.rail {
    display: grid; grid-template-columns: auto minmax(0, 1fr); grid-template-rows: minmax(0, 1fr);
    width: 296px; max-width: calc(100vw - var(--space-4) * 2);
  }
  .rail :global(.picker-rail) { min-height: 0; overflow-y: auto; }
  .rail > .listbox-picker-list { min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
  .listbox-picker-panel.compact {
    width: min(148px, calc(100vw - var(--space-4) * 2));
    max-width: calc(100vw - var(--space-4) * 2); padding-block: var(--space-1);
    overflow-y: auto; overscroll-behavior: contain;
  }
  .listbox-picker-list { min-width: 0; padding-block: var(--space-1); outline: none; }
  .compact > .listbox-picker-list { padding-block: 0; }
  .listbox-picker-option {
    display: flex; align-items: center; justify-content: space-between; gap: var(--space-3);
    width: 100%; background: transparent; border: 0; color: var(--text-default);
    cursor: pointer; font: inherit; font-size: var(--type-sm); padding: var(--space-2) var(--space-3);
    text-align: left;
  }
  .listbox-picker-option:hover { background-image: var(--interaction-hover); color: var(--text-strong); }
  .listbox-picker-option.cursor { background:var(--surface-selected); color:var(--text-strong); }
  .listbox-picker-option.on { color: var(--text-strong); }
  .listbox-picker-tick { flex:none; font:650 14px var(--font-ui); color:var(--tick-color); }
  @media (prefers-color-scheme: dark) {
    .listbox-picker-tick { color:color-mix(in srgb, var(--tick-color) 45%, white); }
  }
  .listbox-picker-tick:has(svg) { display: grid; place-items: center; width: 14px; min-height: 1em; }
  .listbox-picker-tick svg { width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }

  /* In the conversation composer the delivery menu (the one compact list there) is a Surface
     floating with the float shadow; its rows are quiet buttons, 32 tall pills, labels only,
     the chosen row marked by a drawn check at its right. */
  :global([data-conversation-composer]) .listbox-picker-panel.compact {
    padding: 6px;
    background: var(--cv-surface);
    border: 1px solid var(--cv-surface-edge);
    border-radius: var(--cv-surface-radius);
    box-shadow: var(--cv-shadow-float);
    animation: listbox-picker-in var(--cv-dur-base) var(--cv-ease-out);
  }
  @keyframes listbox-picker-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
  :global([data-conversation-composer]) .compact .listbox-picker-option {
    min-height: 32px;
    gap: var(--cv-s4);
    padding: 6px var(--cv-s3);
    border-radius: var(--cv-r-pill);
    color: var(--cv-t1);
    font-family: var(--cv-font);
    font-size: var(--cv-type-control);
    font-weight: var(--cv-weight-label);
    line-height: var(--cv-leading-control);
  }
  :global([data-conversation-composer]) .compact .listbox-picker-option:hover { background: var(--cv-control); background-image: none; color: var(--cv-ink); }
  :global([data-conversation-composer]) .compact .listbox-picker-option.cursor { background: var(--cv-control); color: var(--cv-ink); }
  :global([data-conversation-composer]) .compact .listbox-picker-option.on { color: var(--cv-ink); }
  :global([data-conversation-composer]) .compact .listbox-picker-list:focus-visible .listbox-picker-option.cursor {
    box-shadow: inset 0 0 0 var(--cv-focus-width) var(--cv-accent);
  }
  :global([data-conversation-composer]) .compact .listbox-picker-tick { width: 16px; }
  :global([data-conversation-composer]) .compact .listbox-picker-tick svg { width: 16px; height: 16px; stroke-width: 1.5; }
  /* The composer's model picker is only as wide as its content: the rail fits the longest
     backend name, the list the longest model or effort name, plus row padding. */
  :global([data-conversation-composer]) .listbox-picker-panel.rail {
    grid-template-columns: max-content max-content;
    width: max-content;
  }
  @media (prefers-reduced-motion: reduce) {
    :global([data-conversation-composer]) .listbox-picker-panel.compact { animation: none; }
  }
  .listbox-picker-panel[aria-busy="true"] .listbox-picker-option { cursor: progress; opacity: .55; }
  @media (max-width: 620px) {
    .listbox-picker-panel.rail { width: min(274px, calc(100vw - var(--space-4) * 2)); }
  }
</style>
