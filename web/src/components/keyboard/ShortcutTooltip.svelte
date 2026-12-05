<script lang="ts">
  /** The one tooltip for controls with a key: the control's name, then its key in the tertiary
   *  tone, the window tooltip the sidebar button first wore. A control asks for it with
   *  `shortcutAttributes` (lib/keyboard/shortcuts.ts). It shows after the pointer rests on the
   *  control, under it when there is room, and leaves on a press or a key. */
  import { onMount, tick } from "svelte";
  import { keyCap, SHORTCUTS, type ShortcutId } from "../../lib/keyboard/shortcuts";
  import { TOOLTIP_DELAY_MS } from "../../lib/stage/config";

  let tip = $state<HTMLElement | null>(null);
  let shown = $state<{ label: string; keys: string } | null>(null);
  let place = $state({ left: 0, top: 0 });
  let over: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function hide(): void {
    clearTimeout(timer);
    over = null;
    shown = null;
  }

  function nameOf(control: HTMLElement): string {
    return control.dataset.shortcutLabel || control.getAttribute("aria-label") || control.textContent?.trim() || "";
  }

  async function show(control: HTMLElement): Promise<void> {
    const id = control.dataset.shortcut as ShortcutId;
    if (!SHORTCUTS[id] || !control.isConnected) return;
    shown = { label: nameOf(control), keys: SHORTCUTS[id].keys.map((glyphs) => keyCap(glyphs)).join(" ") };
    place = { left: -9999, top: -9999 };
    await tick();
    if (!tip || over !== control) return;
    const box = control.getBoundingClientRect(), width = tip.offsetWidth, height = tip.offsetHeight;
    const below = box.bottom + 6 + height < window.innerHeight;
    place = {
      left: Math.max(8, Math.min(window.innerWidth - width - 8, box.left + box.width / 2 - width / 2)),
      top: below ? box.bottom + 6 : box.top - 6 - height,
    };
  }

  onMount(() => {
    function enter(event: MouseEvent): void {
      const control = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-shortcut]") : null;
      if (control === over) return;
      hide();
      if (!control) return;
      over = control;
      timer = setTimeout(() => void show(control), TOOLTIP_DELAY_MS);
    }
    function leave(event: MouseEvent): void {
      if (over && !(event.relatedTarget instanceof Node && over.contains(event.relatedTarget))) hide();
    }
    document.addEventListener("mouseover", enter);
    document.addEventListener("mouseout", leave);
    document.addEventListener("pointerdown", hide, true);
    window.addEventListener("keydown", hide, true);
    window.addEventListener("blur", hide);
    return () => {
      hide();
      document.removeEventListener("mouseover", enter);
      document.removeEventListener("mouseout", leave);
      document.removeEventListener("pointerdown", hide, true);
      window.removeEventListener("keydown", hide, true);
      window.removeEventListener("blur", hide);
    };
  });
</script>

<div class="shortcut-tooltip" class:shown={shown !== null} bind:this={tip} aria-hidden="true" data-shortcut-tooltip
  style:left={`${place.left}px`} style:top={`${place.top}px`}>{shown?.label}<kbd>{shown?.keys}</kbd></div>

<style>
  .shortcut-tooltip { position:fixed; z-index:1000; padding:3px var(--space-2); border-radius:6px; background:var(--surface-raised); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float);
    color:var(--tone-primary); font:var(--weight-small) var(--type-small)/18px var(--font-ui); white-space:nowrap; pointer-events:none; opacity:0; visibility:hidden;
    transition:opacity var(--motion-base), visibility 0s var(--motion-base); }
  .shortcut-tooltip.shown { opacity:1; visibility:visible; transition:opacity var(--motion-base); }
  .shortcut-tooltip kbd { margin-left:6px; color:var(--tone-tertiary); font:inherit; }
  @media (prefers-reduced-motion: reduce) { .shortcut-tooltip { transition:none; } }
</style>
