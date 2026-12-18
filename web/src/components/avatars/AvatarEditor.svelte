<script lang="ts">
  /**
   * The avatar editor (Felt 2): a popover under the title on a wide screen, a centred dialog on
   * a narrow or short one. Every choice is a draft that every avatar on screen shows at once.
   * Cancel, Escape and a press outside restore the saved avatar. Done saves it; a failed save
   * keeps the editor open with the draft.
   */
  import { createQuery } from "@tanstack/svelte-query";
  import { onDestroy, onMount, tick, untrack } from "svelte";
  import { AVATAR_CHARACTERS, AVATAR_EYES, MANAGER_COLOURS, type Avatar, type AvatarColour } from "../../../../server/managers/logic/avatar";
  import { queries } from "../../lib/queryCatalogue";
  import { clearDraft, ownerKey, sameAvatar, saveAvatar, savedEntry, setDraft, shownAvatar, type AvatarOwner } from "../../lib/avatars/avatars.svelte";
  import { avatarLabel } from "../../lib/avatars/labels";
  import { canvasPixels, colourIndex, loadFelt, paintFelt } from "../../lib/avatars/felt";
  import { closeEditorMotion, liftAvatar, measureEditorHero, motionReduced, openEditorMotion, playAvatar, pressAvatar, windAvatar, type AvatarMotion } from "../../lib/avatars/motion";
  import FeltAvatar from "./FeltAvatar.svelte";
  import ErrorLine from "../ErrorLine.svelte";

  let { owner, name, trigger, onClose }: {
    owner: AvatarOwner;
    name: string;
    /** The title avatar that opened the editor: the editor sits under it and returns focus to it. */
    trigger: HTMLElement;
    /** Whether a changed avatar was saved, and whether focus goes back to the trigger. */
    onClose: (saved: boolean, refocus: boolean) => void;
  } = $props();

  const NARROW = "(max-width: 720px)";
  const source = createQuery(() => queries.avatars());
  const entry = $derived(savedEntry(source.data, owner));
  // The editor starts from what the screen shows; later reads do not move the draft.
  let draft = $state<Avatar | null>(untrack(() => shownAvatar(source.data, owner)?.avatar ?? null));
  let chosenColour = $state(untrack(() => entry?.colour));
  let preview = $state<AvatarColour>();
  const visibleColour = $derived(preview ?? chosenColour);
  const colours = $derived<readonly AvatarColour[]>(owner.kind === "chief" ? ["colour-steel", "colour-gold", ...MANAGER_COLOURS] : MANAGER_COLOURS);
  const colourNames = ["Pink", "Crimson", "Orange", "Viridian", "Blue", "Cobalt", "Violet", "Leaf", "Magenta", "Rose", "Azure", "Chocolate", "Purple", "Gold", "Steel"];
  const swatches: HTMLButtonElement[] = [];

  $effect(() => {
    if (draft && visibleColour) setDraft(owner, { avatar: draft, colour: visibleColour });
  });

  function chooseColour(colour: AvatarColour) {
    chosenColour = colour;
    preview = undefined;
    status = colourNames[colourIndex(colour)];
  }

  let pop = $state<HTMLElement>();
  let hero: AvatarMotion | null = null;
  let narrow = $state(matchMedia(NARROW).matches);
  let reducedMotion = $state(matchMedia("(prefers-reduced-motion: reduce)").matches);
  let artReady = $state(false);
  let saving = $state(false);
  let error = $state<unknown>(null);
  let status = $state("");
  const tiles: HTMLCanvasElement[][] = [[], []];
  const buttons: HTMLButtonElement[][] = [[], []];
  const fields = [
    { label: "Character", keys: AVATAR_CHARACTERS as readonly string[] },
    { label: "Eyes", keys: AVATAR_EYES as readonly string[] },
  ] as const;
  const TILE = 44;

  const indexOf = (avatar: Avatar, field: number) => field === 0 ? AVATAR_CHARACTERS.indexOf(avatar.character) : AVATAR_EYES.indexOf(avatar.eyes);
  const withChoice = (avatar: Avatar, field: number, index: number): Avatar =>
    field === 0 ? { ...avatar, character: AVATAR_CHARACTERS[index] } : { ...avatar, eyes: AVATAR_EYES[index] };
  const atDefault = $derived(!!draft && !!entry && sameAvatar(draft, entry.avatar_default) && chosenColour === entry.colour_default);

  function adjust(next: Avatar) {
    if (!draft) return;
    if (sameAvatar(draft, next)) { if (hero) playAvatar(hero); return; }
    draft = next;
    status = `${avatarLabel(next.character)}, ${avatarLabel(next.eyes)}`;
  }
  /** A character no other Manager in this colour uses, and new eyes. */
  function shuffle() {
    if (!draft || !entry || !source.data) return;
    const others = [source.data.chief, ...source.data.managers.filter((m) => m.id !== ownerKey(owner))]
      .filter((other) => other !== entry && other.colour === chosenColour).map((other) => other.avatar.character);
    const pool: Avatar[] = [];
    for (const character of AVATAR_CHARACTERS) {
      if (others.includes(character) || character === draft.character) continue;
      for (const eyes of AVATAR_EYES) if (eyes !== draft.eyes) pool.push({ character, eyes });
    }
    if (pool.length) adjust(pool[Math.floor(Math.random() * pool.length)]);
  }
  function reset() {
    if (!entry || atDefault) return;
    chooseColour(entry.colour_default);
    adjust(entry.avatar_default);
  }

  /** Restores the saved avatar and closes, unless a save is under way. The trigger calls it too. */
  export function cancel(refocus = true) {
    if (saving) return;
    clearDraft(owner);
    onClose(false, refocus);
  }
  async function done() {
    if (!draft || !entry || !chosenColour || saving) return;
    if (sameAvatar(draft, entry.avatar) && chosenColour === entry.colour) { clearDraft(owner); onClose(false, true); return; }
    saving = true; error = null;
    try {
      await saveAvatar(owner, draft, chosenColour, entry);
      clearDraft(owner);
      onClose(true, true);
    } catch (failure) {
      // The draft stays on screen and in the editor, so Done can try again.
      error = failure;
      saving = false;
    }
  }

  function onKey(event: KeyboardEvent, field: number | "colour", index: number) {
    const count = field === "colour" ? colours.length : fields[field].keys.length;
    const columns = field === "colour" ? 7 : 6;
    const next = ({ ArrowLeft: index - 1, ArrowRight: index + 1, ArrowDown: index + columns, ArrowUp: index - columns, Home: 0, End: count - 1 } as Record<string, number>)[event.key];
    if (next === undefined || event.altKey || event.metaKey || event.ctrlKey || !draft) return;
    event.preventDefault(); event.stopPropagation();
    const k = (count + next) % count;
    if (field === "colour") {
      chooseColour(colours[k]);
      swatches[k]?.focus();
    } else {
      adjust(withChoice(draft, field, k));
      buttons[field][k]?.focus();
    }
  }

  // Every tile is this owner with one choice changed, in its colour.
  $effect(() => {
    if (!artReady || !draft || !entry) return;
    const colour = colourIndex(visibleColour);
    for (let field = 0; field < 2; field++) for (const [index, el] of tiles[field].entries()) {
      if (!el) continue;
      const look = withChoice(draft, field, index);
      paintFelt(el, TILE, field === 1 ? "eyes" : "choice", { character: AVATAR_CHARACTERS.indexOf(look.character), eyes: AVATAR_EYES.indexOf(look.eyes), colour });
    }
  });

  function place() {
    if (!pop || !trigger.isConnected) return;
    const style = getComputedStyle(document.documentElement), inset = parseFloat(style.getPropertyValue("--space-3")) || 12;
    const width = document.documentElement.clientWidth, height = window.innerHeight;
    const centred = narrow || height < 520;
    const r = trigger.getBoundingClientRect(), title = (trigger.parentElement ?? trigger).getBoundingClientRect();
    const x = centred ? (width - pop.offsetWidth) / 2 : Math.max(inset, Math.min(r.left - inset, width - inset - pop.offsetWidth));
    const y = centred ? (height - pop.offsetHeight) / 2 : Math.max(inset, Math.min(title.bottom + inset, height - inset - pop.offsetHeight));
    pop.style.left = `${Math.round(x)}px`; pop.style.top = `${Math.round(y)}px`;
    measureEditorHero();
  }

  function onDocumentPointerDown(event: PointerEvent) {
    const target = event.target as Node;
    if (!pop || narrow || pop.contains(target) || trigger.contains(target)) return;
    cancel(false);
  }
  function onDocumentClick(event: MouseEvent) {
    const target = event.target as Node;
    if (!pop || !narrow || pop.contains(target) || trigger.contains(target)) return;
    event.preventDefault(); event.stopPropagation();
    cancel();
  }
  function onDocumentKey(event: KeyboardEvent) {
    if (!pop) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancel(); return; }
    if (event.key !== "Tab") return;
    const focusable = [...pop.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.tabIndex >= 0 && !b.disabled && b.getAttribute("aria-disabled") !== "true");
    const first = focusable[0], last = focusable.at(-1), at = document.activeElement;
    if (at === pop || !pop.contains(at)) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); }
    else if (event.shiftKey && at === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && at === last) { event.preventDefault(); first?.focus(); }
  }

  const narrowQuery = matchMedia(NARROW), motionQuery = matchMedia("(prefers-reduced-motion: reduce)");
  const onNarrow = () => { narrow = narrowQuery.matches; void tick().then(place); };
  const onMotionPreference = () => { reducedMotion = motionQuery.matches; };
  onMount(() => {
    if (!pop) return;
    pop.showPopover();
    place();
    if (!motionReduced()) {
      const style = getComputedStyle(document.documentElement);
      pop.animate([{ transform: "translateY(calc(-1 * var(--space-1))) scale(.985)", opacity: 0 }, { transform: "none", opacity: 1 }],
        { duration: parseFloat(style.getPropertyValue("--motion-base")) || 150, easing: style.getPropertyValue("--motion-ease").trim() || "ease-out" });
    }
    pop.focus({ preventScroll: true });
    void Promise.all(AVATAR_CHARACTERS.map((character) => loadFelt(character))).then(() => { artReady = true; }, (failure) => { error = failure; });
    document.addEventListener("pointerdown", onDocumentPointerDown, true);
    document.addEventListener("click", onDocumentClick, true);
    document.addEventListener("keydown", onDocumentKey, true);
    window.addEventListener("resize", place);
    // The title scrolls with its page; the popover follows it.
    document.addEventListener("scroll", place, { capture: true, passive: true });
    narrowQuery.addEventListener("change", onNarrow);
    motionQuery.addEventListener("change", onMotionPreference);
  });
  onDestroy(() => {
    document.removeEventListener("pointerdown", onDocumentPointerDown, true);
    document.removeEventListener("click", onDocumentClick, true);
    document.removeEventListener("keydown", onDocumentKey, true);
    window.removeEventListener("resize", place);
    document.removeEventListener("scroll", place, { capture: true });
    narrowQuery.removeEventListener("change", onNarrow);
    motionQuery.removeEventListener("change", onMotionPreference);
    closeEditorMotion();
    // Leaving the page while editing is a cancel.
    clearDraft(owner);
  });
