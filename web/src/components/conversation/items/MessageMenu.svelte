<script lang="ts" module>
  /** One action in a message's "…" menu. A danger action stands last, after a rule. */
  export interface MessageMenuAction {
    label: string;
    onSelect: () => Promise<unknown> | void;
    danger?: boolean;
    disabled?: boolean;
    title?: string;
    attributes?: Record<`data-${string}`, string | undefined>;
  }
</script>

<script lang="ts">
  /** The "…" of a message's status line ("Not delivered · …"): the actions after its one
   *  primary action, in the product menu (the queued message's menu: a floating panel, pill
   *  rows, arrow keys, Escape back to the trigger). */
  import { tick } from "svelte";
  import { floatingPanel } from "../../../lib/floatingPanel";
  import ItemIcon from "./ItemIcon.svelte";

  let { actions, label = "Message actions", disabled = false }: {
    actions: readonly MessageMenuAction[];
    label?: string;
    disabled?: boolean;
  } = $props();

  let anchor = $state<HTMLSpanElement>();
  let trigger = $state<HTMLButtonElement>();
  let menu = $state<HTMLDivElement>();
  let open = $state(false);
  const menuId = $props.id();
  const ordinary = $derived(actions.filter(action => !action.danger));
  const dangerous = $derived(actions.filter(action => action.danger));

  function menuItems(): HTMLButtonElement[] {
    return Array.from(menu?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
  }

  async function showMenu(last = false): Promise<void> {
    if (disabled || actions.length === 0) return;
    open = true;
    await tick();
    if (open) menuItems().at(last ? -1 : 0)?.focus({ preventScroll: true });
  }

  function closeMenu(restoreFocus = false): void {
    open = false;
    if (restoreFocus) trigger?.focus({ preventScroll: true });
  }

  function moveMenuFocus(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = menuItems();
    if (!items.length) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    let index = 0;
    if (event.key === "End") index = items.length - 1;
    if (event.key === "ArrowDown") index = (current + 1) % items.length;
    if (event.key === "ArrowUp") index = current > 0 ? current - 1 : items.length - 1;
    items[index]?.focus({ preventScroll: true });
  }

  $effect(() => {
    if (!open) return;
    const closeFromOutside = (event: PointerEvent): void => {
      if (!(event.target instanceof Node) || !anchor?.contains(event.target)) closeMenu();
    };
    window.addEventListener("pointerdown", closeFromOutside, true);
    return () => window.removeEventListener("pointerdown", closeFromOutside, true);
  });

  async function select(action: MessageMenuAction): Promise<void> {
    if (action.disabled) return;
    closeMenu(true);
    await action.onSelect();
  }
</script>

{#snippet item(action: MessageMenuAction)}
  <button type="button" role="menuitem" tabindex="-1" class="cv-message-menu-item" class:is-danger={action.danger}
    title={action.title} disabled={action.disabled} onclick={() => void select(action)} {...action.attributes}>{action.label}</button>
{/snippet}

{#if actions.length > 0}
  <span class="cv-message-menu-anchor" bind:this={anchor}>
    <button
      type="button"
      class="cv-message-menu-more"
      data-conversation-message-more
      aria-haspopup="menu"
      aria-controls={menuId}
      aria-expanded={open}
      aria-label={label}
      {disabled}
      bind:this={trigger}
      onclick={() => (open ? closeMenu() : void showMenu())}
      onkeydown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        void showMenu(event.key === "ArrowUp");
      }}
    ><ItemIcon name="dots" /></button>
    {#if open}
      <div
        bind:this={menu}
        id={menuId}
        class="cv-message-menu"
        role="menu"
        tabindex="-1"
        aria-label={label}
        popover="manual"
        {@attach floatingPanel(trigger, "bottom-end")}
        data-conversation-message-menu
        onkeydown={moveMenuFocus}
        onfocusout={(event) => {
          if (event.relatedTarget instanceof Node && !anchor?.contains(event.relatedTarget)) closeMenu();
        }}
      >
        {#each ordinary as action (action.label)}{@render item(action)}{/each}
        {#if dangerous.length > 0 && ordinary.length > 0}<hr />{/if}
        {#each dangerous as action (action.label)}{@render item(action)}{/each}
      </div>
    {/if}
  </span>
{/if}

<style>
  .cv-message-menu-anchor { position: relative; display: inline-flex; }
  .cv-message-menu-more {
    display: inline-grid;
    place-items: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: 0;
    border-radius: var(--cv-r-md);
    background: none;
    color: var(--cv-t3);
    cursor: pointer;
    transition: background-color var(--cv-dur-fast) var(--cv-ease-out), color var(--cv-dur-fast) var(--cv-ease-out);
  }
  .cv-message-menu-more:hover:not(:disabled), .cv-message-menu-more[aria-expanded="true"] { background: var(--cv-control); color: var(--cv-t1); }
  .cv-message-menu-more:disabled { cursor: default; }
  .cv-message-menu-more:focus-visible { outline: var(--cv-focus-width) solid var(--cv-accent); outline-offset: calc(var(--cv-focus-width) * -1); }
  .cv-message-menu {
    width: max-content;
    min-width: 160px;
    display: grid;
    margin: 0;
    padding: 6px;
    border: 1px solid var(--cv-surface-edge);
    border-radius: var(--cv-surface-radius);
    background: var(--cv-surface);
    box-shadow: var(--cv-shadow-float);
    color: inherit;
    animation: cv-message-menu-pop var(--cv-dur-base) var(--cv-ease-out);
  }
  @keyframes cv-message-menu-pop { from { opacity: 0; transform: translateY(4px); } }
  .cv-message-menu-item {
    display: flex;
    align-items: center;
    width: 100%;
    min-height: 32px;
    padding: 0 14px;
    border: 0;
    border-radius: var(--cv-r-pill);
    background: none;
    color: var(--cv-ink);
    font: var(--cv-weight-label) var(--cv-type-control)/var(--cv-leading-control) var(--cv-font);
    text-align: start;
    white-space: nowrap;
    cursor: pointer;
  }
  .cv-message-menu-item:hover:not(:disabled), .cv-message-menu-item:focus-visible { background: var(--cv-control); outline: none; }
  .cv-message-menu-item:disabled { color: var(--cv-t3); cursor: default; }
  .cv-message-menu-item.is-danger { color: var(--cv-failure-ink); }
  .cv-message-menu hr { height: 1px; margin: 4px 6px; border: 0; background: var(--cv-line); }
  @media (prefers-reduced-motion: reduce) {
    .cv-message-menu, .cv-message-menu-more { animation: none; transition: none; }
  }
</style>
