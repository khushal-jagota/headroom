<script lang="ts">
  /** Every page's top line: where the page lives on the left, the actions of what is on
   *  screen on the right. It never wraps, and the facts shorten to an ellipsis first. The
   *  page's name joins the place while its large title is out of view (stageTopLineName). */
  import type { Snippet } from "svelte";
  import TopLine from "../stage/TopLine.svelte";
  import { stageTopLineName, stageTopLineNameShown } from "../../lib/stage/frame.svelte";
  import FeltAvatar from "../avatars/FeltAvatar.svelte";
  import type { AvatarOwner } from "../../lib/avatars/avatars.svelte";
  import { workspaceAddress } from "../../lib/workspaceAddress";

  let { mark, facts, factOwner = null, nameOwner = null, stateFact = null, controls, foldControls = false }: {
    /** A mark that leads the facts, such as the machine's icon. */
    mark?: Snippet;
    facts: readonly string[];
    /** The Manager or Chief that the first fact names. Its avatar leads the name, which links to its page. */
    factOwner?: AvatarOwner | null;
    /** The owner whose name joins the line as the page's name: its avatar leads the name. */
    nameOwner?: AvatarOwner | null;
    /** A fact that is only sometimes true, such as "Backlogged". It is never cut off. */
    stateFact?: string | null;
    controls?: Snippet;
    /** Fold the controls into "•••", last first, when the line is too narrow for them. Off
     *  where the controls are a menu or a dialog's trigger that always fits. */
    foldControls?: boolean;
  } = $props();
  // A name that is already the place, such as a conversation card's owner, is not said twice.
  const name = $derived(stageTopLineName.text === facts.at(-1) ? "" : stageTopLineName.text);
</script>

<!-- In the wide layout the line stands at the top of the page panel. -->
<TopLine>
  <div class="page-line" data-page-line>
    <div class="page-line-place" data-top-line-place>
      <div class="page-facts">
        {#if mark}<span class="page-facts-mark">{@render mark()}</span>{/if}
        <span class="page-facts-text" data-page-facts>{#each facts as fact, index (index)}{#if index > 0}<span class="page-facts-separator" aria-hidden="true">·</span>{/if}{#if index === 0 && factOwner}<a class="page-facts-owner" href={workspaceAddress(factOwner)} data-avatar-gaze><FeltAvatar owner={factOwner} size={20} role="still" /><span class="page-facts-owner-name">{fact}</span></a>{:else}<span>{fact}</span>{/if}{/each}</span>
        {#if stateFact}<span class="page-facts-separator" aria-hidden="true">·</span><span class="page-facts-state" data-page-state>{stateFact}</span>{/if}
        {#if name}
          <span class="page-line-name" class:page-line-name--shown={stageTopLineNameShown()} aria-hidden={!stageTopLineNameShown()} data-page-line-name>
            <span class="page-line-name-separator" aria-hidden="true">›</span><span class="page-line-name-text">{#if nameOwner}<FeltAvatar owner={nameOwner} size={20} role="still" class="page-line-name-avatar" />{/if}<span class="page-line-name-words">{name}</span></span>
          </span>
        {/if}
      </div>
    </div>
    {#if controls}<div class="page-line-controls" data-top-line-actions={foldControls || undefined}>{@render controls()}</div>{/if}
  </div>
</TopLine>

<style>
  .page-line { display:flex; align-items:center; gap:var(--space-3); height:var(--page-band-height); }
  .page-line-place { flex:1 1 auto; min-width:0; }
  .page-facts { display:flex; align-items:center; min-width:0; white-space:nowrap; color:var(--tone-tertiary); font-family:var(--font-ui); font-size:var(--type-small); font-weight:var(--weight-small); line-height:18px; font-variant-numeric:tabular-nums; }
  /* The mark has a tooltip, so the desktop window must not take it as a place to drag. */
  .page-facts-mark { display:inline-flex; flex:none; margin-right:var(--space-2); -webkit-app-region:no-drag; }
  .page-facts-text { flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; }
  .page-facts-separator { flex:none; padding-inline:6px; }
  .page-facts-state { flex:none; color:var(--tone-primary); }
  /* The name: the row voice in the strong tone, after a quiet chevron. It slides in from the
     left as the title leaves, and it gives way first when the line is narrow. */
  .page-line-name { display:flex; flex:0 1000 auto; min-width:0; opacity:0; transform:translateX(-6px); transition:opacity var(--motion-base) var(--motion-ease), transform var(--motion-base) var(--motion-ease); }
  .page-line-name--shown { opacity:1; transform:none; }
  .page-line-name-separator { flex:none; padding-inline:9px; color:var(--tone-faint); }
  .page-line-name-text { display:flex; align-items:center; gap:var(--button-gap); min-width:0; font-size:var(--type-row); font-weight:var(--weight-title); color:var(--tone-strong); }
  .page-line-name-words { min-width:0; overflow:hidden; text-overflow:ellipsis; }
  /* The owner's 20 px avatar leads its name, centred on the line. The name links to its page. */
  .page-facts-owner { display:inline-flex; align-items:center; gap:var(--button-gap); max-width:100%; min-width:0; vertical-align:middle; color:inherit; text-decoration:none; -webkit-app-region:no-drag; }
  .page-facts-owner:hover { color:var(--tone-strong); }
  .page-facts-owner-name { min-width:0; overflow:hidden; text-overflow:ellipsis; }
  /* The ••• glyph ends on the column's edge, its hover fill reaching past it. */
  .page-line-controls { display:flex; flex:none; align-items:center; gap:var(--space-1); margin-right:calc((var(--space-4) - var(--button-height)) / 2); }
  @media (prefers-reduced-motion: reduce) { .page-line-name { transition:none; } }
</style>