</script>

<div bind:this={pop} class="avatar-editor" popover="manual" role="dialog" aria-modal={narrow} aria-label={`Edit avatar for ${name}`} tabindex="-1"
  onscroll={measureEditorHero} data-avatar-editor>
  <div class="avatar-editor-head">
    <h2 class="avatar-editor-name" title={name}>{name}</h2>
    <div class="avatar-editor-tools">
      <button type="button" class="avatar-editor-tool" aria-label="Shuffle avatar" title="Shuffle avatar" onclick={shuffle}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h2.5c5.5 0 7 12 12 12H21m-4-4 4 4-4 4M3 18h2.5c2.4 0 3.6-2 4.6-4m3.7-5C15 7 16 6 18 6h3m-4-4 4 4-4 4"/></svg>
      </button>
      <button type="button" class="avatar-editor-tool" aria-label="Reset avatar" title="Reset avatar" aria-disabled={atDefault} tabindex={atDefault ? -1 : 0} onclick={reset}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11a9 9 0 1 1 2.4 7M3 4v7h7"/></svg>
      </button>
    </div>
  </div>
  <div class="avatar-editor-portrait">
    <button type="button" class="avatar-editor-play" aria-label="Play avatar motion" disabled={reducedMotion}
      onclick={(event) => { if (event.detail === 0 && hero) playAvatar(hero); }}
      onpointerenter={() => { if (hero) windAvatar(hero); }}
      onpointerdown={(event) => { if (hero) pressAvatar(hero, event, event.currentTarget); }}
      onpointerup={(event) => { if (hero) liftAvatar(hero, event); }}
      onpointercancel={(event) => { if (hero) liftAvatar(hero, event); }}
      onlostpointercapture={(event) => { if (hero) liftAvatar(hero, event); }}>
      <FeltAvatar {owner} size={344} role="hero" changeMode="draft" class="avatar-editor-hero"
        onMotion={(motion) => { hero = motion; if (pop) openEditorMotion(pop, motion); }} />
    </button>
  </div>
  {#if draft}
    <div class="avatar-editor-controls">
      <div class="avatar-editor-field">
        <div class="avatar-editor-line"><span>Colour</span><span class="avatar-editor-current">{colourNames[colourIndex(visibleColour)]}</span></div>
        <div class="avatar-editor-set swatches" role="radiogroup" aria-label="Colour">
          {#each colours as colour, index (colour)}
            {@const label = colourNames[colourIndex(colour)]}
            <button type="button" class="swatch" bind:this={swatches[index]} role="radio" aria-label={label} title={label}
              aria-checked={chosenColour === colour} tabindex={chosenColour === colour ? 0 : -1}
              onpointerenter={(event) => { if (event.pointerType !== "touch") preview = colour; }}
              onpointerleave={() => preview = undefined}
              onfocus={() => preview = colour} onblur={() => preview = undefined}
              onclick={() => chooseColour(colour)} onkeydown={(event) => onKey(event, "colour", index)}>
              <span style:background={`var(--${colour}-fill)`}>
                {#if chosenColour === colour}
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 4 4 10-10"/></svg>
                {/if}
              </span>
            </button>
          {/each}
        </div>
      </div>
      {#each fields as field, fieldIndex (field.label)}
        {@const chosen = indexOf(draft, fieldIndex)}
        <div class="avatar-editor-field">
          <div class="avatar-editor-line"><span>{field.label}</span><span class="avatar-editor-current">{avatarLabel(field.keys[chosen])}</span></div>
          <div class="avatar-editor-set" role="radiogroup" aria-label={field.label}>
            {#each field.keys as key, index (key)}
              <button bind:this={buttons[fieldIndex][index]} type="button" role="radio" class="avatar-editor-pick" class:avatar-editor-pick--eyes={fieldIndex === 1}
                aria-checked={chosen === index} tabindex={chosen === index ? 0 : -1} aria-label={avatarLabel(key)} title={avatarLabel(key)}
                onclick={(event) => { if (draft) adjust(withChoice(draft, fieldIndex, index)); if (!event.detail) buttons[fieldIndex][index]?.focus({ preventScroll: true }); }}
                onkeydown={(event) => onKey(event, fieldIndex, index)}>
                <canvas bind:this={tiles[fieldIndex][index]} width={canvasPixels(TILE)} height={canvasPixels(TILE)} aria-hidden="true"></canvas>
              </button>
            {/each}
          </div>
        </div>
      {/each}
    </div>
  {/if}
  {#if error}<div class="avatar-editor-error"><ErrorLine {error} /></div>{/if}
  <div class="avatar-editor-end">
    <button type="button" class="button button--secondary" onclick={() => cancel()} disabled={saving}>Cancel</button>
    <button type="button" class="button button--primary" onclick={done} disabled={saving} aria-busy={saving}>Done</button>
  </div>
  <span class="avatar-editor-status" role="status">{status}</span>
</div>

<style>
  /* The design's popover, in Panels tokens. Short and narrow screens tighten each measure. */
  .avatar-editor { --inset:var(--space-4); --thumb:var(--page-band-height); --tap:var(--button-main-height); --gap:var(--space-1); --section:var(--space-3); --lids:var(--stage-card-height);
    --portrait:clamp(var(--desktop-update-state-height), calc(100dvh - var(--setup-column-width)), calc(var(--setup-tile-height) + var(--space-6)));
    position:fixed; inset:auto; margin:0; box-sizing:border-box;
    width:min(calc(var(--rail-preview-width) + var(--space-6)), calc(100vw - var(--space-5))); max-height:calc(100dvh - var(--space-5)); padding:var(--inset);
    background:var(--surface-raised); color:var(--tone-primary); border:var(--border-hairline) solid var(--border-raised); border-radius:var(--radius-lg);
    box-shadow:var(--shadow-float); overscroll-behavior:contain; overflow:auto; scrollbar-width:thin; scrollbar-color:var(--surface-selected) transparent;
    transform-origin:top left; -webkit-user-select:none; user-select:none; touch-action:manipulation; }
  .avatar-editor:focus { outline:none; }
  .avatar-editor::backdrop { background:transparent; }
  .avatar-editor-head { display:flex; justify-content:space-between; align-items:center; gap:var(--space-2); min-height:var(--window-control-size); }
  .avatar-editor-name { margin:0; min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; color:var(--tone-strong); font-size:var(--type-page-section); font-weight:var(--weight-title); letter-spacing:-.02em; line-height:var(--rail-row-line); }
  .avatar-editor-tools { display:flex; align-items:center; justify-content:flex-end; gap:var(--space-1); }
  .avatar-editor-tool { appearance:none; display:inline-flex; align-items:center; justify-content:center; flex:none; width:var(--button-main-height); height:var(--button-main-height); padding:0; border:none; border-radius:var(--radius-md); background:transparent; color:var(--tone-secondary); cursor:pointer; transition:background-color var(--motion-fast), color var(--motion-fast); }
  .avatar-editor-tool svg { width:var(--space-4); height:var(--space-4); display:block; }
  .avatar-editor-tool:hover, .avatar-editor-tool:focus-visible { background:var(--segment-hover-fill); color:var(--tone-strong); }
  .avatar-editor-tool[aria-disabled="true"] { color:var(--tone-faint); cursor:default; background:none; }
  .avatar-editor-portrait { display:flex; align-items:center; justify-content:center; height:var(--portrait); margin:0 auto var(--space-2); }
  .avatar-editor-play { display:block; height:100%; aspect-ratio:1/1; padding:0; border:0; border-radius:var(--radius-lg); background:none; touch-action:none; cursor:grab; }
  .avatar-editor-play:active { cursor:grabbing; }
  .avatar-editor-play:disabled { opacity:1; background:none; filter:none; cursor:default; }
  .avatar-editor-play :global(.avatar-editor-hero) { width:auto; height:100%; max-width:100%; aspect-ratio:1/1; }
  .avatar-editor-controls { display:flex; flex-direction:column; gap:var(--section); min-width:0; }
  .avatar-editor-line { display:flex; justify-content:space-between; align-items:baseline; margin:0 0 var(--space-1); color:var(--tone-secondary); font-size:var(--type-small); font-weight:var(--weight-small); line-height:var(--rail-row-line); }
  .avatar-editor-current { color:var(--tone-primary); }
  .avatar-editor-set { display:grid; grid-template-columns:repeat(6, minmax(0, 1fr)); gap:var(--gap); align-items:center; }
  .swatches { grid-template-columns:repeat(7, minmax(0, 1fr)); }
  .swatch { display:grid; place-items:center; min-width:0; height:calc(var(--window-control-size) + var(--gap)); padding:0; border:0; border-radius:var(--radius-md); background:none; cursor:pointer; }
  .swatch span { width:var(--space-5); aspect-ratio:1; border-radius:50%; display:grid; place-items:center; color:var(--media-overlay-text); }
  .swatch svg { width:var(--type-page-section); }
  .swatch:is(:hover, :focus-visible) { background:var(--interaction-hover); }
  @media (prefers-reduced-motion:no-preference) {
    .swatch span { transition:transform var(--motion-fast); }
    .swatch:is(:hover, :focus-visible) span { transform:scale(1.12); }
  }
  .avatar-editor-pick { display:inline-flex; align-items:center; justify-content:center; min-width:0; width:100%; height:var(--thumb); padding:0; border:none; border-radius:var(--radius-md); background:transparent; cursor:pointer; }
  .avatar-editor-pick:hover { background:var(--interaction-hover); }
  .avatar-editor-pick canvas { width:min(100%, var(--thumb)); height:auto; max-height:100%; aspect-ratio:1; pointer-events:none; }
  .avatar-editor-pick--eyes { height:var(--lids); }
  .avatar-editor-pick--eyes canvas { width:min(100%, var(--lids)); }
  .avatar-editor-pick[aria-checked="true"] { background:var(--surface-selected); box-shadow:inset 0 0 0 var(--border-hairline) var(--border-raised); }
  .avatar-editor-error { margin-top:var(--section); }
  .avatar-editor-end { display:flex; gap:var(--space-2); margin-top:var(--section); }
  .avatar-editor-end .button { flex:1; height:var(--tap); }
  .avatar-editor-status { position:absolute; clip-path:inset(50%); overflow:hidden; width:1px; height:1px; }
  @media (max-width:720px) { .avatar-editor { transform-origin:center; } .avatar-editor::backdrop { background:var(--scrim); } }
  @media (max-height:805px) { .avatar-editor { --thumb:var(--stage-card-height); --section:var(--space-2);
    --portrait:clamp(var(--desktop-update-state-height), calc(100dvh - var(--setup-column-width) - var(--page-band-height)), var(--setup-tile-height)); } }
  @media (max-width:370px), (max-height:715px) { .avatar-editor { --thumb:var(--button-main-height); --lids:var(--button-main-height); --inset:var(--space-3); --gap:var(--border-strong); --section:var(--space-2); } }
  @media (min-width:721px) and (max-height:649px) and (min-height:526px) { .avatar-editor { --thumb:var(--button-main-height); --lids:var(--button-main-height); --inset:var(--space-3); --gap:0; --section:var(--space-1); --portrait:var(--setup-button-min-width); --tap:var(--window-control-size); }
    .avatar-editor-portrait, .avatar-editor-line { margin-bottom:0; } }
  @media (max-height:560px) { .avatar-editor { --portrait:var(--setup-button-min-width); --tap:var(--window-control-size); --gap:0; --section:var(--space-1); }
    .avatar-editor-portrait, .avatar-editor-line { margin-bottom:0; } }
  @media (min-width:540px) and (max-height:525px) {
    .avatar-editor { width:min(calc(100vw - var(--space-5)), calc(var(--setup-column-width) + var(--space-6))); display:grid;
      grid-template-columns:minmax(0, 1fr) minmax(0, var(--rail-preview-width)); grid-template-rows:auto 1fr auto; column-gap:var(--space-4); align-items:center; --inset:var(--space-3); --portrait:var(--setup-tile-height); }
    .avatar-editor-controls { grid-area:1/2/4/3; }
    .avatar-editor-portrait { width:100%; --portrait:min(var(--setup-tile-height), 30dvh); }
    .avatar-editor-end { grid-area:3/1; }
    .avatar-editor-head { flex-wrap:wrap; gap:var(--space-1); }
    .avatar-editor-tools { margin-left:auto; }
  }
  @media (prefers-reduced-motion: reduce) { .avatar-editor-tool, .avatar-editor .button { transition:none; } .avatar-editor-play { cursor:default; } }
</style>
